const mongoose = require("mongoose");

const assignLorrySchema = new mongoose.Schema(
  {
    blNo: {
      type: String,
          required: [true, "BL number is required."],
      trim: true,
    },
    cusdecDate: {
      type: String,
      required: [true, "Cusdec date is required."],
      trim: true,
    },
    fclDueDate: {
      type: String,
      trim: true,
    },
    cusdecNo: {
      type: String,
      required: [true, "Cusdec number is required."],
      trim: true,
    },
    regNo: {
      type: String,
      required: [true, "Registration number is required."],
      trim: true,
    },
    item: {
      type: String,
      trim: true,
    },
    exporter: {
      type: String,
      trim: true,
    },
    importer: {
      type: String,
      trim: true,
    },
    blCharges: {
      impNo: { type: String, trim: true, default: "" },
      shippingLine: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "ShippingLine",
        default: null,
      },
      doCharges: { type: Number, default: 0 },
      containerDeposit: { type: Number, default: 0 },
      // Container deposit follow-up. Never part of the charges total.
      depositStatus: {
        type: String,
        enum: ["", "no-deposit", "submitted", "received"],
        default: "",
      },
      depositDate: { type: String, trim: true, default: "" },
      depositSubmittedDate: { type: String, trim: true, default: "" },
      depositReceivedDate: { type: String, trim: true, default: "" },
      depositReceivedAmount: { type: Number, default: 0 },
      slpaCharges: { type: Number, default: 0 },
      slsiCharge: { type: Number, default: 0 },
      rctCharges: { type: Number, default: 0 },
      portRent: [
        {
          date: { type: String, trim: true, default: "" },
          amount: { type: Number, default: 0 },
        },
      ],
      shippingRent: [
        {
          date: { type: String, trim: true, default: "" },
          amount: { type: Number, default: 0 },
        },
      ],
      duty: { type: Number, default: 0 },
      dutyReceiptNo: { type: String, trim: true, default: "" },
      clearingFee: { type: Number, default: 0 },
      transport: { type: Number, default: 0 },
      transportCommission: { type: Number, default: 0 },
      others: [
        {
          name: { type: String, trim: true, default: "" },
          amount: { type: Number, default: 0 },
        },
      ],
      updatedAt: { type: Date },
    },

    containers: [
      {
        status: {
          type: String,
          enum: ["in-progress", "completed", "pending", "advanced"],
          default: "pending",
        },
        containerNo: {
          type: String,
          required: [true, "Container No. is required."],
          trim: true,
        },
        vocNo: {
          type: String,
          required: [true, "VOC number is required."],
          trim: true,
        },
        billNumber: {
          type: String,
          trim: true,
          default: "",
        },
        containerOut: {
          type: String,
          enum: ["RCT", "OUT PASS", "SCAN", "YARD"],
          trim: true,
        },
        lorryId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Lorry",
          required: [true, "Please select a lorry."],
        },
        loadingDate: {
          type: Date,
          required: [true, "Loading date is required."],
        },
        demoundDate: {
          type: Date,
        },
        buyer: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Buyer",
        },
        destination: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Destination",
        },
        sourceContainerId: {
          type: mongoose.Schema.Types.ObjectId,
        },
        tripKind: {
          type: String,
          enum: ["yard", "onward"],
        },
        weight: {
          type: Number,
          default: 0,
        },
        receivedWeight: {
          type: Number,
          default: 0,
        },
        declaredWeight: {
          type: Number,
          default: 0,
        },
        dayHire: {
          type: Number,
          default: 0,
        },

        outHire: {
          type: Number,
        },
        other: {
          type: Number,
        },
        advanced: {
          type: Number,
          default: 0,
        },
        advancedDate: {
          type: Date,
        },
        balancePaid: {
          type: Number,
          default: 0,
        },
        balanceDate: {
          type: Date,
        },
        heldUp: {
          type: Number,
        },

        agentFee: {
          type: Number,
        },
        transportCommission: {
          type: Number,
        },
        return: {
          type: Number,
        },
        note: {
          type: String,
          trim: true,
          default: "",
        },
        fclExtendedDate: {
          type: String,
          trim: true,
        },

        fcl: {
          enabled: {
            type: Boolean,
            default: false,
          },
          received: {
            done: { type: Boolean, default: false },
            date: { type: Date },
          },
          submitted: {
            done: { type: Boolean, default: false },
            date: { type: Date },
          },
          paymentReceived: {
            done: { type: Boolean, default: false },
            date: { type: Date },
          },
        },
        ot: {
          containerNo: {
            type: String,
            trim: true,
          },
        },
        documents: [
          {
            slot: {
              type: String,
              enum: ["weight-sheet", "gate-pass", "audio"],
            },
            originalName: {
              type: String,
              trim: true,
              default: "",
            },
            mimeType: {
              type: String,
              trim: true,
              required: true,
            },
            size: {
              type: Number,
              required: true,
            },
            storageKey: {
              type: String,
              required: true,
            },
            uploadedAt: {
              type: Date,
              default: Date.now,
            },
            uploadedBy: {
              type: mongoose.Schema.Types.ObjectId,
              ref: "User",
            },
          },
        ],
        createdBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
        updatedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
        createdAt: {
          type: String,
        },
        updatedAt: {
          type: String,
        },
      },
    ],

    otReceipts: [
      {
        date: {
          type: String,
          required: true,
          trim: true,
        },
        amount: {
          type: Number,
          required: true,
          min: 0,
        },
        lorryOwnerId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "LorryOwner",
          required: true,
        },
        lorryOwnerName: {
          type: String,
          trim: true,
          default: "",
        },
        containerIds: [
          {
            type: mongoose.Schema.Types.ObjectId,
          },
        ],
        containerNos: [
          {
            type: String,
            trim: true,
          },
        ],
        status: {
          type: String,
          enum: ["pending", "paid", "approved"],
          default: "pending",
        },
        originalName: {
          type: String,
          trim: true,
          default: "",
        },
        mimeType: {
          type: String,
          trim: true,
          default: "",
        },
        size: {
          type: Number,
          default: 0,
        },
        storageKey: {
          type: String,
          trim: true,
          default: "",
        },
        createdBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
        createdAt: {
          type: Date,
          default: Date.now,
        },
        updatedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
        updatedAt: {
          type: Date,
        },
      },
    ],

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    // Created from an Advanced request with only the BL number. Shows the
    // "requested" status until containers are added.
    requested: { type: Boolean, default: false },
    advance: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Advance",
      default: null,
    },
  },
  { timestamps: true }
);

const AssignLorry =
  mongoose.models.AssignLorry ||
  mongoose.model("AssignLorry", assignLorrySchema);

module.exports = AssignLorry;
