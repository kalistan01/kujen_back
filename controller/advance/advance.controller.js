const mongoose = require("mongoose");
const { Advance, AssignLorry } = require("../../models");
const { emitChange } = require("../../lib/socket");
const { redactAssignment } = require("../../middleware/rbac");
const { syncAssignment } = require("../assignlorry/assignLorry.controller");

const CHARGE_KEYS = [
  "doCharges",
  "slpaCharges",
  "entry",
  "duty",
  "transport",
  "slsiCharge",
  "portRent",
  "shippingRent",
];
const PAYMENT_METHODS = ["cash", "bank", "cheque"];

function sendError(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function toAmount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? roundMoney(n) : 0;
}

const advanceNoText = (value) => `ADV-${String(Number(value) || 0).padStart(4, "0")}`;

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));

// "Others" charges: rows with neither a title nor an amount are dropped.
function readOthers(list) {
  return (Array.isArray(list) ? list : [])
    .map((row) => ({
      title: String(row?.title || "").trim(),
      amount: toAmount(row?.amount),
      negative: Number(row?.amount) < 0,
    }))
    .filter((row) => row.title || row.amount || row.negative);
}

// An error message for a BL's "Others" rows, or "" when they are fine.
function othersError(others, blNo) {
  if (others.some((row) => row.negative)) return "Amounts cannot be negative.";
  if (others.some((row) => !row.title)) {
    return `BL ${blNo}: enter a title for every Others charge.`;
  }
  if (others.some((row) => row.title.length > 100)) {
    return `BL ${blNo}: Others charge title cannot be longer than 100 characters.`;
  }
  if (others.some((row) => !row.amount)) {
    return `BL ${blNo}: enter an amount for every Others charge.`;
  }
  return "";
}

const cleanOthers = (others) => others.map(({ title, amount }) => ({ title, amount }));

function othersTotal(others) {
  return roundMoney((others || []).reduce((sum, row) => sum + toAmount(row?.amount), 0));
}

function itemTotal(item) {
  return roundMoney(
    CHARGE_KEYS.reduce((sum, key) => sum + toAmount(item[key]), 0) + othersTotal(item.others)
  );
}

function readItems(list) {
  return (Array.isArray(list) ? list : []).map((row) => {
    const item = { blNo: String(row?.blNo || "").trim() };
    CHARGE_KEYS.forEach((key) => {
      item[key] = toAmount(row?.[key]);
    });
    item.others = readOthers(row?.others);
    return item;
  });
}

async function nextAdvanceNo() {
  const last = await Advance.findOne({}).sort({ advanceNo: -1 }).select("advanceNo");
  return (Number(last?.advanceNo) || 0) + 1;
}

