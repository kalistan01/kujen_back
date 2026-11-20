const mongoose = require("mongoose");
const { AssignLorry, Lorry, LorryOwner } = require("../../models");
const fileStore = require("../../lib/fileStore");
const { allowedOwnerIdSet } = require("../../middleware/rbac");
const { syncAssignment } = require("./assignLorry.controller");

const MAX_DOC_BYTES = 100 * 1024;
const MAX_DOC_BASE64_CHARS = 200000;
const DOC_MIME = new Set(["image/jpeg", "application/pdf"]);
const STATUSES = new Set(["pending", "paid", "approved"]);

function invalidId(res) {
  return res.status(400).json({
    success: false,
    message: "Invalid ID format provided.",
  });
}

function idsAreValid(...ids) {
  return ids.every((id) => mongoose.Types.ObjectId.isValid(id));
}

function normalizeMime(mimeType) {
  return String(mimeType || "").toLowerCase().trim();
}

function decodePayload(data, maxBytes, maxBase64Chars) {
  const raw = String(data || "")
    .replace(/^data:[^;]+;base64,/i, "")
    .replace(/\s/g, "");
  if (!raw || raw.length > maxBase64Chars) return null;
  if (!/^[A-Za-z0-9+/=]+$/.test(raw)) return null;
  const buffer = Buffer.from(raw, "base64");
  if (!buffer.length || buffer.length > maxBytes) return null;
  return buffer;
}

function matchesType(buffer, mimeType) {
  if (mimeType === "image/jpeg") {
    return (
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    );
  }
  if (mimeType === "application/pdf") {
    return buffer.length >= 5 && buffer.slice(0, 5).toString("latin1") === "%PDF-";
  }
  return false;
}

function extensionFor(mimeType) {
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType === "image/jpeg") return "jpg";
  return "bin";
}

