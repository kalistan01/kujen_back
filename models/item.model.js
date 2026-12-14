const mongoose = require("mongoose");

// Items picked on assignments and advances, like importers.
const itemSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required."],
      trim: true,
      maxlength: [120, "Name cannot be longer than 120 characters."],
    },
    description: {
      type: String,
      trim: true,
      default: "",
      maxlength: [300, "Description cannot be longer than 300 characters."],
    },
  },
  { timestamps: true }
);

itemSchema.index({ name: 1 });

const Item = mongoose.models.Item || mongoose.model("Item", itemSchema);

module.exports = Item;
