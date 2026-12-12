const db = require("../db/connection");
const hash = require("../utils/hash");
const jwt = require("../utils/jwt");
const AppError = require("../utils/AppError");

const REFRESH_DAYS = 30;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 8;
// bcrypt silently truncates input beyond 72 bytes, so longer passwords would
// have their effective secret cut off — reject them instead.
const MAX_PASSWORD_LENGTH = 72;
const MAX_DISPLAY_NAME_LENGTH = 100;

function setTokenCookies(res, accessToken, refreshToken) {
  const secure = process.env.NODE_ENV === "production";
  res.cookie("token", accessToken, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    maxAge: 15 * 60 * 1000,
  });
  res.cookie("refresh_token", refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    // Scoped to /api/auth (not just /api/auth/refresh) so that logout can
    // also read this cookie and revoke the token server-side. Still kept
    // out of every non-auth request.
    path: "/api/auth",
    maxAge: REFRESH_DAYS * 24 * 60 * 60 * 1000,
  });
}

async function issueTokens(res, userId) {
  const accessToken = jwt.signAccess({ id: userId });
  const refreshToken = jwt.signRefresh({ id: userId });

  const expiresAt = new Date(Date.now() + REFRESH_DAYS * 24 * 60 * 60 * 1000);
  await db.query(
    "INSERT INTO refresh_tokens (user_id, token, expires_at) VALUES ($1,$2,$3)",
    [userId, refreshToken, expiresAt],
  );

  setTokenCookies(res, accessToken, refreshToken);
  return { accessToken, refreshToken };
}

module.exports = {
  async signup(req, res, next) {
    try {
      let { email, password, displayName } = req.body;
      if (
        typeof email !== "string" ||
        typeof password !== "string" ||
        !email.trim() ||
        !password
      )
        return next(new AppError("Email and password are required", 400));

      email = email.trim().toLowerCase();

      if (email.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(email))
        return next(new AppError("Please enter a valid email address", 400));

      if (password.length < MIN_PASSWORD_LENGTH)
        return next(new AppError("Password must be at least 8 characters", 400));
      if (password.length > MAX_PASSWORD_LENGTH)
        return next(new AppError("Password must be 72 characters or fewer", 400));

      if (
        displayName !== undefined &&
        displayName !== null &&
        (typeof displayName !== "string" ||
          displayName.length > MAX_DISPLAY_NAME_LENGTH)
      )
        return next(new AppError("Display name must be 100 characters or fewer", 400));

      const existing = await db.query("SELECT id FROM users WHERE email=$1", [email]);
      if (existing.rows.length > 0)
        return next(new AppError("Email already in use", 400));

      const passwordHash = await hash.hashPassword(password);
      const result = await db.query(
        "INSERT INTO users (email, password_hash, display_name) VALUES ($1,$2,$3) RETURNING id, email, display_name",
        [email, passwordHash, displayName || null],
      );

      const user = result.rows[0];
      await issueTokens(res, user.id);
      res.json({ id: user.id, email: user.email, displayName: user.display_name });
    } catch (err) {
      // Two concurrent signups with the same email can both pass the SELECT
      // check above; the unique index is the final arbiter — map its
      // violation to the same friendly 400 instead of a 500.
      if (err.code === "23505")
        return next(new AppError("Email already in use", 400));
      next(err);
    }
  },

  async login(req, res, next) {
    try {
      let { email, password } = req.body;
      if (
        typeof email !== "string" ||
        typeof password !== "string" ||
        !email.trim() ||
        !password
      )
        return next(new AppError("Email and password are required", 400));

      email = email.trim().toLowerCase();

      const result = await db.query("SELECT * FROM users WHERE email=$1", [email]);
      if (result.rows.length === 0)
        return next(new AppError("Invalid credentials", 400));

      const user = result.rows[0];
      const valid = await hash.comparePassword(password, user.password_hash);
      if (!valid) return next(new AppError("Invalid credentials", 400));

      await issueTokens(res, user.id);
      res.json({ id: user.id, email: user.email, displayName: user.display_name });
    } catch (err) {
      next(err);
    }
  },

  async refresh(req, res, next) {
    try {
      const token = req.cookies.refresh_token;
      if (!token) return next(new AppError("No refresh token", 401));

      let decoded;
      try {
        decoded = jwt.verifyRefresh(token);
      } catch {
        return next(new AppError("Invalid refresh token", 401));
      }

      const row = await db.query(
        "SELECT * FROM refresh_tokens WHERE token=$1 AND expires_at > NOW()",
        [token],
      );
      if (row.rows.length === 0)
        return next(new AppError("Refresh token revoked or expired", 401));

      await db.query("DELETE FROM refresh_tokens WHERE token=$1", [token]);
      await issueTokens(res, decoded.id);

      const user = await db.query(
        "SELECT id, email, display_name FROM users WHERE id=$1",
        [decoded.id],
      );
      res.json({
        id: user.rows[0].id,
        email: user.rows[0].email,
        displayName: user.rows[0].display_name,
      });
    } catch (err) {
      next(err);
    }
  },

  async logout(req, res) {
    try {
      const token = req.cookies.refresh_token;
      if (token) {
        await db.query("DELETE FROM refresh_tokens WHERE token=$1", [token]);
      }
      res.clearCookie("token");
      res.clearCookie("refresh_token", { path: "/api/auth" });
      res.json({ success: true });
    } catch {
      res.json({ success: true }); // always succeed on logout
    }
  },

  async me(req, res) {
    try {
      const token = req.cookies.token;
      if (!token) return res.json({ user: null });

      let decoded;
      try {
        decoded = jwt.verify(token);
      } catch {
        return res.json({ user: null });
      }

      const result = await db.query(
        "SELECT id, email, display_name FROM users WHERE id=$1",
        [decoded.id],
      );
      if (!result.rows.length) return res.json({ user: null });

      const u = result.rows[0];
      res.json({ user: { id: u.id, email: u.email, displayName: u.display_name } });
    } catch {
      res.json({ user: null });
    }
  },
};