function safeName(name, mimeType) {
  const cleaned = String(name || "file")
    .replace(/[/\\?%*:|"<>\r\n]/g, "")
    .trim()
    .slice(0, 80);
  const base = cleaned || "file";
  const ext = extensionFor(mimeType);
  const pattern = new RegExp(`\\.${ext}$`, "i");
  if (mimeType === "image/jpeg" && !/\.jpe?g$/i.test(base)) return `${base}.jpg`;
  if (!pattern.test(base) && ext !== "bin") return `${base}.${ext}`;
  return base;
}

function asciiFilename(name) {
  return String(name || "file").replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "");
}

function todayKey() {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

function publicReceipt(receipt) {
  if (!receipt) return null;
  const obj = typeof receipt.toObject === "function" ? receipt.toObject() : receipt;
  return {
    _id: obj._id,
    date: obj.date,
    amount: obj.amount,
    lorryOwnerId: obj.lorryOwnerId,
    lorryOwnerName: obj.lorryOwnerName,
    containerIds: obj.containerIds || [],
    containerNos: obj.containerNos || [],
    status: obj.status,
    originalName: obj.originalName,
    mimeType: obj.mimeType,
    size: obj.size,
    hasFile: Boolean(obj.storageKey),
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
}

function ownerIdOf(container) {
  const raw =
    container?.owner ||
    container?.lorryId?.owner?._id ||
    container?.lorryId?.owner ||
    null;
  return raw ? String(raw) : "";
}

exports.createOtReceipt = async (req, res) => {
  let storageKey = "";
  try {
    const { id } = req.params;
    if (!idsAreValid(id)) return invalidId(res);

    const dateRaw = String(req.body?.date || "").trim() || todayKey();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid date.",
      });
    }

    const amount = Number(req.body?.amount);
    if (!Number.isFinite(amount) || amount < 0) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid amount.",
      });
    }

    const lorryOwnerId = String(req.body?.lorryOwnerId || "").trim();
    if (!idsAreValid(lorryOwnerId)) {
      return res.status(400).json({
        success: false,
        message: "Select a lorry owner.",
      });
    }

    const containerIds = [
      ...new Set(
        (Array.isArray(req.body?.containerIds) ? req.body.containerIds : [])
          .map((value) => String(value || "").trim())
          .filter(Boolean)
      ),
    ];
    if (!containerIds.length || !containerIds.every((cid) => idsAreValid(cid))) {
      return res.status(400).json({
        success: false,
        message: "Select at least one container.",
      });
    }

    let status = String(req.body?.status || "pending").trim().toLowerCase();
    if (!STATUSES.has(status)) status = "pending";

    const assignment = await AssignLorry.findById(id).populate({
      path: "containers.lorryId",
      select: "owner",
    });
    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found.",
      });
    }

    const selected = [];
    for (const containerId of containerIds) {
      const container = assignment.containers.id(containerId);
      if (!container) {
        return res.status(400).json({
          success: false,
          message: "One or more containers are not on this assignment.",
        });
      }
      let ownerId = ownerIdOf(container);
      if (!ownerId && container.lorryId) {
        const lorry = await Lorry.findById(container.lorryId).select("owner");
        ownerId = lorry?.owner ? String(lorry.owner) : "";
      }
      if (ownerId !== lorryOwnerId) {
        return res.status(400).json({
          success: false,
          message: "Selected containers must belong to the chosen lorry owner.",
        });
      }
      selected.push(container);
    }

    const owner = await LorryOwner.findById(lorryOwnerId).select(
      "ownerName companyName"
    );
    if (!owner) {
      return res.status(400).json({
        success: false,
        message: "Lorry owner not found.",
      });
    }

    let mimeType = "";
    let originalName = "";
    let size = 0;
    const hasFilePayload =
      req.body?.data != null && String(req.body.data).trim() !== "";
    if (hasFilePayload) {
      mimeType = normalizeMime(req.body?.mimeType);
      if (!DOC_MIME.has(mimeType)) {
        return res.status(400).json({
          success: false,
          message: "Only a JPEG image or a PDF can be saved.",
        });
      }
      const buffer = decodePayload(
        req.body?.data,
        MAX_DOC_BYTES,
        MAX_DOC_BASE64_CHARS
      );
      if (!buffer || !matchesType(buffer, mimeType)) {
        return res.status(400).json({
          success: false,
          message: "The file must be a JPEG or PDF under 100KB.",
        });
      }

      const receiptId = new mongoose.Types.ObjectId();
      const ext = extensionFor(mimeType);
      storageKey = `ot-receipts/${id}/${receiptId}.${ext}`;
      await fileStore.put(storageKey, buffer);
      originalName = safeName(req.body?.name, mimeType);
      size = buffer.length;

      const receipt = {
        _id: receiptId,
        date: dateRaw,
        amount,
        lorryOwnerId,
        lorryOwnerName: owner.ownerName || owner.companyName || "",
        containerIds: selected.map((item) => item._id),
        containerNos: selected.map((item) => item.containerNo || ""),
        status,
        originalName,
        mimeType,
        size,
        storageKey,
        createdBy: req.authUser?._id,
        createdAt: new Date(),
      };

      const updated = await AssignLorry.findByIdAndUpdate(
        id,
        { $push: { otReceipts: receipt } },
        { new: true }
      );
      if (!updated) {
        await fileStore.remove(storageKey);
        storageKey = "";
        return res.status(404).json({
          success: false,
          message: "Assignment not found.",
        });
      }

      syncAssignment(req, "updated", id);
      return res.status(201).json({
        success: true,
        message: "OT receipt added.",
        data: publicReceipt(receipt),
      });
    }

    const receipt = {
      _id: new mongoose.Types.ObjectId(),
      date: dateRaw,
      amount,
      lorryOwnerId,
      lorryOwnerName: owner.ownerName || owner.companyName || "",
      containerIds: selected.map((item) => item._id),
      containerNos: selected.map((item) => item.containerNo || ""),
      status,
      originalName: "",
      mimeType: "",
      size: 0,
      storageKey: "",
      createdBy: req.authUser?._id,
      createdAt: new Date(),
    };

    const updated = await AssignLorry.findByIdAndUpdate(
      id,
      { $push: { otReceipts: receipt } },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found.",
      });
    }

    syncAssignment(req, "updated", id);
    return res.status(201).json({
      success: true,
      message: "OT receipt added.",
      data: publicReceipt(receipt),
    });
  } catch (error) {
    if (storageKey) {
      try {
        await fileStore.remove(storageKey);
      } catch (cleanupError) {
        console.error("Could not remove OT receipt file:", cleanupError.message);
      }
    }
    console.error("createOtReceipt:", error.message);
    return res.status(500).json({
      success: false,
      message: "Could not add the OT receipt. Please try again.",
    });
  }
};

