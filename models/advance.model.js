const mongoose = require("mongoose");

const amount = { type: Number, default: 0, min: [0, "Amounts cannot be negative."] };

// An extra "Others" charge on a BL, with its own title. A BL can have many.
const otherChargeSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, "Others charge title is required."],
      trim: true,
      maxlength: [100, "Others charge title cannot be longer than 100 characters."],
    },
    amount,
  },
  { _id: true }
);

// One BL on an advance request: the estimated charges for that BL.
const advanceItemSchema = new mongoose.Schema(
  {
    blNo: { type: String, required: [true, "BL number is required."], trim: true },
    assignment: { type: mongoose.Schema.Types.ObjectId, ref: "AssignLorry" },
    doCharges: amount,
    slpaCharges: amount,
    entry: amount,
    duty: amount,
    transport: amount,
    slsiCharge: amount,
    portRent: amount,
    shippingRent: amount,
    others: { type: [otherChargeSchema], default: [] },
  },
  { _id: true }
);

// One part of the advance payment. An importer can pay with cash, bank
// transfer and cheque at the same time, so a payment has one line per method.
const paymentLineSchema = new mongoose.Schema(
  {
    method: {
      type: String,
      enum: ["cash", "bank", "cheque"],
      required: [true, "Payment method is required."],
    },
    amount: { type: Number, required: true, min: [0, "Amounts cannot be negative."] },
    reference: { type: String, trim: true, default: "" },
  },
  { _id: false }
);

const advanceSchema = new mongoose.Schema(
  {
    advanceNo: { type: Number, required: true, unique: true },
    importer: {
      type: String,
      required: [true, "Importer is required."],
      trim: true,
      maxlength: [120, "Importer cannot be longer than 120 characters."],
    },
    // Item picked from the Items list; copied to each BL's assignment.
    item: {
      type: String,
      trim: true,
      default: "",
      maxlength: [120, "Item cannot be longer than 120 characters."],
    },
    date: { type: String, required: [true, "Date is required."], trim: true },
    items: { type: [advanceItemSchema], default: [] },
    estimatedAmount: { type: Number, default: 0 },
    payment: {
      status: { type: String, enum: ["unpaid", "paid"], default: "unpaid" },
      // Total of all payment lines.
      amount: { type: Number, default: 0 },
      date: { type: String, default: "" },
      lines: { type: [paymentLineSchema], default: [] },
      paidBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      paidAt: { type: Date, default: null },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

const Advance =
  mongoose.models.Advance || mongoose.model("Advance", advanceSchema);

module.exports = Advance;
