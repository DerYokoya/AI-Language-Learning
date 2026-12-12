const db = require("../db/connection");
const AppError = require("../utils/AppError");

const MAX_BULK_CARDS = 100;
const MAX_CARD_TEXT = 5_000;
const MAX_CARD_FIELD = 100;
const NUMERIC_ID = /^\d+$/;

function isValidCard(c) {
  return (
    c !== null &&
    typeof c === "object" &&
    typeof c.front === "string" &&
    c.front.trim().length > 0 &&
    c.front.length <= MAX_CARD_TEXT &&
    typeof c.back === "string" &&
    c.back.trim().length > 0 &&
    c.back.length <= MAX_CARD_TEXT &&
    typeof c.language === "string" &&
    c.language.trim().length > 0 &&
    c.language.length <= MAX_CARD_FIELD &&
    typeof c.difficulty === "string" &&
    c.difficulty.trim().length > 0 &&
    c.difficulty.length <= MAX_CARD_FIELD
  );
}

module.exports = {
  async list(req, res) {
    const result = await db.query(
      "SELECT * FROM flashcards WHERE user_id=$1 ORDER BY added_at DESC",
      [req.userId]
    );
    res.json(result.rows);
  },

  async bulkAdd(req, res, next) {
    const cards = req.body;

    if (!Array.isArray(cards)) {
      return next(new AppError("Expected an array of flashcards", 400));
    }
    if (cards.length === 0) return res.json({ success: true });
    if (cards.length > MAX_BULK_CARDS) {
      return next(
        new AppError(`Cannot add more than ${MAX_BULK_CARDS} flashcards at once`, 400)
      );
    }
    if (!cards.every(isValidCard)) {
      return next(
        new AppError(
          "Each flashcard needs non-empty front, back, language, and difficulty strings",
          400
        )
      );
    }

    // Single statement = atomic: either every card lands or none do.
    // known/review_count fall back to their column defaults (false/0).
    await db.query(
      `INSERT INTO flashcards (user_id, language, difficulty, front, back)
       SELECT $1, t.language, t.difficulty, t.front, t.back
       FROM unnest($2::text[], $3::text[], $4::text[], $5::text[])
            AS t(language, difficulty, front, back)`,
      [
        req.userId,
        cards.map((c) => c.language),
        cards.map((c) => c.difficulty),
        cards.map((c) => c.front),
        cards.map((c) => c.back),
      ]
    );

    res.json({ success: true });
  },

  async update(req, res, next) {
    if (!NUMERIC_ID.test(req.params.id))
      return next(new AppError("Flashcard not found", 404));

    const { known } = req.body || {};
    if (typeof known !== "boolean") {
      return next(new AppError("known must be a boolean", 400));
    }

    const result = await db.query(
      `UPDATE flashcards SET known=$1, review_count=review_count+1
       WHERE id=$2 AND user_id=$3`,
      [known, req.params.id, req.userId]
    );
    if (result.rowCount === 0) return next(new AppError("Flashcard not found", 404));

    res.json({ success: true });
  },

  async clear(req, res) {
    await db.query("DELETE FROM flashcards WHERE user_id=$1", [req.userId]);
    res.json({ success: true });
  }
};
