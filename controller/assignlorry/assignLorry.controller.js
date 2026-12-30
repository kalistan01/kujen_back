const { LorryOwner, AssignLorry, User } = require("../../models");
const mongoose = require("mongoose");
const bcrypt = require("bcrypt");
const {
  can,
  redactAssignment,
  stripDeniedFromBody,
  canEditField,
  rejectDisallowedLorries,
  filterContainersByOwnerScope,
} = require("../../middleware/rbac");
const { emitAssignmentChange } = require("../../lib/socket");
const {
  applyFclToContainer,
  emptyFcl,
  withFclReceivedDate,
} = require("../../lib/fcl");
const { isAdminRole, isActiveFlag } = require("../../middleware/requireAdmin");
const { vocSequenceFrom, formatVocNo } = require("../../lib/brand");

function formatSaveError(error) {
  if (error?.name === "ValidationError") {
    const messages = Object.values(error.errors || {})
      .map((item) => item.message)
      .filter(Boolean);
    if (messages.length) return [...new Set(messages)].join(" ");
  }

  if (error?.name === "CastError") {
    if (String(error.path || "").includes("lorryId")) {
      return "Please select a valid lorry.";
    }
    if (String(error.path || "").includes("destination")) {
      return "Please select a valid destination.";
    }
    if (String(error.path || "").includes("buyer")) {
      return "Please select a valid buyer.";
    }
    return "One of the selected values is invalid.";
  }

  return error?.message || "Something went wrong. Please try again.";
}

function buyerRef(value) {
  if (!value) return "";
  if (typeof value === "object") return String(value._id || "");
  return String(value).trim();
}

const CONTAINER_OUT_VALUES = ["RCT", "OUT PASS", "SCAN", "YARD"];

function normalizeContainerOut(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  return (
    CONTAINER_OUT_VALUES.find(
      (item) => item.toLowerCase() === raw.toLowerCase()
    ) || null
  );
}

function applyAdvancedDate(container = {}) {
  const next = { ...container };
  if ((Number(next.advanced) || 0) > 0) {
    if (!next.advancedDate) next.advancedDate = new Date();
  } else {
    delete next.advancedDate;
  }
  return next;
}

function containerRefId(value) {
  if (!value) return "";
  if (typeof value === "object") return String(value._id || value.id || "");
  return String(value);
}

async function applyTripFromSource(assignment, newContainer) {
  const sourceId = containerRefId(newContainer.sourceContainerId);
  if (!sourceId) {
    delete newContainer.sourceContainerId;
    delete newContainer.tripKind;
    return null;
  }
  if (!mongoose.Types.ObjectId.isValid(sourceId)) {
    return "Invalid source container.";
  }
  const source = (assignment.containers || []).find(
    (container) => String(container._id) === sourceId
  );
  if (!source) {
    return "Source container was not found on this assignment.";
  }
  if (source.tripKind !== "yard") {
    return "Mark this container as yard first, then load it to store.";
  }
  const alreadyOnward = (assignment.containers || []).some(
    (container) => containerRefId(container.sourceContainerId) === sourceId
  );
  if (alreadyOnward) {
    return "This container already has a store trip.";
  }
  newContainer.containerNo = source.containerNo;
  newContainer.sourceContainerId = source._id;
  newContainer.tripKind = "onward";
  return source;
}

function completedLockMessage(role, container) {
  if (!container || container.status !== "completed") return null;
  if (isAdminRole(role)) return null;
  return "Only an administrator can edit a completed container.";
}
exports.completedLockMessage = completedLockMessage;

function isFilledAmount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0;
}

function completeRequiresMessage(container = {}) {
  const missing = [];
  if (!isFilledAmount(container.weight)) missing.push("weight");
  if (!isFilledAmount(container.dayHire)) missing.push("day hire");
  if (!isFilledAmount(container.advanced)) missing.push("advanced");
  if (!missing.length) return null;
  if (missing.length === 1) {
    return `Fill ${missing[0]} before completing this container.`;
  }
  const last = missing.pop();
  return `Fill ${missing.join(", ")} and ${last} before completing this container.`;
}

async function getMaxVocNumber() {
  const rows = await AssignLorry.aggregate([
    { $unwind: { path: "$containers", preserveNullAndEmptyArrays: false } },
    { $project: { vocNo: "$containers.vocNo" } },
  ]);
  return rows.reduce(
    (max, row) => Math.max(max, vocSequenceFrom(row.vocNo)),
    0
  );
}

async function nextVocNumbers(count) {
  const size = Math.max(1, Number(count) || 1);
  const max = await getMaxVocNumber();
  return Array.from({ length: size }, (_, index) =>
    formatVocNo(max + index + 1)
  );
}

async function loadAssignmentForSync(id) {
  const assignment = await AssignLorry.findById(id)
    .populate({ path: "createdBy", select: "fullName" })
    .populate({ path: "updatedBy", select: "fullName" })
    .populate({
      path: "containers",
      populate: [
        { path: "createdBy", select: "fullName" },
        { path: "updatedBy", select: "fullName" },
        { path: "buyer", select: "name address" },
        { path: "destination" },
        {
          path: "lorryId",
          select: "lorryNum capacity owner",
          populate: {
            path: "owner",
            select: "ownerName companyName phoneNum",
          },
        },
      ],
    });
  if (!assignment) return null;

  const obj = assignment.toObject();
  obj.containers = (obj.containers || [])
    .filter((container) => container && (container.containerNo || container._id))
    .map((container) => ({
      ...container,
      lorryNum: container.lorryNum || container.lorryId?.lorryNum,
      capacity: container.capacity || container.lorryId?.capacity,
      owner:
        container.owner ||
        container.lorryId?.owner?._id ||
        container.lorryId?.owner,
      lorryOwner:
        container.lorryOwner ||
        container.lorryId?.owner?.ownerName ||
        container.lorryId?.owner?.companyName,
      buyerName:
        container.buyerName ||
        (container.buyer && typeof container.buyer === "object"
          ? container.buyer.name
          : ""),
      destinationlocation:
        container.destinationlocation || container.destination?.location,
      destinationtype:
        container.destinationtype || container.destination?.type,
      lorryownerphn:
        container.lorryownerphn || container.lorryId?.owner?.phoneNum,
      lorryownerCompany:
        container.lorryownerCompany || container.lorryId?.owner?.companyName,
    }));

  const statusCount = obj.containers.reduce(
    (acc, container) => {
      const status = container.status;
      if (!acc[status]) acc[status] = 0;
      acc[status] += 1;
      return acc;
    },
    { "in-progress": 0, completed: 0, pending: 0, advanced: 0 }
  );
  const allCompleted =
    obj.containers.length > 0 &&
    obj.containers.every((container) => container.status === "completed");

  return {
    ...obj,
    status: allCompleted ? "completed" : "pending",
    ...statusCount,
  };
}

