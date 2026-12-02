const { ShippingLine } = require("../../models");
const mongoose = require("mongoose");
const { emitChange } = require("../../lib/socket");

function formatSaveError(error) {
  if (error?.name === "ValidationError") {
    const messages = Object.values(error.errors || {})
      .map((item) => item.message)
      .filter(Boolean);
    if (messages.length) return messages.join(" ");
  }
  return error?.message || "Something went wrong. Please try again.";
}

function sendError(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readShippingLine(body) {
  return {
    name: String(body?.name || "").trim(),
    phone: String(body?.phone || "").trim(),
  };
}

function validateShippingLine(line) {
  if (!line.name) return "Name is required.";
  if (line.name.length > 120) return "Name cannot be longer than 120 characters.";
  if (line.phone.length > 40) {
    return "Phone number cannot be longer than 40 characters.";
  }
  return "";
}

function findDuplicate(name, excludeId) {
  const query = {
    name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
  };
  if (excludeId) query._id = { $ne: excludeId };
  return ShippingLine.findOne(query);
}

exports.createShippingLine = async (req, res) => {
  try {
    const input = readShippingLine(req.body);
    const message = validateShippingLine(input);
    if (message) return sendError(res, 400, message);

    const existing = await findDuplicate(input.name);
    if (existing) {
      return sendError(
        res,
        400,
        `A shipping line named "${input.name}" already exists.`
      );
    }

    const shippingLine = await ShippingLine.create(input);
    emitChange(req, {
      module: "shippingline",
      action: "created",
      id: shippingLine._id,
      data: shippingLine,
    });
    res.status(201).json({ success: true, data: shippingLine });
  } catch (error) {
    if (error.name === "ValidationError") {
      return sendError(res, 400, formatSaveError(error));
    }
    res.status(500).json({
      success: false,
      message: "Could not create the shipping line. Please try again.",
    });
  }
};

exports.getAllShippingLines = async (req, res) => {
  try {
    const shippingLines = await ShippingLine.find({}).sort({
      name: 1,
      createdAt: -1,
    });
    res.status(200).json({
      success: true,
      count: shippingLines.length,
      data: shippingLines,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not load shipping lines. Please try again.",
    });
  }
};

exports.updateShippingLine = async (req, res) => {
  try {
    const { shippingLineId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(shippingLineId)) {
      return sendError(res, 400, "Invalid shipping line ID.");
    }

    const input = readShippingLine(req.body);
    const message = validateShippingLine(input);
    if (message) return sendError(res, 400, message);

    const existing = await findDuplicate(input.name, shippingLineId);
    if (existing) {
      return sendError(
        res,
        400,
        `A shipping line named "${input.name}" already exists.`
      );
    }

    const shippingLine = await ShippingLine.findByIdAndUpdate(
      shippingLineId,
      input,
      { new: true, runValidators: true }
    );
    if (!shippingLine) return sendError(res, 404, "Shipping line not found.");

    emitChange(req, {
      module: "shippingline",
      action: "updated",
      id: shippingLine._id,
      data: shippingLine,
    });
    res.status(200).json({ success: true, data: shippingLine });
  } catch (error) {
    if (error.name === "ValidationError") {
      return sendError(res, 400, formatSaveError(error));
    }
    res.status(500).json({
      success: false,
      message: "Could not update the shipping line. Please try again.",
    });
  }
};
