const mongoose = require("mongoose");

const importerSchema = new mongoose.Schema(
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
    address: {
      type: String,
      trim: true,
      default: "",
      maxlength: [300, "Address cannot be longer than 300 characters."],
    },
  },
  { timestamps: true }
);

importerSchema.index({ name: 1 });

const Importer =
  mongoose.models.Importer ||
  mongoose.model("Importer", importerSchema);

module.exports = Importer;