function syncAssignment(req, action, id) {
  if (!id) return;
  if (action === "deleted") {
    emitAssignmentChange(req, { action, id: String(id) }, null);
    return;
  }
  loadAssignmentForSync(id)
    .then((assignment) => {
      if (!assignment) return;
      emitAssignmentChange(
        req,
        { action, id: String(assignment._id) },
        assignment
      );
    })
    .catch((error) => {
      console.error("Socket assignment emit failed:", error.message);
    });
}
exports.syncAssignment = syncAssignment;

exports.getNextVocNo = async (req, res) => {
  try {
    const nextNumber = (await getMaxVocNumber()) + 1;
    res.status(200).json({
      success: true,
      nextNumber,
      next: formatVocNo(nextNumber),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not get the next VOC number. Please try again.",
    });
  }
};

exports.createAssignLorry = async (req, res) => {
  try {
    const { userid } = req.tokenData;
    const assignmentData = {
      ...stripDeniedFromBody(req.body, req.authRole, "add"),
      createdBy: userid,
      updatedBy: userid,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    if (assignmentData.containers && Array.isArray(assignmentData.containers)) {
      const blocked = await rejectDisallowedLorries(
        req.authRole,
        assignmentData.containers.map((container) => container?.lorryId)
      );
      if (blocked) {
        return res.status(403).json({ success: false, message: blocked });
      }
      if (!can(req.authRole, 18) && assignmentData.containers.length > 1) {
        assignmentData.containers = assignmentData.containers.slice(0, 1);
      }
      const vocNos = await nextVocNumbers(assignmentData.containers.length);
      const nextContainers = [];
      for (let index = 0; index < assignmentData.containers.length; index += 1) {
        const dated = applyAdvancedDate(assignmentData.containers[index]);
        delete dated.heldUpExtraDays;
        delete dated.heldUpRate;
        dated.heldUp = Number(dated.heldUp) || 0;
        const applied = applyFclToContainer(dated);
        if (applied.error) {
          return res.status(400).json({
            success: false,
            message: applied.error,
          });
        }
        if (!dated.demoundDate) delete dated.demoundDate;
        dated.billNumber = String(dated.billNumber || "").trim();
        const containerOut = normalizeContainerOut(dated.containerOut);
        if (containerOut === null) {
          return res.status(400).json({
            success: false,
            message: "Container Out must be RCT, OUT PASS, SCAN, or YARD.",
          });
        }
        if (containerOut) dated.containerOut = containerOut;
        else delete dated.containerOut;
        nextContainers.push({
          ...dated,
          fcl: applied.fcl,
          vocNo: vocNos[index],
          destination: dated.destination || undefined,
          createdBy: userid,
          updatedBy: userid,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }
      assignmentData.containers = nextContainers;
    }

    const result = await AssignLorry.create(assignmentData);
    syncAssignment(req, "created", result._id);
    return res.status(201).send({
      status: 0,
      success: true,
      data: result,
    });
  } catch (error) {
    if (
      error.name === "ValidationError" ||
      error.name === "CastError" ||
      error.code === 11000
    ) {
      return res.status(400).json({
        success: false,
        message: formatSaveError(error),
      });
    }
    res.status(500).json({
      success: false,
      message: "Could not create the assignment. Please try again.",
    });
  }
};
function calendarDateKey(value) {
  if (!value) return "";
  const part = String(value).substring(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(part)) return part;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

exports.getFclExtended = async (req, res) => {
  try {
    const assignments = await AssignLorry.find({
      containers: {
        $elemMatch: {
          fclExtendedDate: { $exists: true, $nin: [null, ""] },
        },
      },
    })
      .select("blNo fclDueDate containers")
      .populate({
        path: "containers.lorryId",
        select: "lorryNum capacity owner",
        populate: { path: "owner", select: "ownerName companyName" },
      })
      .populate({ path: "containers.destination", select: "type location" })
      .populate({ path: "containers.buyer", select: "name" })
      .lean();

    const rows = [];
    assignments.forEach((assignment) => {
      const containers = Array.isArray(assignment.containers)
        ? assignment.containers
        : [];
      const loadedToStore = new Set(
        containers
          .map((container) =>
            container?.sourceContainerId ? String(container.sourceContainerId) : ""
          )
          .filter(Boolean)
      );
      filterContainersByOwnerScope(containers, req.authRole).forEach(
        (container) => {
          const extended = calendarDateKey(container?.fclExtendedDate);
          if (!extended) return;
          const lorry =
            container.lorryId && typeof container.lorryId === "object"
              ? container.lorryId
              : null;
          const owner =
            lorry?.owner && typeof lorry.owner === "object" ? lorry.owner : null;
          const destination =
            container.destination && typeof container.destination === "object"
              ? container.destination
              : null;
          const buyer =
            container.buyer && typeof container.buyer === "object"
              ? container.buyer
              : null;
          const tripKind =
            container.tripKind === "yard" || container.tripKind === "onward"
              ? container.tripKind
              : container.sourceContainerId
                ? "onward"
                : "";
          rows.push({
            assignmentId: assignment._id,
            blNo: assignment.blNo || "",
            fclDueDate: calendarDateKey(assignment.fclDueDate),
            containerId: container._id,
            containerNo: container.containerNo || "",
            vocNo: container.vocNo || "",
            fclExtendedDate: extended,
            lorryNum: lorry?.lorryNum || "",
            capacity: lorry?.capacity ?? "",
            ownerId: owner?._id ? String(owner._id) : "",
            ownerName: owner?.ownerName || owner?.companyName || "",
            destinationId: destination?._id ? String(destination._id) : "",
            destination: [destination?.type, destination?.location]
              .filter(Boolean)
              .join(" · "),
            buyerId: buyer?._id ? String(buyer._id) : "",
            buyerName: buyer?.name || "",
            billNumber: container.billNumber || "",
            containerOut: container.containerOut || "",
            yard:
              tripKind === "yard" && !loadedToStore.has(String(container._id)),
          });
        }
      );
    });

    rows.sort((a, b) =>
      String(b.fclExtendedDate).localeCompare(String(a.fclExtendedDate))
    );

    res.status(200).json({
      success: true,
      count: rows.length,
      data: rows,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not load FCL extended containers. Please try again.",
    });
  }
};

// Only the fields the Assignments page (/assignments and its Containers and
// Documents tabs, plus print) reads. Requested with ?view=list. Reports still
// call GET /assignlorry without it and get the full records.
const LIST_VIEW_FIELDS = [
  "blNo",
  "regNo",
  "cusdecNo",
  "cusdecDate",
  "fclDueDate",
  "item",
  "exporter",
  "importer",
  "createdAt",
  "containers._id",
  "containers.status",
  "containers.containerNo",
  "containers.vocNo",
  "containers.billNumber",
  "containers.containerOut",
  "containers.lorryId",
  "containers.loadingDate",
  "containers.demoundDate",
  "containers.buyer",
  "containers.destination",
  "containers.sourceContainerId",
  "containers.tripKind",
  "containers.weight",
  "containers.dayHire",
  "containers.outHire",
  "containers.other",
  "containers.heldUp",
  "containers.return",
  "containers.advanced",
  "containers.advancedDate",
  "containers.balancePaid",
  "containers.balanceDate",
  "containers.agentFee",
  "containers.transportCommission",
  "containers.fcl",
  "containers.createdAt",
  "containers.documents._id",
  "containers.documents.slot",
  "containers.documents.originalName",
  "containers.documents.mimeType",
  "containers.documents.uploadedAt",
].join(" ");

async function getAssignmentListView(req, res) {
  const assignments = await AssignLorry.find({})
    .select(LIST_VIEW_FIELDS)
    .sort({ createdAt: -1 })
    .populate({
      path: "containers.lorryId",
      select: "lorryNum capacity owner",
      populate: { path: "owner", select: "ownerName companyName" },
    })
    .populate({ path: "containers.buyer", select: "name" })
    .populate({ path: "containers.destination", select: "location" })
    .lean();

  const data = assignments.map((assignment) => {
    const containers = (assignment.containers || []).filter(Boolean);
    // A BL with no containers yet is pending, not completed.
    const allCompleted =
      containers.length > 0 &&
      containers.every((container) => container.status === "completed");
    return redactAssignment(
      {
        ...assignment,
        containers,
        status: allCompleted ? "completed" : "pending",
      },
      req.authRole
    );
  });

  res.status(200).json({ success: true, count: data.length, data });
}

exports.getAllAssignLorries = async (req, res) => {
  try {
    if (req.query.view === "list") {
      return await getAssignmentListView(req, res);
    }
    const assignments = await AssignLorry.find({})
      .sort({ createdAt: -1 })
      .populate({ path: "createdBy", select: "fullName" })
      .populate({ path: "updatedBy", select: "fullName" })
      .populate({
        path: "containers",
        populate: [
          { path: "createdBy", select: "fullName" },
          { path: "updatedBy", select: "fullName" },
          { path: "buyer", select: "name address" },
        { path: "destination" },
          {
            path: "lorryId",
            select: "lorryNum capacity owner",
            populate: {
              path: "owner",
              select: "ownerName companyName",
            },
          },
        ],
      });
    const assignmentsWithStatus = assignments.map((assignment) => {
      // A BL with no containers yet is pending, not completed.
      const allCompleted =
        assignment.containers.length > 0 &&
        assignment.containers.every((c) => c.status === "completed");
      const overallStatus = allCompleted ? "completed" : "pending";
      const obj = assignment.toObject();
      obj.containers = (obj.containers || []).map((container) => ({
        ...container,
        lorryNum: container.lorryNum || container.lorryId?.lorryNum,
        capacity: container.capacity || container.lorryId?.capacity,
        owner:
          container.owner ||
          container.lorryId?.owner?._id ||
          container.lorryId?.owner,
        lorryOwner:
          container.lorryOwner ||
          container.lorryId?.owner?.ownerName ||
          container.lorryId?.owner?.companyName,
        buyerName:
          container.buyerName ||
          (container.buyer && typeof container.buyer === "object"
            ? container.buyer.name
            : ""),
        destinationlocation:
          container.destinationlocation || container.destination?.location,
      }));
      return {
        ...obj,
        status: overallStatus,
      };
    });

    res.status(200).json({
      success: true,
      count: assignmentsWithStatus.length,
      data: assignmentsWithStatus.map((item) =>
        redactAssignment(item, req.authRole)
      ),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not load assignments. Please try again.",
    });
  }
};
exports.getAssignLorryById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Assignment ID format.",
      });
    }
    const assignment = await AssignLorry.findById(id)
      .populate({
        path: "createdBy",
        select: "fullName",
      })
      .populate({ path: "updatedBy", select: "fullName" })
      .populate({
        path: "containers",
        populate: [
          { path: "createdBy", select: "fullName" },
          { path: "updatedBy", select: "fullName" },
          { path: "buyer", select: "name address" },
        { path: "destination" },
          {
            path: "lorryId",
            select: "lorryNum capacity owner",
            populate: {
              path: "owner",
              select: "ownerName",
            },
          },
        ],
      });
    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found.",
      });
    }
    // A BL with no containers yet is pending, not completed.
    const allCompleted =
      assignment.containers.length > 0 &&
      assignment.containers.every((c) => c.status === "completed");
    const overallStatus = allCompleted ? "completed" : "pending";
    const assignmentWithStatus = {
      ...assignment.toObject(),
      status: overallStatus,
    };
    res.status(200).json({
      success: true,
      data: redactAssignment(assignmentWithStatus, req.authRole),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not load this assignment. Please try again.",
    });
  }
};
exports.getAssignLorryByIds = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Assignment ID format.",
      });
    }
    const assignment = await AssignLorry.aggregate([
      {
        $match: { _id: new mongoose.Types.ObjectId(id) },
      },
      {
        $lookup: {
          from: "users",
          localField: "createdBy",
          foreignField: "_id",
          as: "createdBy",
        },
      },
      { $unwind: { path: "$createdBy", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "users",
          localField: "updatedBy",
          foreignField: "_id",
          as: "updatedBy",
        },
      },
      { $unwind: { path: "$updatedBy", preserveNullAndEmptyArrays: true } },
      {
        $unwind: { path: "$containers", preserveNullAndEmptyArrays: true },
      },
      {
        $lookup: {
          from: "lorries",
          localField: "containers.lorryId",
          foreignField: "_id",
          as: "containers.lorry",
        },
      },

      {
        $unwind: {
          path: "$containers.lorry",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: "lorries",
          let: { lorry_id: "$containers.lorryId" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$_id", "$$lorry_id"] },
              },
            },
            {
              $project: {
                _id: 0,
                lorryNum: 1,
                capacity: 1,
                owner: 1,
              },
            },
          ],
          as: "lorryInfo",
        },
      },
      {
        $unwind: { path: "$lorryInfo", preserveNullAndEmptyArrays: true },
      },
      {
        $addFields: {
          "containers.lorryNum": "$lorryInfo.lorryNum",
          "containers.capacity": "$lorryInfo.capacity",
          "containers.owner": "$lorryInfo.owner",
        },
      },
      {
        $unset: "containers.lorry",
      },

      {
        $unwind: {
          path: "$containers.createdBy",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: "users",
          let: { created_id: "$containers.createdBy" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$_id", "$$created_id"] },
              },
            },
            {
              $project: {
                _id: 0,
                fullName: 1,
              },
            },
          ],
          as: "createdInfo",
        },
      },
      {
        $unwind: { path: "$createdInfo", preserveNullAndEmptyArrays: true },
      },
      {
        $addFields: {
          "containers.createdBy": "$createdInfo.fullName",
        },
      },

      {
        $unwind: {
          path: "$containers.updatedBy",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: "users",
          let: { updated_id: "$containers.updatedBy" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$_id", "$$updated_id"] },
              },
            },
            {
              $project: {
                _id: 0,
                fullName: 1,
              },
            },
          ],
          as: "updatedInfo",
        },
      },
      {
        $unwind: { path: "$updatedInfo", preserveNullAndEmptyArrays: true },
      },
      {
        $addFields: {
          "containers.updatedBy": "$updatedInfo.fullName",
        },
      },

      {
        $lookup: {
          from: "buyers",
          let: { buyer_id: "$containers.buyer" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$_id", "$$buyer_id"] },
              },
            },
            {
              $project: {
                name: 1,
                address: 1,
              },
            },
          ],
          as: "buyerInfo",
        },
      },
      {
        $unwind: { path: "$buyerInfo", preserveNullAndEmptyArrays: true },
      },
      {
        $addFields: {
          "containers.buyerName": "$buyerInfo.name",
          "containers.buyerAddress": "$buyerInfo.address",
          "containers.buyer": {
            $cond: [
              { $ifNull: ["$buyerInfo._id", false] },
              {
                _id: "$buyerInfo._id",
                name: "$buyerInfo.name",
                address: "$buyerInfo.address",
              },
              "$containers.buyer",
            ],
          },
        },
      },
      {
        $unwind: {
          path: "$containers.destination",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: "destinations",
          let: { dest_id: "$containers.destination" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$_id", "$$dest_id"] },
              },
            },
            {
              $project: {
                _id: 0,
                location: 1,
                type: 1,
              },
            },
          ],
          as: "destinationInfo",
        },
      },
      {
        $unwind: { path: "$destinationInfo", preserveNullAndEmptyArrays: true },
      },
      {
        $addFields: {
          "containers.destinationlocation": "$destinationInfo.location",
          "containers.destinationtype": "$destinationInfo.type",
        },
      },
      {
        $unwind: {
          path: "$containers.owner",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: "lorryowners",
          let: { owner_id: "$containers.owner" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$_id", "$$owner_id"] },
              },
            },
            {
              $project: {
                _id: 0,
                ownerName: 1,
                phoneNum: 1,
                companyName: 1,
              },
            },
          ],
          as: "ownerInfo",
        },
      },
      {
        $unwind: { path: "$ownerInfo", preserveNullAndEmptyArrays: true },
      },
      {
        $addFields: {
          "containers.lorryOwner": "$ownerInfo.ownerName",
          "containers.lorryownerphn": "$ownerInfo.phoneNum",
          "containers.lorryownerCompany": "$ownerInfo.companyName",
        },
      },
      {
        $group: {
          _id: "$_id",
          createdAt: { $first: "$createdAt" },
          updatedAt: { $first: "$updatedAt" },
          createdBy: { $first: "$createdBy" },
          updatedBy: { $first: "$updatedBy" },
          blNo: { $first: "$blNo" },
          cusdecDate: { $first: "$cusdecDate" },
          fclDueDate: { $first: "$fclDueDate" },
          cusdecNo: { $first: "$cusdecNo" },
          regNo: { $first: "$regNo" },
          item: { $first: "$item" },
          exporter: { $first: "$exporter" },
          importer: { $first: "$importer" },
          blCharges: { $first: "$blCharges" },
          requested: { $first: "$requested" },
          advance: { $first: "$advance" },
          otReceipts: { $first: "$otReceipts" },
          containers: { $push: "$containers" },
        },
      },

      {
        $project: {
          _id: 1,
          containers: 1,
          otReceipts: { $ifNull: ["$otReceipts", []] },
          createdAt: 1,
          updatedAt: 1,
          blNo: 1,
          cusdecDate: 1,
          fclDueDate: 1,
          cusdecNo: 1,
          regNo: 1,
          item: 1,
          exporter: 1,
          importer: 1,
          blCharges: 1,
          requested: 1,
          advance: 1,
          createdBy: "$createdBy.fullName",
          updatedBy: "$updatedBy.fullName",
        },
      },
    ]);
    if (!assignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found.",
      });
    }
    const newassignment = assignment[0];
    if (!newassignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found.",
      });
    }
    newassignment.containers = (newassignment.containers || []).filter(
      (c) => c && (c.containerNo || c._id)
    );

    const statusCount = newassignment.containers.reduce(
      (acc, container) => {
        const status = container.status;

        if (!acc[status]) {
          acc[status] = 0;
        }
        acc[status]++;
        return acc;
      },
      { "in-progress": 0, completed: 0, pending: 0, advanced: 0 }
    );

    // Determine overall status
    const allCompleted =
      newassignment.containers.length > 0 &&
      newassignment.containers.every((c) => c.status === "completed");
    const overallStatus = allCompleted ? "completed" : "pending";

    // Combine with assignment
    const assignmentWithStatus = {
      ...newassignment,
      status: overallStatus,
      ...statusCount, // add the counts here
    };

    res.status(200).json({
      success: true,
      data: redactAssignment(assignmentWithStatus, req.authRole),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not load this assignment. Please try again.",
    });
  }
};
exports.deleteAssignLorry = async (req, res) => {
  try {
    const { id } = req.params;
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = req.body?.password;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "Admin email and password are required.",
      });
    }

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Assignment ID format.",
      });
    }

    const invalidAdmin = () =>
      res.status(403).json({
        success: false,
        message: "Invalid admin credentials.",
      });

    const adminUser = await User.findOne({ email })
      .select("+password")
      .populate("roleId", "roleName admin permission denied status");

    if (!adminUser) return invalidAdmin();

    const passwordMatch = await bcrypt.compare(password, adminUser.password);
    if (!passwordMatch) return invalidAdmin();
    if (!isActiveFlag(adminUser.status)) return invalidAdmin();

    const role =
      adminUser.roleId && typeof adminUser.roleId === "object"
        ? adminUser.roleId
        : null;
    if (!role || !isActiveFlag(role.status) || !isAdminRole(role)) {
      return invalidAdmin();
    }

    const deletedAssignment = await AssignLorry.findByIdAndDelete(id);

    if (!deletedAssignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found.",
      });
    }

    const fileKeys = [];
    for (const container of deletedAssignment.containers || []) {
      for (const doc of container.documents || []) {
        if (doc.storageKey) fileKeys.push(doc.storageKey);
      }
    }
    if (fileKeys.length) {
      try {
        await require("../../lib/fileStore").removeMany(fileKeys);
      } catch (error) {
        console.error("Could not remove container files:", error.message);
      }
    }

    syncAssignment(req, "deleted", id);
    res.status(200).json({
      success: true,
      message: "Assignment deleted successfully.",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not delete the assignment. Please try again.",
    });
  }
};
exports.updateBasicinfo = async (req, res) => {
  try {
    const { id } = req.params;
    const { userid } = req.tokenData;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Assignment ID format.",
      });
    }

    const {
      blNo,
      cusdecDate,
      fclDueDate,
      cusdecNo,
      regNo,
      item,
      exporter,
      importer,
    } = req.body || {};

    const updatedAssignment = await AssignLorry.findByIdAndUpdate(
      id,
      {
        $set: {
          blNo,
          cusdecDate,
          fclDueDate: fclDueDate || "",
          cusdecNo,
          regNo,
          item,
          exporter,
          importer,
          updatedBy: userid,
          updatedAt: new Date(),
        },
      },
      { new: true, runValidators: true }
    );

    if (!updatedAssignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found.",
      });
    }

    syncAssignment(req, "updated", id);
    res.status(200).json({
      success: true,
      message: "Assignment updated successfully.",
      data: {
        blNo: updatedAssignment.blNo,
        cusdecDate: updatedAssignment.cusdecDate,
        fclDueDate: updatedAssignment.fclDueDate,
        cusdecNo: updatedAssignment.cusdecNo,
        regNo: updatedAssignment.regNo,
        item: updatedAssignment.item,
        exporter: updatedAssignment.exporter,
        importer: updatedAssignment.importer,
      },
    });
  } catch (error) {
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({
        success: false,
        message: formatSaveError(error),
      });
    }
    res.status(500).json({
      success: false,
      message: "Could not update the assignment. Please try again.",
    });
  }
};
const blChargeAmount = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

