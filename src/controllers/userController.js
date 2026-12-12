const db = require("../db/connection");

module.exports = {
  async getMe(req, res) {
    const user = await db.query(
      "SELECT email FROM users WHERE id=$1",
      [req.userId]
    );
    res.json(user.rows[0]);
  },
};
