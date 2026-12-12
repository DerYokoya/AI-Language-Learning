const db = require("../db/connection");
const AppError = require("../utils/AppError");

const NUMERIC_ID = /^\d+$/;
// chat.js persists only user/ai turns; "assistant" is accepted for API
// compatibility (integration tests and older clients use it).
const MESSAGE_SENDERS = new Set(["user", "ai", "assistant"]);
const MAX_CHAT_TITLE = 200;
const MAX_CHAT_FIELD = 100;
const MAX_CHAT_SUMMARY = 10_000;
const MAX_MESSAGE_TEXT = 20_000;
const MAX_MESSAGE_HTML = 100_000;

// Throws AppError(400) when a present field isn't a string within maxLength.
// Express 5 forwards the throw to errorHandler, which maps isOperational
// errors to their statusCode.
function validateOptionalString(value, name, maxLength) {
  if (value === undefined || value === null) return;
  if (typeof value !== "string" || value.length > maxLength) {
    throw new AppError(
      `${name} must be a string of at most ${maxLength} characters`,
      400,
    );
  }
}

function validateChatFields(body) {
  validateOptionalString(body.title, "title", MAX_CHAT_TITLE);
  for (const field of ["mode", "language", "difficulty", "scenario"]) {
    validateOptionalString(body[field], field, MAX_CHAT_FIELD);
  }
  validateOptionalString(body.contextSummary, "contextSummary", MAX_CHAT_SUMMARY);
  if (
    body.autoReadEnabled !== undefined &&
    body.autoReadEnabled !== null &&
    typeof body.autoReadEnabled !== "boolean"
  ) {
    throw new AppError("autoReadEnabled must be a boolean", 400);
  }
}

module.exports = {
  async listChats(req, res) {
    const result = await db.query(
      "SELECT * FROM chats WHERE user_id=$1 ORDER BY updated_at DESC",
      [req.userId]
    );
    res.json(result.rows);
  },

  async getChat(req, res, next) {
    if (!NUMERIC_ID.test(req.params.id))
      return next(new AppError("Chat not found", 404));

    const chat = await db.query(
      "SELECT * FROM chats WHERE id=$1 AND user_id=$2",
      [req.params.id, req.userId]
    );
    if (!chat.rows.length) return next(new AppError("Chat not found", 404));

    // Only reachable after ownership is proven — chat_messages has no
    // user_id column, so the chat row check above is the authorization gate.
    const messages = await db.query(
      "SELECT * FROM chat_messages WHERE chat_id=$1 ORDER BY created_at ASC, id ASC",
      [chat.rows[0].id]
    );

    res.json({ ...chat.rows[0], messages: messages.rows });
  },

  async createChat(req, res) {
    const { title, mode, language, difficulty, scenario, autoReadEnabled, contextSummary } = req.body;
    validateChatFields(req.body);

    const result = await db.query(
      `INSERT INTO chats (user_id, title, mode, language, difficulty, scenario, auto_read_enabled, context_summary)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING *`,
      [
        req.userId,
        title ?? "New Chat",
        mode ?? "conversation",
        language ?? "Spanish",
        difficulty ?? "Beginner",
        scenario ?? null,
        autoReadEnabled ?? true,
        contextSummary || "",
      ]
    );

    res.json(result.rows[0]);
  },

  async updateChat(req, res, next) {
    if (!NUMERIC_ID.test(req.params.id))
      return next(new AppError("Chat not found", 404));
    validateChatFields(req.body);

    const { title, mode, language, difficulty, scenario, autoReadEnabled, contextSummary } = req.body;

    const result = await db.query(
      `UPDATE chats SET title=$1, mode=$2, language=$3, difficulty=$4, scenario=$5, auto_read_enabled=$6, context_summary=$7, updated_at=NOW()
       WHERE id=$8 AND user_id=$9`,
      [title, mode, language, difficulty, scenario, autoReadEnabled, contextSummary || "", req.params.id, req.userId]
    );

    if (result.rowCount === 0) return next(new AppError("Chat not found", 404));
    res.json({ success: true });
  },

  async deleteChat(req, res, next) {
    if (!NUMERIC_ID.test(req.params.id))
      return next(new AppError("Chat not found", 404));

    // chat_messages.chat_id has ON DELETE CASCADE, so removing the chat row
    // removes its messages atomically — no separate (previously unscoped)
    // message delete needed.
    const result = await db.query(
      "DELETE FROM chats WHERE id=$1 AND user_id=$2",
      [req.params.id, req.userId]
    );
    if (result.rowCount === 0) return next(new AppError("Chat not found", 404));
    res.json({ success: true });
  },

  async addMessage(req, res, next) {
    if (!NUMERIC_ID.test(req.params.id))
      return next(new AppError("Chat not found", 404));

    const { sender, text, html } = req.body;
    if (!MESSAGE_SENDERS.has(sender)) {
      return next(new AppError("sender must be one of: user, ai, assistant", 400));
    }
    if (typeof text !== "string" || !text.trim() || text.length > MAX_MESSAGE_TEXT) {
      return next(
        new AppError(`text must be a non-empty string of at most ${MAX_MESSAGE_TEXT} characters`, 400)
      );
    }
    if (
      html !== undefined &&
      html !== null &&
      (typeof html !== "string" || html.length > MAX_MESSAGE_HTML)
    ) {
      return next(
        new AppError(`html must be a string of at most ${MAX_MESSAGE_HTML} characters`, 400)
      );
    }

    // Ownership gate: chat_messages carries no user_id, so verify the parent
    // chat belongs to this user before writing into it.
    const chat = await db.query(
      "SELECT id FROM chats WHERE id=$1 AND user_id=$2",
      [req.params.id, req.userId]
    );
    if (!chat.rows.length) return next(new AppError("Chat not found", 404));

    await db.query(
      `INSERT INTO chat_messages (chat_id, sender, text, html)
       VALUES ($1,$2,$3,$4)`,
      [chat.rows[0].id, sender, text, html ?? null]
    );

    await db.query(
      "UPDATE chats SET updated_at=NOW() WHERE id=$1",
      [chat.rows[0].id]
    );

    res.json({ success: true });
  }
};