const blChargeDate = (value) => {
  const text = String(value || "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
};

const blChargeRows = (rows, withName = false) =>
  (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const amount = blChargeAmount(row?.amount);
      if (!withName) return { date: blChargeDate(row?.date), amount };
      return { name: String(row?.name || "").trim(), amount };
    })
    .filter((row) => row.amount > 0 || (withName && row.name));

const DEPOSIT_KEYS = [
  "depositStatus",
  "depositDate",
  "depositSubmittedDate",
  "depositReceivedDate",
  "depositReceivedAmount",
];

/**
 * Container deposit follow-up from the form: only what its step needs.
 * A deposit amount means Refund. FCL can be submitted with or without one;
 * a received amount needs one.
 */
function readDeposit(body, containerDeposit) {
  // "no-deposit" was a choice in the first version; now an empty amount says it.
  const status =
    body.depositStatus === "no-deposit" ? "" : String(body.depositStatus || "");
  const deposit = {
    depositStatus: status,
    depositDate: containerDeposit > 0 ? blChargeDate(body.depositDate) : "",
    depositSubmittedDate: "",
    depositReceivedDate: "",
    depositReceivedAmount: 0,
  };
  if (!["", "submitted", "received"].includes(status)) {
    return { error: "Invalid deposit status." };
  }
  if (status === "submitted" || status === "received") {
    deposit.depositSubmittedDate = blChargeDate(body.depositSubmittedDate);
    if (!deposit.depositSubmittedDate) return { error: "Enter the FCL submitted date." };
  }
  if (status === "received") {
    if (!containerDeposit) return { error: "Enter the container deposit amount." };
    const received = Number(body.depositReceivedAmount);
    deposit.depositReceivedDate = blChargeDate(body.depositReceivedDate);
    if (!deposit.depositReceivedDate) return { error: "Enter the deposit received date." };
    if (!Number.isFinite(received) || received < 0 || received > containerDeposit) {
      return { error: "Received amount must be between 0 and the container deposit." };
    }
    deposit.depositReceivedAmount = received;
  }
  return { deposit };
}