exports.createAdvance = async (req, res) => {
  const { userid } = req.tokenData;
  const importer = String(req.body?.importer || "").trim();
  const date = String(req.body?.date || "").trim();
  const itemName = String(req.body?.item || "").trim();
  const items = readItems(req.body?.items);

  if (!importer) return sendError(res, 400, "Importer is required.");
  if (importer.length > 120) {
    return sendError(res, 400, "Importer cannot be longer than 120 characters.");
  }
  if (itemName.length > 120) {
    return sendError(res, 400, "Item cannot be longer than 120 characters.");
  }
  if (!isDate(date)) return sendError(res, 400, "Date is required.");
  if (!items.length) return sendError(res, 400, "Add at least one BL.");
  if (items.some((item) => !item.blNo)) {
    return sendError(res, 400, "Every BL needs a BL number.");
  }
  if (items.some((item) => item.blNo.length > 100)) {
    return sendError(res, 400, "BL number cannot be longer than 100 characters.");
  }
  for (const item of items) {
    const message = othersError(item.others, item.blNo);
    if (message) return sendError(res, 400, message);
    item.others = cleanOthers(item.others);
  }
  const seen = new Set();
  for (const item of items) {
    const key = item.blNo.toLowerCase();
    if (seen.has(key)) {
      return sendError(res, 400, `BL ${item.blNo} is added more than once.`);
    }
    seen.add(key);
  }

  const existing = await AssignLorry.find({
    blNo: {
      $in: items.map((item) => new RegExp(`^${escapeRegex(item.blNo)}$`, "i")),
    },
  }).select("blNo");
  if (existing.length) {
    const names = existing.map((item) => item.blNo).join(", ");
    return sendError(
      res,
      400,
      existing.length === 1
        ? `BL ${names} already exists. Remove it from the list.`
        : `These BLs already exist: ${names}. Remove them from the list.`
    );
  }

  const createdIds = [];
  try {
    const advanceId = new mongoose.Types.ObjectId();
    const now = new Date();
    // The assignment gets the BL number, importer and item; charges stay on the advance.
    for (const item of items) {
      const assignment = new AssignLorry({
        blNo: item.blNo,
        importer,
        item: itemName,
        requested: true,
        advance: advanceId,
        containers: [],
        createdBy: userid,
        updatedBy: userid,
        createdAt: now,
        updatedAt: now,
      });
      await assignment.save({ validateBeforeSave: false });
      createdIds.push(assignment._id);
      item.assignment = assignment._id;
    }

    let advance = null;
    for (let attempt = 0; attempt < 3 && !advance; attempt += 1) {
      try {
        advance = await Advance.create({
          _id: advanceId,
          advanceNo: await nextAdvanceNo(),
          importer,
          item: itemName,
          date,
          items,
          estimatedAmount: roundMoney(items.reduce((sum, item) => sum + itemTotal(item), 0)),
          createdBy: userid,
          updatedBy: userid,
        });
      } catch (error) {
        if (error?.code !== 11000 || attempt === 2) throw error;
      }
    }

    createdIds.forEach((id) => syncAssignment(req, "created", id));
    emitChange(req, {
      module: "advance",
      action: "created",
      id: advance._id,
      data: advance,
    });
    res.status(201).json({ success: true, data: advance });
  } catch (error) {
    if (createdIds.length) {
      await AssignLorry.deleteMany({ _id: { $in: createdIds } }).catch(() => {});
    }
    if (error?.name === "ValidationError") {
      const message = Object.values(error.errors || {})
        .map((item) => item.message)
        .filter(Boolean)
        .join(" ");
      return sendError(res, 400, message || "Please check the advance details.");
    }
    res.status(500).json({
      success: false,
      message: "Could not save the advance. Please try again.",
    });
  }
};

exports.getAllAdvances = async (req, res) => {
  try {
    const advances = await Advance.find({})
      .sort({ advanceNo: -1 })
      .populate({ path: "createdBy", select: "fullName" });

    // Linked assignments (charges only) so the list can show each advance's
    // BL charges total. Redacted per role like everywhere else.
    const ids = advances.flatMap((advance) =>
      advance.items.map((item) => item.assignment).filter(Boolean)
    );
    const assignments = await AssignLorry.find({ _id: { $in: ids } }).select(
      "containers otReceipts blCharges"
    );
    const byId = new Map(
      assignments.map((item) => [String(item._id), redactAssignment(item, req.authRole)])
    );
    const data = advances.map((advance) => {
      const plain = advance.toObject();
      return {
        ...plain,
        assignments: plain.items
          .map((item) => byId.get(String(item.assignment)))
          .filter(Boolean),
      };
    });
    res.status(200).json({ success: true, count: data.length, data });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not load advances. Please try again.",
    });
  }
};

