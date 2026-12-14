const { Item } = require("../../models");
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

function readItem(body) {
  return {
    name: String(body?.name || "").trim(),
    description: String(body?.description || "").trim(),
  };
}

function validateItem(line) {
  if (!line.name) return "Name is required.";
  if (line.name.length > 120) return "Name cannot be longer than 120 characters.";
  if (line.description.length > 300) {
    return "Description cannot be longer than 300 characters.";
  }
  return "";
}

function findDuplicate(name, excludeId) {
  const query = {
    name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
  };
  if (excludeId) query._id = { $ne: excludeId };
  return Item.findOne(query);
}

exports.createItem = async (req, res) => {
  try {
    const input = readItem(req.body);
    const message = validateItem(input);
    if (message) return sendError(res, 400, message);

    const existing = await findDuplicate(input.name);
    if (existing) {
      return sendError(
        res,
        400,
        `An item named "${input.name}" already exists.`
      );
    }

    const item = await Item.create(input);
    emitChange(req, {
      module: "item",
      action: "created",
      id: item._id,
      data: item,
    });
    res.status(201).json({ success: true, data: item });
  } catch (error) {
    if (error.name === "ValidationError") {
      return sendError(res, 400, formatSaveError(error));
    }
    res.status(500).json({
      success: false,
      message: "Could not create the item. Please try again.",
    });
  }
};

exports.getAllItems = async (req, res) => {
  try {
    const items = await Item.find({}).sort({
      name: 1,
      createdAt: -1,
    });
    res.status(200).json({
      success: true,
      count: items.length,
      data: items,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not load items. Please try again.",
    });
  }
};

exports.updateItem = async (req, res) => {
  try {
    const { itemId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(itemId)) {
      return sendError(res, 400, "Invalid item ID.");
    }

    const input = readItem(req.body);
    const message = validateItem(input);
    if (message) return sendError(res, 400, message);

    const existing = await findDuplicate(input.name, itemId);
    if (existing) {
      return sendError(
        res,
        400,
        `An item named "${input.name}" already exists.`
      );
    }

    const item = await Item.findByIdAndUpdate(
      itemId,
      input,
      { new: true, runValidators: true }
    );
    if (!item) return sendError(res, 404, "Item not found.");

    emitChange(req, {
      module: "item",
      action: "updated",
      id: item._id,
      data: item,
    });
    res.status(200).json({ success: true, data: item });
  } catch (error) {
    if (error.name === "ValidationError") {
      return sendError(res, 400, formatSaveError(error));
    }
    res.status(500).json({
      success: false,
      message: "Could not update the item. Please try again.",
    });
  }
};