exports.updateBlCharges = async (req, res) => {
  try {
    const { id } = req.params;
    const { userid } = req.tokenData;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid Assignment ID format.",
      });
    }

    const body = req.body || {};
    const blCharges = {
      impNo: String(body.impNo || "").trim().slice(0, 100),
      shippingLine: mongoose.Types.ObjectId.isValid(body.shippingLine)
        ? body.shippingLine
        : null,
      doCharges: blChargeAmount(body.doCharges),
      containerDeposit: blChargeAmount(body.containerDeposit),
      slpaCharges: blChargeAmount(body.slpaCharges),
      slsiCharge: blChargeAmount(body.slsiCharge),
      rctCharges: blChargeAmount(body.rctCharges),
      portRent: blChargeRows(body.portRent),
      shippingRent: blChargeRows(body.shippingRent),
      duty: blChargeAmount(body.duty),
      dutyReceiptNo: String(body.dutyReceiptNo || "").trim().slice(0, 100),
      clearingFee: blChargeAmount(body.clearingFee),
      transport: blChargeAmount(body.transport),
      transportCommission: blChargeAmount(body.transportCommission),
      others: blChargeRows(body.others, true),
      updatedAt: new Date(),
    };

    if (body.depositStatus === undefined) {
      // A page opened before this feature does not send these; keep what is saved.
      const saved = await AssignLorry.findById(id).select("blCharges").lean();
      DEPOSIT_KEYS.forEach((key) => {
        if (saved?.blCharges?.[key] !== undefined) blCharges[key] = saved.blCharges[key];
      });
    } else {
      const { deposit, error } = readDeposit(body, blCharges.containerDeposit);
      if (error) return res.status(400).json({ success: false, message: error });
      Object.assign(blCharges, deposit);
    }

    const updatedAssignment = await AssignLorry.findByIdAndUpdate(
      id,
      { $set: { blCharges, updatedBy: userid } },
      { new: true }
    );

    if (!updatedAssignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found.",
      });
    }

    syncAssignment(req, "updated", id);
    res.status(200).json({
      success: true,
      message: "BL charges updated successfully.",
      data: { blCharges: updatedAssignment.toObject().blCharges },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not update BL charges. Please try again.",
    });
  }
};

