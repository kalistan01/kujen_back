const { Importer } = require("../../models");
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

function readImporter(body) {
  return {
    name: String(body?.name || "").trim(),
    phone: String(body?.phone || "").trim(),
    address: String(body?.address || "").trim(),
  };
}

function validateImporter(line) {
  if (!line.name) return "Name is required.";
  if (line.name.length > 120) return "Name cannot be longer than 120 characters.";
  if (line.phone.length > 40) {
    return "Phone number cannot be longer than 40 characters.";
  }
  if (line.address.length > 300) {
    return "Address cannot be longer than 300 characters.";
  }
  return "";
}

function findDuplicate(name, excludeId) {
  const query = {
    name: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
  };
  if (excludeId) query._id = { $ne: excludeId };
  return Importer.findOne(query);
}

exports.createImporter = async (req, res) => {
  try {
    const input = readImporter(req.body);
    const message = validateImporter(input);
    if (message) return sendError(res, 400, message);

    const existing = await findDuplicate(input.name);
    if (existing) {
      return sendError(
        res,
        400,
        `An importer named "${input.name}" already exists.`
      );
    }

    const importer = await Importer.create(input);
    emitChange(req, {
      module: "importer",
      action: "created",
      id: importer._id,
      data: importer,
    });
    res.status(201).json({ success: true, data: importer });
  } catch (error) {
    if (error.name === "ValidationError") {
      return sendError(res, 400, formatSaveError(error));
    }
    res.status(500).json({
      success: false,
      message: "Could not create the importer. Please try again.",
    });
  }
};

exports.getAllImporters = async (req, res) => {
  try {
    const importers = await Importer.find({}).sort({
      name: 1,
      createdAt: -1,
    });
    res.status(200).json({
      success: true,
      count: importers.length,
      data: importers,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Could not load importers. Please try again.",
    });
  }
};

exports.updateImporter = async (req, res) => {
  try {
    const { importerId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(importerId)) {
      return sendError(res, 400, "Invalid importer ID.");
    }

    const input = readImporter(req.body);
    const message = validateImporter(input);
    if (message) return sendError(res, 400, message);

    const existing = await findDuplicate(input.name, importerId);
    if (existing) {
      return sendError(
        res,
        400,
        `An importer named "${input.name}" already exists.`
      );
    }

    const importer = await Importer.findByIdAndUpdate(
      importerId,
      input,
      { new: true, runValidators: true }
    );
    if (!importer) return sendError(res, 404, "Shipping line not found.");

    emitChange(req, {
      module: "importer",
      action: "updated",
      id: importer._id,
      data: importer,
    });
    res.status(200).json({ success: true, data: importer });
  } catch (error) {
    if (error.name === "ValidationError") {
      return sendError(res, 400, formatSaveError(error));
    }
    res.status(500).json({
      success: false,
      message: "Could not update the importer. Please try again.",
    });
  }
};