exports.getAdvanceById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendError(res, 400, "Invalid advance ID.");
    }
    const advance = await Advance.findById(id)
      .populate({ path: "createdBy", select: "fullName" })
      .populate({ path: "payment.paidBy", select: "fullName" });
    if (!advance) return sendError(res, 404, "Advance not found.");

    const ids = advance.items.map((item) => item.assignment).filter(Boolean);
    const assignments = await AssignLorry.find({ _id: { $in: ids } }).select(
      "blNo importer requested containers otReceipts blCharges createdAt"
    );
    // "started" is worked out before redaction, so roles that cannot see
    // containers still see which BLs are locked.
    const startedIds = new Set(
      assignments
        .filter((item) => Array.isArray(item.containers) && item.containers.length > 0)
        .map((item) => String(item._id))
    );
    const plain = advance.toObject();
    res.status(200).json({
      success: true,
      data: {
        ...plain,
        items: (plain.items || []).map((item) => ({
          ...item,
          started: startedIds.has(String(item.assignment)),
        })),
        assignments: assignments.map((item) => redactAssignment(item, req.authRole)),
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not load the advance. Please try again.",
    });
  }
};

exports.updateAdvancePayment = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendError(res, 400, "Invalid advance ID.");
    }
    const advance = await Advance.findById(id);
    if (!advance) return sendError(res, 404, "Advance not found.");

    if (req.body?.status === "unpaid") {
      advance.payment = {
        status: "unpaid",
        amount: 0,
        date: "",
        lines: [],
        paidBy: null,
        paidAt: null,
      };
    } else {
      // Cash, bank transfer and cheque can all be paid at the same time.
      const date = String(req.body?.date || "").trim();
      const lines = (Array.isArray(req.body?.lines) ? req.body.lines : [])
        .map((line) => ({
          method: String(line?.method || ""),
          amount: toAmount(line?.amount),
          reference: String(line?.reference || "").trim().slice(0, 100),
        }))
        .filter((line) => line.amount > 0);
      if (lines.some((line) => !PAYMENT_METHODS.includes(line.method))) {
        return sendError(res, 400, "Use Cash, Bank Transfer, or Cheque.");
      }
      if (!lines.length) {
        return sendError(res, 400, "Enter the amount paid for at least one payment method.");
      }
      if (lines.some((line) => line.method === "cheque" && !line.reference)) {
        return sendError(res, 400, "Enter the cheque number.");
      }
      if (!isDate(date)) return sendError(res, 400, "Enter the payment date.");
      advance.payment = {
        status: "paid",
        amount: roundMoney(lines.reduce((sum, line) => sum + line.amount, 0)),
        date,
        lines,
        paidBy: req.tokenData.userid,
        paidAt: new Date(),
      };
    }
    advance.updatedBy = req.tokenData.userid;
    await advance.save();

    // BLs show "requested" only until the advance is paid; then "pending".
    // Marking it unpaid again puts them back to "requested".
    const ids = advance.items.map((item) => item.assignment).filter(Boolean);
    const requested = advance.payment.status !== "paid";
    const toChange = await AssignLorry.find({
      _id: { $in: ids },
      requested: !requested,
    }).select("_id");
    if (toChange.length) {
      await AssignLorry.updateMany(
        { _id: { $in: toChange.map((item) => item._id) } },
        { $set: { requested } }
      );
      toChange.forEach((item) => syncAssignment(req, "updated", item._id));
    }

    emitChange(req, {
      module: "advance",
      action: "updated",
      id: advance._id,
      data: advance,
    });
    res.status(200).json({ success: true, data: advance });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not save the payment. Please try again.",
    });
  }
};

// A BL has started once its assignment has containers. Its estimate is then locked.
const hasStarted = (assignment) =>
  Boolean(assignment) &&
  Array.isArray(assignment.containers) &&
  assignment.containers.length > 0;