exports.addContainer = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid Assignment ID format." });
    }

    const assignment = await AssignLorry.findById(id);
    if (!assignment) {
      return res
        .status(404)
        .json({ success: false, message: "Assignment not found." });
    }

    const newContainer = stripDeniedFromBody(req.body, req.authRole, "add");
    const blocked = await rejectDisallowedLorries(req.authRole, [
      newContainer.lorryId,
    ]);
    if (blocked) {
      return res.status(403).json({ success: false, message: blocked });
    }
    const sourceResult = await applyTripFromSource(assignment, newContainer);
    if (typeof sourceResult === "string") {
      return res.status(400).json({ success: false, message: sourceResult });
    }
    const { userid } = req.tokenData;
    newContainer.createdBy = userid;
    newContainer.updatedBy = userid;
    newContainer.createdAt = new Date();
    newContainer.updatedAt = new Date();
    if (newContainer.balancePaid && !newContainer.balanceDate) {
      newContainer.balanceDate = new Date();
    }
    if (!newContainer.destination) {
      delete newContainer.destination;
    }
    const buyerId = buyerRef(newContainer.buyer);
    if (!buyerId) {
      delete newContainer.buyer;
    } else if (!mongoose.Types.ObjectId.isValid(buyerId)) {
      return res
        .status(400)
        .json({ success: false, message: "Please select a valid buyer." });
    } else {
      newContainer.buyer = buyerId;
    }
    if (!newContainer.demoundDate) {
      delete newContainer.demoundDate;
    }
    newContainer.billNumber = String(newContainer.billNumber || "").trim();
    const containerOut = normalizeContainerOut(newContainer.containerOut);
    if (containerOut === null) {
      return res.status(400).json({
        success: false,
        message: "Container Out must be RCT, OUT PASS, SCAN, or YARD.",
      });
    }
    if (containerOut) newContainer.containerOut = containerOut;
    else delete newContainer.containerOut;
    const [vocNo] = await nextVocNumbers(1);
    newContainer.vocNo = vocNo;
    const dated = applyAdvancedDate(newContainer);
    delete dated.heldUpExtraDays;
    delete dated.heldUpRate;
    dated.heldUp = Number(dated.heldUp) || 0;
    Object.assign(newContainer, dated);
    if (!dated.advancedDate) delete newContainer.advancedDate;
    newContainer.fcl = emptyFcl();

    if (newContainer.status === "completed") {
      const message = completeRequiresMessage(newContainer);
      if (message) {
        return res.status(400).json({ success: false, message });
      }
    }

    const updatedAssignment = await AssignLorry.findByIdAndUpdate(
      id,
      { $push: { containers: newContainer } },
      { new: true, runValidators: true }
    );

    if (!updatedAssignment) {
      return res
        .status(404)
        .json({ success: false, message: "Assignment not found." });
    }

    if (sourceResult?._id && sourceResult.tripKind !== "yard") {
      const locked = completedLockMessage(req.authRole, sourceResult);
      if (locked) {
        return res.status(403).json({ success: false, message: locked });
      }
      await AssignLorry.updateOne(
        { _id: id, "containers._id": sourceResult._id },
        { $set: { "containers.$.tripKind": "yard" } }
      );
    }

    syncAssignment(req, "updated", id);
    res.status(200).json({
      success: true,
      message: "Container added successfully.",
      data: updatedAssignment,
    });
  } catch (error) {
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({
        success: false,
        message: formatSaveError(error),
      });
    }
    res.status(500).json({
      success: false,
      message: "Could not add the container. Please try again.",
    });
  }
};
exports.removeContainer = async (req, res) => {
  try {
    const { id, containerId } = req.params;

    if (
      !mongoose.Types.ObjectId.isValid(id) ||
      !mongoose.Types.ObjectId.isValid(containerId)
    ) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid ID format provided." });
    }

    const assignment = await AssignLorry.findById(id);
    if (!assignment) {
      return res
        .status(404)
        .json({ success: false, message: "Assignment not found." });
    }
    const removing = assignment.containers.id(containerId);
    const locked = completedLockMessage(req.authRole, removing);
    if (locked) {
      return res.status(403).json({ success: false, message: locked });
    }

    const updatedAssignment = await AssignLorry.findByIdAndUpdate(
      id,
      { $pull: { container: { _id: containerId } } },
      { new: true }
    );

    if (!updatedAssignment) {
      return res
        .status(404)
        .json({ success: false, message: "Assignment not found." });
    }

    syncAssignment(req, "updated", id);
    res.status(200).json({
      success: true,
      message: "Container removed successfully.",
      data: updatedAssignment,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not remove the container. Please try again.",
    });
  }
};
exports.updateContainerDetails = async (req, res) => {
  try {
    const { id, containerId } = req.params;
    const body = stripDeniedFromBody(req.body || {}, req.authRole);
    const allowed = [
      "containerNo",
      "billNumber",
      "containerOut",
      "lorryId",
      "loadingDate",
      "demoundDate",
      "buyer",
      "destination",
      "weight",
      "receivedWeight",
      "declaredWeight",
      "dayHire",
      "advanced",
      "advancedDate",
      "balancePaid",
      "balanceDate",
      "outHire",
      "other",
      "heldUp",
      "agentFee",
      "transportCommission",
      "status",
      "return",
      "note",
    ];
    const { userid } = req.tokenData;

    if (
      !mongoose.Types.ObjectId.isValid(id) ||
      !mongoose.Types.ObjectId.isValid(containerId)
    ) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid ID format provided." });
    }

    if (body.lorryId) {
      const blocked = await rejectDisallowedLorries(req.authRole, [body.lorryId]);
      if (blocked) {
        return res.status(403).json({ success: false, message: blocked });
      }
    }

    const $set = {
      "containers.$.updatedBy": userid,
      "containers.$.updatedAt": new Date(),
    };
    const $unset = {};
    if (body.fclExtendedDate !== undefined) {
      const raw = String(body.fclExtendedDate || "").trim();
      if (!raw) {
        $unset["containers.$.fclExtendedDate"] = 1;
      } else {
        const part = raw.slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(part)) {
          return res.status(400).json({
            success: false,
            message: "FCL extended date must be a valid date.",
          });
        }
        $set["containers.$.fclExtendedDate"] = part;
      }
    }
    if (body.buyer !== undefined) {
      const id = buyerRef(body.buyer);
      if (id && !mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({
          success: false,
          message: "Please select a valid buyer.",
        });
      }
    }
    if (
      body.containerOut !== undefined &&
      normalizeContainerOut(body.containerOut) === null
    ) {
      return res.status(400).json({
        success: false,
        message: "Container Out must be RCT, OUT PASS, SCAN, or YARD.",
      });
    }
    allowed.forEach((key) => {
      if (body[key] !== undefined) {
        if (key === "billNumber") {
          $set["containers.$.billNumber"] = String(body[key] || "").trim();
          return;
        }
        if (key === "containerOut") {
          const containerOut = normalizeContainerOut(body[key]);
          if (containerOut === null) return;
          if (!containerOut) {
            $unset["containers.$.containerOut"] = 1;
            return;
          }
          $set["containers.$.containerOut"] = containerOut;
          return;
        }
        if (key === "destination" && !body[key]) return;
        if (key === "buyer") {
          const id = buyerRef(body[key]);
          if (!id) {
            $unset["containers.$.buyer"] = 1;
            return;
          }
          if (!mongoose.Types.ObjectId.isValid(id)) {
            return;
          }
          $set["containers.$.buyer"] = id;
          return;
        }
        if (key === "advancedDate") return;
        if (key === "demoundDate" && !body[key]) {
          $unset["containers.$.demoundDate"] = 1;
          return;
        }
        if (key === "receivedWeight" || key === "declaredWeight") {
          const amount = Number(body[key]);
          $set[`containers.$.${key}`] = Number.isFinite(amount) && amount > 0 ? amount : 0;
          return;
        }
        $set[`containers.$.${key}`] = body[key];
      }
    });
    if (body.balancePaid && body.balanceDate === undefined) {
      $set["containers.$.balanceDate"] = new Date();
    }

    const existingAssignment = await AssignLorry.findOne({
      _id: id,
      "containers._id": containerId,
    });
    const extendedPart = $set["containers.$.fclExtendedDate"];
    if (extendedPart && existingAssignment?.fclDueDate) {
      const due = String(existingAssignment.fclDueDate).slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(due) && extendedPart < due) {
        return res.status(400).json({
          success: false,
          message: "FCL extended date cannot be before the FCL due date.",
        });
      }
    }
    const existing = existingAssignment?.containers?.id(containerId);
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found or container does not exist.",
      });
    }
    const locked = completedLockMessage(req.authRole, existing);
    if (locked) {
      return res.status(403).json({ success: false, message: locked });
    }
    if (existing) {
      const dated = applyAdvancedDate({
        advanced: body.advanced ?? existing.advanced,
        advancedDate:
          body.advancedDate !== undefined
            ? body.advancedDate
            : existing.advancedDate,
      });
      if (dated.advancedDate) {
        $set["containers.$.advancedDate"] = dated.advancedDate;
      } else {
        $unset["containers.$.advancedDate"] = 1;
      }
      const nextStatus =
        body.status !== undefined ? body.status : existing.status;
      if (nextStatus === "completed") {
        const message = completeRequiresMessage({
          weight: body.weight !== undefined ? body.weight : existing.weight,
          dayHire: body.dayHire !== undefined ? body.dayHire : existing.dayHire,
          advanced:
            body.advanced !== undefined ? body.advanced : existing.advanced,
        });
        if (message) {
          return res.status(400).json({ success: false, message });
        }
      }
    }

    const updatedAssignment = await AssignLorry.findOneAndUpdate(
      { _id: id, "containers._id": containerId },
      Object.keys($unset).length ? { $set, $unset } : { $set },
      {
        new: true,
      }
    );

    if (!updatedAssignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found or container does not exist.",
      });
    }

    syncAssignment(req, "updated", id);
    res.status(200).json({
      success: true,
      message: "Container details updated successfully.",
      data: updatedAssignment,
    });
  } catch (error) {
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({
        success: false,
        message: formatSaveError(error),
      });
    }
    res.status(500).json({
      success: false,
      message: "Could not update the container. Please try again.",
    });
  }
};
exports.payContainerBalance = async (req, res) => {
  try {
    if (!canEditField(req.authRole, "balancePaid")) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to pay container balances.",
      });
    }
    const { id, containerId } = req.params;
    const { userid } = req.tokenData;
    const balanceDate = req.body.balanceDate || new Date();
    const fclReceivedDate = req.body.fclReceivedDate
      ? String(req.body.fclReceivedDate).trim()
      : "";

    if (
      !mongoose.Types.ObjectId.isValid(id) ||
      !mongoose.Types.ObjectId.isValid(containerId)
    ) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid ID format provided." });
    }

    const assignment = await AssignLorry.findById(id);
    if (!assignment) {
      return res
        .status(404)
        .json({ success: false, message: "Assignment not found." });
    }

    const container = assignment.containers.id(containerId);
    if (!container) {
      return res
        .status(404)
        .json({ success: false, message: "Container does not exist." });
    }
    const locked = completedLockMessage(req.authRole, container);
    if (locked) {
      return res.status(403).json({ success: false, message: locked });
    }

    const charged = container.toObject ? container.toObject() : container;
    const chargeKeys = [
      "weight",
      "dayHire",
      "outHire",
      "other",
      "heldUp",
      "return",
    ];
    const total = chargeKeys.reduce(
      (sum, key) => sum + Number(charged[key] || 0),
      0
    );
    const remaining =
      total -
      Number(container.advanced || 0) -
      Number(container.balancePaid || 0);

    if (remaining <= 0) {
      return res.status(400).json({
        success: false,
        message: "This container has no remaining balance.",
      });
    }

    const $set = {
      "containers.$.balancePaid":
        Number(container.balancePaid || 0) + remaining,
      "containers.$.balanceDate": balanceDate,
      "containers.$.updatedBy": userid,
      "containers.$.updatedAt": new Date(),
    };

    if (fclReceivedDate) {
      const applied = withFclReceivedDate(container.fcl, fclReceivedDate);
      if (applied.error) {
        return res.status(400).json({ success: false, message: applied.error });
      }
      $set["containers.$.fcl"] = applied.fcl;
    }

    const updatedAssignment = await AssignLorry.findOneAndUpdate(
      { _id: id, "containers._id": containerId },
      { $set },
      { new: true }
    );

    const populated = await loadAssignmentForSync(id);
    syncAssignment(req, "updated", id);
    res.status(200).json({
      success: true,
      message: "Balance paid successfully.",
      data: populated
        ? redactAssignment(populated, req.authRole)
        : updatedAssignment,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not pay the container balance. Please try again.",
    });
  }
};