async function resolveSelectedContainers(assignment, lorryOwnerId, containerIds) {
  const selected = [];
  for (const containerId of containerIds) {
    const container = assignment.containers.id(containerId);
    if (!container) {
      const error = new Error(
        "One or more containers are not on this assignment."
      );
      error.statusCode = 400;
      throw error;
    }
    let ownerId = ownerIdOf(container);
    if (!ownerId && container.lorryId) {
      const lorry = await Lorry.findById(container.lorryId).select("owner");
      ownerId = lorry?.owner ? String(lorry.owner) : "";
    }
    if (ownerId !== lorryOwnerId) {
      const error = new Error(
        "Selected containers must belong to the chosen lorry owner."
      );
      error.statusCode = 400;
      throw error;
    }
    selected.push(container);
  }
  return selected;
}

exports.updateOtReceipt = async (req, res) => {
  let storageKey = "";
  let previousStorageKey = "";
  try {
    const { id, receiptId } = req.params;
    if (!idsAreValid(id, receiptId)) return invalidId(res);

    const assignment = await AssignLorry.findById(id).populate({
      path: "containers.lorryId",
      select: "owner",
    });
    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found.",
      });
    }

    const existing = assignment.otReceipts.id(receiptId);
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "OT receipt not found.",
      });
    }

    const body = req.body || {};
    const onlyStatus =
      Object.prototype.hasOwnProperty.call(body, "status") &&
      !Object.prototype.hasOwnProperty.call(body, "date") &&
      !Object.prototype.hasOwnProperty.call(body, "amount") &&
      !Object.prototype.hasOwnProperty.call(body, "lorryOwnerId") &&
      !Object.prototype.hasOwnProperty.call(body, "containerIds") &&
      body?.data == null;

    if (onlyStatus) {
      const status = String(body.status || "")
        .trim()
        .toLowerCase();
      if (!STATUSES.has(status)) {
        return res.status(400).json({
          success: false,
          message: "Status must be pending, paid, or approved.",
        });
      }
      existing.status = status;
      existing.updatedBy = req.authUser?._id;
      existing.updatedAt = new Date();
      await assignment.save();
      syncAssignment(req, "updated", id);
      return res.status(200).json({
        success: true,
        message: "OT receipt status updated.",
        data: publicReceipt(existing),
      });
    }

    const dateRaw =
      String(body.date || existing.date || "").trim() || todayKey();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid date.",
      });
    }

    const amount = Number(
      Object.prototype.hasOwnProperty.call(body, "amount")
        ? body.amount
        : existing.amount
    );
    if (!Number.isFinite(amount) || amount < 0) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid amount.",
      });
    }

    const lorryOwnerId = String(
      body.lorryOwnerId || existing.lorryOwnerId || ""
    ).trim();
    if (!idsAreValid(lorryOwnerId)) {
      return res.status(400).json({
        success: false,
        message: "Select a lorry owner.",
      });
    }

    const containerIds = [
      ...new Set(
        (Array.isArray(body.containerIds)
          ? body.containerIds
          : existing.containerIds || []
        )
          .map((value) => String(value || "").trim())
          .filter(Boolean)
      ),
    ];
    if (!containerIds.length || !containerIds.every((cid) => idsAreValid(cid))) {
      return res.status(400).json({
        success: false,
        message: "Select at least one container.",
      });
    }

    let status = String(body.status || existing.status || "pending")
      .trim()
      .toLowerCase();
    if (!STATUSES.has(status)) status = "pending";

    const selected = await resolveSelectedContainers(
      assignment,
      lorryOwnerId,
      containerIds
    );
    const owner = await LorryOwner.findById(lorryOwnerId).select(
      "ownerName companyName"
    );
    if (!owner) {
      return res.status(400).json({
        success: false,
        message: "Lorry owner not found.",
      });
    }

    existing.date = dateRaw;
    existing.amount = amount;
    existing.lorryOwnerId = lorryOwnerId;
    existing.lorryOwnerName = owner.ownerName || owner.companyName || "";
    existing.containerIds = selected.map((item) => item._id);
    existing.containerNos = selected.map((item) => item.containerNo || "");
    existing.status = status;
    existing.updatedBy = req.authUser?._id;
    existing.updatedAt = new Date();

    const hasFilePayload = body?.data != null && String(body.data).trim() !== "";
    if (hasFilePayload) {
      const mimeType = normalizeMime(body?.mimeType);
      if (!DOC_MIME.has(mimeType)) {
        return res.status(400).json({
          success: false,
          message: "Only a JPEG image or a PDF can be saved.",
        });
      }
      const buffer = decodePayload(
        body?.data,
        MAX_DOC_BYTES,
        MAX_DOC_BASE64_CHARS
      );
      if (!buffer || !matchesType(buffer, mimeType)) {
        return res.status(400).json({
          success: false,
          message: "The file must be a JPEG or PDF under 100KB.",
        });
      }

      previousStorageKey = existing.storageKey || "";
      const ext = extensionFor(mimeType);
      storageKey = `ot-receipts/${id}/${receiptId}.${ext}`;
      await fileStore.put(storageKey, buffer);
      existing.originalName = safeName(body?.name, mimeType);
      existing.mimeType = mimeType;
      existing.size = buffer.length;
      existing.storageKey = storageKey;
    }

    await assignment.save();

    if (previousStorageKey && previousStorageKey !== storageKey) {
      try {
        await fileStore.remove(previousStorageKey);
      } catch (cleanupError) {
        console.error(
          "Could not remove previous OT receipt file:",
          cleanupError.message
        );
      }
    }

    syncAssignment(req, "updated", id);
    return res.status(200).json({
      success: true,
      message: "OT receipt updated.",
      data: publicReceipt(existing),
    });
  } catch (error) {
    if (storageKey) {
      try {
        await fileStore.remove(storageKey);
      } catch (cleanupError) {
        console.error("Could not remove OT receipt file:", cleanupError.message);
      }
    }
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }
    console.error("updateOtReceipt:", error.message);
    return res.status(500).json({
      success: false,
      message: "Could not update the OT receipt. Please try again.",
    });
  }
};