exports.updateAdvanceItems = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendError(res, 400, "Invalid advance ID.");
    }
    const advance = await Advance.findById(id);
    if (!advance) return sendError(res, 404, "Advance not found.");

    const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
    const byId = new Map(incoming.map((row) => [String(row?._id || ""), row]));

    const assignments = await AssignLorry.find({
      _id: { $in: advance.items.map((item) => item.assignment).filter(Boolean) },
    }).select("containers");
    const startedIds = new Set(
      assignments.filter(hasStarted).map((item) => String(item._id))
    );

    let changed = 0;
    for (const item of advance.items) {
      const row = byId.get(String(item._id));
      if (!row) continue;
      if (CHARGE_KEYS.some((key) => Number(row[key]) < 0)) {
        return sendError(res, 400, "Amounts cannot be negative.");
      }
      // "others" is only changed when the request sends it.
      const sendsOthers = Array.isArray(row.others);
      const others = sendsOthers ? readOthers(row.others) : [];
      if (sendsOthers) {
        const message = othersError(others, item.blNo);
        if (message) return sendError(res, 400, message);
      }
      const nextOthers = cleanOthers(others);
      const othersDiffer =
        sendsOthers &&
        JSON.stringify(nextOthers) !==
          JSON.stringify(
            (item.others || []).map((other) => ({
              title: other.title,
              amount: toAmount(other.amount),
            }))
          );
      const differs =
        othersDiffer || CHARGE_KEYS.some((key) => toAmount(row[key]) !== toAmount(item[key]));
      if (!differs) continue;
      if (startedIds.has(String(item.assignment))) {
        return sendError(
          res,
          400,
          `BL ${item.blNo} has started (containers added), so its estimate cannot be changed.`
        );
      }
      CHARGE_KEYS.forEach((key) => {
        item[key] = toAmount(row[key]);
      });
      if (sendsOthers) item.others = nextOthers;
      changed += 1;
    }

    if (changed) {
      advance.estimatedAmount = roundMoney(
        advance.items.reduce((sum, item) => sum + itemTotal(item), 0)
      );
      advance.updatedBy = req.tokenData.userid;
      await advance.save();
      emitChange(req, {
        module: "advance",
        action: "updated",
        id: advance._id,
        data: advance,
      });
    }
    res.status(200).json({ success: true, changed, data: advance });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not save the estimates. Please try again.",
    });
  }
};

// Deletes an advance and the BL assignments it created. Not allowed once the
// advance is paid (mark it unpaid first) or once any of its BLs has started
// (containers added), so no real work is ever deleted with it.
exports.deleteAdvance = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendError(res, 400, "Invalid advance ID.");
    }
    const advance = await Advance.findById(id);
    if (!advance) return sendError(res, 404, "Advance not found.");

    if (advance.payment?.status === "paid") {
      return sendError(
        res,
        400,
        "This advance is paid. Mark it as unpaid first, then delete it."
      );
    }

    const ids = advance.items.map((item) => item.assignment).filter(Boolean);
    const assignments = await AssignLorry.find({ _id: { $in: ids } }).select(
      "blNo containers"
    );
    const started = assignments.filter(hasStarted);
    if (started.length) {
      const names = started.map((item) => item.blNo).join(", ");
      return sendError(
        res,
        400,
        started.length === 1
          ? `BL ${names} has started (containers added), so this advance cannot be deleted.`
          : `These BLs have started (containers added): ${names}. This advance cannot be deleted.`
      );
    }

    // Only the assignments this advance created (still linked to it) are removed.
    const toDelete = await AssignLorry.find({ _id: { $in: ids }, advance: advance._id }).select("_id");
    if (toDelete.length) {
      await AssignLorry.deleteMany({ _id: { $in: toDelete.map((item) => item._id) } });
    }
    await Advance.deleteOne({ _id: advance._id });

    toDelete.forEach((item) => syncAssignment(req, "deleted", item._id));
    emitChange(req, {
      module: "advance",
      action: "deleted",
      id: advance._id,
      data: null,
    });
    res.status(200).json({
      success: true,
      deletedBls: toDelete.length,
      message: `${advanceNoText(advance.advanceNo)} deleted.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not delete the advance. Please try again.",
    });
  }
};