exports.revokeContainerBalance = async (req, res) => {
  try {
    if (!isAdminRole(req.authRole)) {
      return res.status(403).json({
        success: false,
        message: "Only an administrator can revoke a balance payment.",
      });
    }
    const { id, containerId } = req.params;
    const { userid } = req.tokenData;

    if (
      !mongoose.Types.ObjectId.isValid(id) ||
      !mongoose.Types.ObjectId.isValid(containerId)
    ) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid ID format provided." });
    }

    const assignment = await AssignLorry.findById(id);
    if (!assignment) {
      return res
        .status(404)
        .json({ success: false, message: "Assignment not found." });
    }

    const container = assignment.containers.id(containerId);
    if (!container) {
      return res
        .status(404)
        .json({ success: false, message: "Container does not exist." });
    }
    const locked = completedLockMessage(req.authRole, container);
    if (locked) {
      return res.status(403).json({ success: false, message: locked });
    }

    const paid = Number(container.balancePaid || 0);
    if (paid <= 0) {
      return res.status(400).json({
        success: false,
        message: "This container has no balance paid to revoke.",
      });
    }

    const updatedAssignment = await AssignLorry.findOneAndUpdate(
      { _id: id, "containers._id": containerId },
      {
        $set: {
          "containers.$.balancePaid": 0,
          "containers.$.updatedBy": userid,
          "containers.$.updatedAt": new Date(),
        },
        $unset: {
          "containers.$.balanceDate": "",
        },
      },
      { new: true }
    );

    const populated = await loadAssignmentForSync(id);
    syncAssignment(req, "updated", id);
    res.status(200).json({
      success: true,
      message: "Balance payment revoked.",
      data: populated
        ? redactAssignment(populated, req.authRole)
        : updatedAssignment,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not revoke the balance payment. Please try again.",
    });
  }
};

