const mockQuery = jest.fn();
jest.mock("../src/db/connection", () => ({ query: mockQuery }));

const flashcardController = require("../src/controllers/flashcardController");

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

beforeEach(() => mockQuery.mockReset());

const CARD = { id: 1, user_id: 10, language: "Spanish", difficulty: "beginner", front: "hola", back: "hello", known: false, review_count: 0 };

describe("flashcardController.list", () => {
  it("returns all flashcards for the user", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [CARD] });

    const req = { userId: 10 };
    const res = mockRes();

    await flashcardController.list(req, res);

    expect(res.json).toHaveBeenCalledWith([CARD]);
  });
});

const mockNext = jest.fn();

describe("flashcardController.bulkAdd", () => {
  it("inserts all cards in a single atomic statement", async () => {
    mockQuery.mockResolvedValue({ rows: [], rowCount: 2 });

    const cards = [
      { language: "Spanish", difficulty: "beginner", front: "hola", back: "hello" },
      { language: "Spanish", difficulty: "beginner", front: "adiós", back: "goodbye" },
    ];

    const req = { userId: 10, body: cards };
    const res = mockRes();

    await flashcardController.bulkAdd(req, res, mockNext);

    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).toContain("unnest");
    expect(res.json).toHaveBeenCalledWith({ success: true });
    expect(mockNext).not.toHaveBeenCalled();
  });

  it("succeeds with an empty array (no DB calls)", async () => {
    const req = { userId: 10, body: [] };
    const res = mockRes();

    await flashcardController.bulkAdd(req, res, mockNext);

    expect(mockQuery).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  it.each([
    ["a non-array body", { front: "hola", back: "hello" }],
    [
      "more than 100 cards",
      Array(101).fill({ language: "Spanish", difficulty: "beginner", front: "x", back: "y" }),
    ],
    [
      "a card missing required fields",
      [{ language: "Spanish", difficulty: "beginner", front: "hola" }],
    ],
    [
      "a card with an empty front",
      [{ language: "Spanish", difficulty: "beginner", front: "  ", back: "hello" }],
    ],
  ])("rejects %s with 400 before touching the database", async (_label, body) => {
    const req = { userId: 10, body };
    const res = mockRes();
    mockNext.mockClear();

    await flashcardController.bulkAdd(req, res, mockNext);

    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockNext).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 })
    );
    expect(res.json).not.toHaveBeenCalled();
  });
});

describe("flashcardController.update", () => {
  it("marks a card as known and increments review_count", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const req = { userId: 10, params: { id: "1" }, body: { known: true } };
    const res = mockRes();
    const next = jest.fn();

    await flashcardController.update(req, res, next);

    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining("review_count=review_count+1"),
      [true, "1", 10]
    );
    expect(res.json).toHaveBeenCalledWith({ success: true });
    expect(next).not.toHaveBeenCalled();
  });

  it("returns 404 when the card belongs to someone else", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const req = { userId: 10, params: { id: "1" }, body: { known: true } };
    const res = mockRes();
    const next = jest.fn();

    await flashcardController.update(req, res, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404 })
    );
    expect(res.json).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean known value with 400", async () => {
    const req = { userId: 10, params: { id: "1" }, body: { known: "yes" } };
    const res = mockRes();
    const next = jest.fn();

    await flashcardController.update(req, res, next);

    expect(mockQuery).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 })
    );
  });
});

describe("flashcardController.clear", () => {
  it("deletes all flashcards for the user and returns success", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const req = { userId: 10 };
    const res = mockRes();

    await flashcardController.clear(req, res);

    expect(mockQuery).toHaveBeenCalledWith(
      "DELETE FROM flashcards WHERE user_id=$1",
      [10]
    );
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });
});
