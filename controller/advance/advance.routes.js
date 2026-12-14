const express = require("express");
const {
  createAdvance,
  getAllAdvances,
  getAdvanceById,
  updateAdvancePayment,
  updateAdvanceItems,
  deleteAdvance,
} = require("./advance.controller.js");
const { checkToken } = require("../../middleware/token.js");
const { loadAuthRole, requireCan, requireAny } = require("../../middleware/rbac.js");

const router = express.Router();
const withRole = [checkToken, loadAuthRole];
// Advanced: 77 = view, 78 = add, 79 = edit (estimates and payment).
// Admin always has them; other roles must be granted them.
const viewAdvance = [...withRole, requireAny([77, 78, 79])];
const addAdvance = [...withRole, requireCan(78)];
const editAdvance = [...withRole, requireCan(79)];

router.route("/").post(...addAdvance, createAdvance).get(...viewAdvance, getAllAdvances);
router.get("/:id", ...viewAdvance, getAdvanceById);
// Delete an unpaid advance whose BLs have not started; its BL assignments go too.
router.delete("/:id", ...editAdvance, deleteAdvance);
router.patch("/:id/payment", ...editAdvance, updateAdvancePayment);
// Edit estimated BL charges; BLs that have started are locked.
router.patch("/:id/items", ...editAdvance, updateAdvanceItems);

module.exports = router;