const hireChargeKeys = [
  "weight",
  "dayHire",
  "outHire",
  "other",
  "heldUp",
  "return",
];
const remainingHire = (container) => {
  const total = hireChargeKeys.reduce(
    (sum, key) => sum + Number(container[key] || 0),
    0
  );
  return (
    total -
    Number(container.advanced || 0) -
    Number(container.balancePaid || 0)
  );
};
exports.payContainersBalance = async (req, res) => {
  try {
    if (!canEditField(req.authRole, "balancePaid")) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to pay container balances.",
      });
    }
    const { id } = req.params;
    const { userid } = req.tokenData;
    const containerIds = Array.isArray(req.body.containerIds)
      ? req.body.containerIds
      : [];
    const balanceDate = req.body.balanceDate || new Date();
    const fclReceivedDate = req.body.fclReceivedDate
      ? String(req.body.fclReceivedDate).trim()
      : "";

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid ID format provided." });
    }
    if (!containerIds.length) {
      return res.status(400).json({
        success: false,
        message: "Select at least one container.",
      });
    }

    const assignment = await AssignLorry.findById(id);
    if (!assignment) {
      return res
        .status(404)
        .json({ success: false, message: "Assignment not found." });
    }

    let paidCount = 0;
    let fclError = "";
    containerIds.forEach((containerId) => {
      if (!mongoose.Types.ObjectId.isValid(containerId)) return;
      const container = assignment.containers.id(containerId);
      if (!container) return;
      if (completedLockMessage(req.authRole, container)) return;
      const remaining = remainingHire(container);
      if (remaining <= 0) return;
      if (fclReceivedDate) {
        const applied = withFclReceivedDate(container.fcl, fclReceivedDate);
        if (applied.error) {
          fclError = applied.error;
          return;
        }
        container.fcl = applied.fcl;
      }
      container.balancePaid = Number(container.balancePaid || 0) + remaining;
      container.balanceDate = balanceDate;
      container.updatedBy = userid;
      container.updatedAt = new Date();
      paidCount += 1;
    });

    if (fclError) {
      return res.status(400).json({ success: false, message: fclError });
    }

    if (!paidCount) {
      return res.status(400).json({
        success: false,
        message: "None of the selected containers have a remaining balance.",
      });
    }

    assignment.updatedBy = userid;
    await assignment.save();

    const populated = await loadAssignmentForSync(id);
    syncAssignment(req, "updated", id);
    res.status(200).json({
      success: true,
      message: "Balances paid successfully.",
      data: populated
        ? redactAssignment(populated, req.authRole)
        : assignment,
      paidCount,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not pay the selected balances. Please try again.",
    });
  }
};
exports.updatedContainerStatus = async (req, res) => {
  try {
    const { id, containerId } = req.params;
    const { status, fcl, tripKind } = req.body;
    const { userid } = req.tokenData;

    if (
      !mongoose.Types.ObjectId.isValid(id) ||
      !mongoose.Types.ObjectId.isValid(containerId)
    ) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid ID format provided." });
    }

    if (status === undefined && fcl === undefined && tripKind === undefined) {
      return res.status(400).json({
        success: false,
        message: "No status or FCL update provided.",
      });
    }

    const clearingYard =
      tripKind === "" || tripKind === null || tripKind === "none";
    if (tripKind !== undefined && tripKind !== "yard" && !clearingYard) {
      return res.status(400).json({
        success: false,
        message: "Only yard can be marked on the container card.",
      });
    }

    const assignment = await AssignLorry.findOne({
      _id: id,
      "containers._id": containerId,
    });
    const container = assignment?.containers?.id(containerId);
    if (!assignment || !container) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found or container does not exist.",
      });
    }
    const locked = completedLockMessage(req.authRole, container);
    if (locked) {
      return res.status(403).json({ success: false, message: locked });
    }

    if (status === "completed") {
      const message = completeRequiresMessage(container);
      if (message) {
        return res.status(400).json({ success: false, message });
      }
    }

    if (tripKind === "yard") {
      if (container.tripKind === "onward" || container.sourceContainerId) {
        return res.status(400).json({
          success: false,
          message: "A store trip cannot be marked as yard.",
        });
      }
    }

    if (clearingYard) {
      if (!isAdminRole(req.authRole)) {
        return res.status(403).json({
          success: false,
          message: "Only an administrator can reverse a yard mark.",
        });
      }
      if (container.tripKind !== "yard") {
        return res.status(400).json({
          success: false,
          message: "This container is not marked as yard.",
        });
      }
      if (container.sourceContainerId) {
        return res.status(400).json({
          success: false,
          message: "A store trip cannot be reversed this way.",
        });
      }
      const hasOnward = (assignment.containers || []).some(
        (item) => String(item.sourceContainerId || "") === String(container._id)
      );
      if (hasOnward) {
        return res.status(400).json({
          success: false,
          message: "Remove the store trip before reversing the yard mark.",
        });
      }
    }

    const $set = {
      "containers.$.updatedBy": userid,
      "containers.$.updatedAt": new Date(),
    };
    const $unset = {};
    if (status !== undefined) {
      $set["containers.$.status"] = status;
    }
    if (tripKind === "yard") {
      $set["containers.$.tripKind"] = tripKind;
    }
    if (clearingYard) {
      $unset["containers.$.tripKind"] = 1;
    }
    if (fcl !== undefined) {
      const applied = applyFclToContainer({ fcl });
      if (applied.error) {
        return res.status(400).json({
          success: false,
          message: applied.error,
        });
      }
      $set["containers.$.fcl"] = applied.fcl;
    }

    const updatedAssignment = await AssignLorry.findOneAndUpdate(
      { _id: id, "containers._id": containerId },
      Object.keys($unset).length ? { $set, $unset } : { $set },
      { new: true }
    );
    if (!updatedAssignment) {
      return res.status(404).json({
        success: false,
        message: "Assignment not found or container does not exist.",
      });
    }
    syncAssignment(req, "updated", id);
    res.status(200).json({
      success: true,
      message: "Container details updated successfully.",
      data: updatedAssignment,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not update the container status. Please try again.",
    });
  }
};
