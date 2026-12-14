const express = require("express");
const {
  createImporter,
  getAllImporters,
  updateImporter,
} = require("./importer.controller.js");
const { checkToken } = require("../../middleware/token.js");
const { loadAuthRole, requireCan, requireAny } = require("../../middleware/rbac.js");

const router = express.Router();
const withRole = [checkToken, loadAuthRole];
// Importers are picked on assignments: anyone who can see assignments
// can list them, and anyone who can add or edit assignments can add or
// edit them.
const viewImporter = [...withRole, requireAny([5, 8, 16, 17, 18, 19])];
const editImporter = [...withRole, requireAny([5, 16])];

router
  .route("/")
  .post(...editImporter, createImporter)
  .get(...viewImporter, getAllImporters);

router.route("/:importerId").put(...editImporter, updateImporter);

module.exports = router;
