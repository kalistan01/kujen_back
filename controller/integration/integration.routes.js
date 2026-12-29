const express = require("express");
const router = express.Router();
const { requireApiKey } = require("../../middleware/apiKey");
const { getBlCharges } = require("./blCharges.controller");

// Read-only, for the RG Brothers app's server.
router.get("/bl-charges", requireApiKey("BL_CHARGES_API_KEY"), getBlCharges);

module.exports = router;
