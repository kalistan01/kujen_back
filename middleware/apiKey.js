const crypto = require("crypto");

const MIN_KEY_LENGTH = 32;
const digest = (value) => crypto.createHash("sha256").update(value).digest();

/**
 * Lets another server in with "Authorization: Bearer <key>". The key is read
 * from the named setting; while that is missing or too short the API is off.
 */
const requireApiKey = (settingName) => (req, res, next) => {
  const expected = String(process.env[settingName] || "").trim();
  if (expected.length < MIN_KEY_LENGTH) {
    return res.status(503).json({ success: false, message: "This API is turned off." });
  }
  const given = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!given || !crypto.timingSafeEqual(digest(given), digest(expected))) {
    return res.status(401).json({ success: false, message: "Invalid API key." });
  }
  next();
};

module.exports = { requireApiKey };
