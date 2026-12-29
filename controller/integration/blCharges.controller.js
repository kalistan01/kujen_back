const { AssignLorry } = require("../../models");

// Same fields as the Financial Summary total on the assignment page.
const CONTAINER_CHARGE_KEYS = ["weight", "dayHire", "outHire", "other", "heldUp", "return"];
const SAVED_KEYS = [
  "doCharges",
  "containerDeposit",
  "slpaCharges",
  "slsiCharge",
  "rctCharges",
  "duty",
];

const toAmount = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const sumOf = (rows, key) =>
  roundMoney((rows || []).reduce((total, row) => total + toAmount(row?.[key]), 0));

/** BL charges as the assignment page shows them (blCharges.ts effectiveBlCharges). */
function blChargesOf(assignment) {
  const saved = assignment.blCharges || {};
  const containers = assignment.containers || [];
  const charges = {};
  SAVED_KEYS.forEach((key) => {
    charges[key] = roundMoney(toAmount(saved[key]));
  });
  charges.portRent = sumOf(saved.portRent, "amount");
  charges.shippingRent = sumOf(saved.shippingRent, "amount");
  charges.transport = roundMoney(
    CONTAINER_CHARGE_KEYS.reduce((total, key) => total + sumOf(containers, key), 0)
  );
  charges.clearingFee = sumOf(containers, "agentFee");
  charges.transportCommission = sumOf(containers, "transportCommission");
  charges.otCharges = sumOf(assignment.otReceipts, "amount");
  const others = (saved.others || [])
    .map((row) => ({
      name: String(row?.name || "").trim() || "Other",
      amount: roundMoney(toAmount(row?.amount)),
    }))
    .filter((row) => row.amount > 0);
  const total = roundMoney(
    Object.values(charges).reduce((sum, amount) => sum + amount, 0) + sumOf(others, "amount")
  );
  return { charges, others, total };
}

/** GET ?blNo= : the charges of one BL. Amounts only, no customer or lorry details. */
exports.getBlCharges = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  // Spaces, dashes and letter case do not matter; everything else must match.
  const key = String(req.query.blNo || "").replace(/[^a-z0-9]/gi, "");
  if (key.length < 5 || key.length > 50) {
    return res.status(400).json({ success: false, message: "Enter a valid BL number." });
  }
  try {
    const pattern = new RegExp(`^[^a-z0-9]*${key.split("").join("[^a-z0-9]*")}[^a-z0-9]*$`, "i");
    const matches = await AssignLorry.find({ blNo: pattern })
      .select(
        [
          "blNo",
          "blCharges",
          "otReceipts.amount",
          "containers.agentFee",
          "containers.transportCommission",
          ...CONTAINER_CHARGE_KEYS.map((name) => `containers.${name}`),
        ].join(" ")
      )
      .limit(2)
      .lean();
    if (!matches.length) {
      return res.status(404).json({ success: false, message: "BL number not found." });
    }
    if (matches.length > 1) {
      return res.status(409).json({
        success: false,
        message: "More than one assignment has this BL number.",
      });
    }
    res.status(200).json({
      success: true,
      data: { blNo: matches[0].blNo, currency: "LKR", ...blChargesOf(matches[0]) },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Could not load BL charges." });
  }
};