// Keep old export name for any leftover requires.
exports.updateOtReceiptStatus = exports.updateOtReceipt;

exports.getOtReceiptFile = async (req, res) => {
  try {
    const { id, receiptId } = req.params;
    if (!idsAreValid(id, receiptId)) return invalidId(res);

    const assignment = await AssignLorry.findById(id).select("otReceipts");
    const receipt = assignment?.otReceipts?.id(receiptId);
    if (!receipt?.storageKey) {
      return res.status(404).json({
        success: false,
        message: "OT receipt file not found.",
      });
    }

    let buffer;
    try {
      buffer = await fileStore.get(receipt.storageKey);
    } catch (error) {
      if (error.code === "ENOENT") {
        return res.status(404).json({
          success: false,
          message: "OT receipt file not found.",
        });
      }
      throw error;
    }

    res.status(200);
    res.set("Content-Type", receipt.mimeType || "application/octet-stream");
    res.set("Content-Length", buffer.length);
    res.set("Cache-Control", "private, no-store");
    res.set("X-Content-Type-Options", "nosniff");
    res.set(
      "Content-Disposition",
      `inline; filename="${asciiFilename(receipt.originalName)}"`
    );
    return res.end(buffer);
  } catch (error) {
    console.error("getOtReceiptFile:", error.message);
    return res.status(500).json({
      success: false,
      message: "Could not open the OT receipt file. Please try again.",
    });
  }
};

exports.listOtReceipts = async (req, res) => {
  try {
    const allowed = allowedOwnerIdSet(req.authRole);
    const ownerObjectIds = allowed
      ? [...allowed]
          .filter((id) => mongoose.Types.ObjectId.isValid(id))
          .map((id) => new mongoose.Types.ObjectId(id))
      : null;

    const rows = await AssignLorry.aggregate([
      { $match: { "otReceipts.0": { $exists: true } } },
      { $unwind: "$otReceipts" },
      ...(ownerObjectIds
        ? [
            {
              $match: {
                "otReceipts.lorryOwnerId": { $in: ownerObjectIds },
              },
            },
          ]
        : []),
      {
        $project: {
          _id: "$otReceipts._id",
          assignmentId: "$_id",
          blNo: 1,
          cusdecNo: 1,
          date: "$otReceipts.date",
          amount: "$otReceipts.amount",
          lorryOwnerId: "$otReceipts.lorryOwnerId",
          lorryOwnerName: "$otReceipts.lorryOwnerName",
          containerIds: "$otReceipts.containerIds",
          containerNos: "$otReceipts.containerNos",
          status: "$otReceipts.status",
          originalName: "$otReceipts.originalName",
          mimeType: "$otReceipts.mimeType",
          size: "$otReceipts.size",
          hasFile: {
            $gt: [
              { $strLenCP: { $ifNull: ["$otReceipts.storageKey", ""] } },
              0,
            ],
          },
          createdAt: "$otReceipts.createdAt",
          updatedAt: "$otReceipts.updatedAt",
        },
      },
      { $sort: { date: -1, createdAt: -1 } },
    ]);

    return res.status(200).json({
      success: true,
      data: rows,
    });
  } catch (error) {
    console.error("listOtReceipts:", error.message);
    return res.status(500).json({
      success: false,
      message: "Could not load OT receipts. Please try again.",
    });
  }
};
