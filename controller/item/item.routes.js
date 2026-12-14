const express = require("express");
const {
  createItem,
  getAllItems,
  updateItem,
} = require("./item.controller.js");
const { checkToken } = require("../../middleware/token.js");
const { loadAuthRole, requireCan, requireAny } = require("../../middleware/rbac.js");

const router = express.Router();
const withRole = [checkToken, loadAuthRole];
// Items are picked on assignments and advances: anyone who can see
// assignments or advances can list them, and anyone who can add or edit
// assignments can add or edit them (the same rule as importers).
const viewItem = [...withRole, requireAny([5, 8, 16, 17, 18, 19, 77, 78, 79])];
const editItem = [...withRole, requireAny([5, 16])];

router
  .route("/")
  .post(...editItem, createItem)
  .get(...viewItem, getAllItems);

router.route("/:itemId").put(...editItem, updateItem);

module.exports = router;
