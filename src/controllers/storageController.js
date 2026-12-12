const db = require("../db/connection");
const AppError = require("../utils/AppError");

const MAX_KEY_LENGTH = 200;
// Kept under express.json()'s default 100kb body limit so this cap is the
// one that actually fires for oversized values.
const MAX_VALUE_LENGTH = 90_000;
const MAX_BULK_KEYS = 100;

module.exports = {
  async get(req, res) {
    const { key } = req.params;
    const result = await db.query(
      "SELECT value FROM user_storage WHERE user_id=$1 AND key=$2",
      [req.userId, key]
    );
    if (!result.rows.length) return res.json({ value: null });
    res.json({ value: result.rows[0].value });
  },

  async set(req, res, next) {
    const { key } = req.params;
    const { value } = req.body || {};

    if (typeof key !== "string" || key.length === 0 || key.length > MAX_KEY_LENGTH) {
      return next(new AppError(`Key must be a string of at most ${MAX_KEY_LENGTH} characters`, 400));
    }
    if (typeof value !== "string" || value.length > MAX_VALUE_LENGTH) {
      return next(
        new AppError(`Value must be a string of at most ${MAX_VALUE_LENGTH} characters`, 400)
      );
    }

    await db.query(
      `INSERT INTO user_storage (user_id, key, value, updated_at)
       VALUES ($1,$2,$3,NOW())
       ON CONFLICT (user_id, key)
       DO UPDATE SET value=$3, updated_at=NOW()`,
      [req.userId, key, value]
    );
    res.json({ success: true });
  },

  async del(req, res) {
    const { key } = req.params;
    await db.query("DELETE FROM user_storage WHERE user_id=$1 AND key=$2", [req.userId, key]);
    res.json({ success: true });
  },

  /** Bulk-get multiple keys at once */
  async bulkGet(req, res, next) {
    const { keys } = req.body || {};
    if (keys === undefined || keys === null || (Array.isArray(keys) && !keys.length)) {
      return res.json({});
    }
    if (
      !Array.isArray(keys) ||
      keys.length > MAX_BULK_KEYS ||
      keys.some((k) => typeof k !== "string" || k.length === 0 || k.length > MAX_KEY_LENGTH)
    ) {
      return next(
        new AppError(
          `keys must be an array of at most ${MAX_BULK_KEYS} non-empty strings of at most ${MAX_KEY_LENGTH} characters`,
          400
        )
      );
    }
    const result = await db.query(
      "SELECT key, value FROM user_storage WHERE user_id=$1 AND key=ANY($2)",
      [req.userId, keys]
    );
    const out = {};
    result.rows.forEach(r => { out[r.key] = r.value; });
    res.json(out);
  },
};
