const mongoose = require("mongoose");

const shippingLineSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required."],
      trim: true,
      maxlength: [120, "Name cannot be longer than 120 characters."],
    },
    phone: {
      type: String,
      trim: true,
      default: "",
      maxlength: [40, "Phone number cannot be longer than 40 characters."],
    },
  },
  { timestamps: true }
);

shippingLineSchema.index({ name: 1 });

const ShippingLine =
  mongoose.models.ShippingLine ||
  mongoose.model("ShippingLine", shippingLineSchema);

module.exports = ShippingLine;
