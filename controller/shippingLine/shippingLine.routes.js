const express = require("express");
const {
  createShippingLine,
  getAllShippingLines,
  updateShippingLine,
} = require("./shippingLine.controller.js");
const { checkToken } = require("../../middleware/token.js");
const { loadAuthRole, requireCan, requireAny } = require("../../middleware/rbac.js");

const router = express.Router();
const withRole = [checkToken, loadAuthRole];
// Shipping lines belong to assignment BL charges, so they use the
// assignment permissions: anyone who can see assignments can list them,
// and anyone who can edit assignments can add or edit them.
const viewShippingLine = [...withRole, requireAny([5, 8, 16, 17, 18, 19])];
const editShippingLine = [...withRole, requireCan(16)];

router
  .route("/")
  .post(...editShippingLine, createShippingLine)
  .get(...viewShippingLine, getAllShippingLines);

router.route("/:shippingLineId").put(...editShippingLine, updateShippingLine);

module.exports = router;
