const mockQuery = jest.fn();
jest.mock("../src/db/connection", () => ({ query: mockQuery }));

const chatController = require("../src/controllers/chatController");

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

function mockNext() {
  return jest.fn();
}

beforeEach(() => mockQuery.mockReset());

const CHAT = { id: 1, user_id: 10, title: "Spanish Chat", mode: "conversation", language: "Spanish", difficulty: "beginner" };

describe("chatController.listChats", () => {
  it("returns all chats for the authenticated user", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [CHAT] });

    const req = { userId: 10 };
    const res = mockRes();

    await chatController.listChats(req, res);

    expect(res.json).toHaveBeenCalledWith([CHAT]);
  });
});

describe("chatController.getChat", () => {
  it("returns the chat with its messages", async () => {
    const msgs = [{ id: 1, chat_id: 1, sender: "user", text: "Hola" }];
    mockQuery
      .mockResolvedValueOnce({ rows: [CHAT] })   // SELECT chat
      .mockResolvedValueOnce({ rows: msgs });     // SELECT messages

    const req = { userId: 10, params: { id: "1" } };
    const res = mockRes();
    const next = mockNext();

    await chatController.getChat(req, res, next);

    expect(res.json).toHaveBeenCalledWith({ ...CHAT, messages: msgs });
    expect(next).not.toHaveBeenCalled();
  });

  it("returns 404 and never queries messages when the chat belongs to someone else", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] }); // ownership-scoped SELECT finds nothing

    const req = { userId: 10, params: { id: "1" } };
    const res = mockRes();
    const next = mockNext();

    await chatController.getChat(req, res, next);

    expect(mockQuery).toHaveBeenCalledTimes(1); // no second query for messages
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404, message: "Chat not found" })
    );
    expect(res.json).not.toHaveBeenCalled();
  });

  it("returns 404 for a non-numeric chat id without hitting the database", async () => {
    const req = { userId: 10, params: { id: "abc" } };
    const res = mockRes();
    const next = mockNext();

    await chatController.getChat(req, res, next);

    expect(mockQuery).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404 })
    );
  });
});

describe("chatController.createChat", () => {
  it("inserts a new chat and returns it", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [CHAT] });

    const req = {
      userId: 10,
      body: { title: "Spanish Chat", mode: "conversation", language: "Spanish", difficulty: "beginner", scenario: null, autoReadEnabled: false },
    };
    const res = mockRes();

    await chatController.createChat(req, res);

    expect(res.json).toHaveBeenCalledWith(CHAT);
  });

  it("rejects an oversized title", async () => {
    const req = { userId: 10, body: { title: "x".repeat(201) } };
    const res = mockRes();

    await expect(chatController.createChat(req, res)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe("chatController.updateChat", () => {
  it("updates the chat and returns success", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const req = {
      userId: 10,
      params: { id: "1" },
      body: { title: "Updated", mode: "grammar", language: "French", difficulty: "advanced", scenario: null, autoReadEnabled: true },
    };
    const res = mockRes();
    const next = mockNext();

    await chatController.updateChat(req, res, next);

    expect(res.json).toHaveBeenCalledWith({ success: true });
    expect(next).not.toHaveBeenCalled();
  });

  it("returns 404 when no owned chat matches", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const req = {
      userId: 10,
      params: { id: "1" },
      body: { title: "Updated" },
    };
    const res = mockRes();
    const next = mockNext();

    await chatController.updateChat(req, res, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404 })
    );
  });
});

describe("chatController.deleteChat", () => {
  it("deletes the chat (messages cascade) and returns success", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const req = { userId: 10, params: { id: "1" } };
    const res = mockRes();
    const next = mockNext();

    await chatController.deleteChat(req, res, next);

    // One scoped DELETE — chat_messages are removed by ON DELETE CASCADE,
    // and there is deliberately no unscoped message delete anymore.
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledWith(
      "DELETE FROM chats WHERE id=$1 AND user_id=$2",
      ["1", 10]
    );
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  it("returns 404 when the chat belongs to someone else", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const req = { userId: 10, params: { id: "1" } };
    const res = mockRes();
    const next = mockNext();

    await chatController.deleteChat(req, res, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404 })
    );
    expect(res.json).not.toHaveBeenCalled();
  });
});

describe("chatController.addMessage", () => {
  it("inserts a message after verifying chat ownership", async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 1 }] }) // ownership check
      .mockResolvedValueOnce({ rows: [] })          // INSERT message
      .mockResolvedValueOnce({ rows: [] });         // UPDATE chat

    const req = {
      userId: 10,
      params: { id: "1" },
      body: { sender: "user", text: "Hola", html: "<p>Hola</p>" },
    };
    const res = mockRes();
    const next = mockNext();

    await chatController.addMessage(req, res, next);

    expect(mockQuery).toHaveBeenCalledTimes(3);
    expect(mockQuery).toHaveBeenNthCalledWith(
      1,
      "SELECT id FROM chats WHERE id=$1 AND user_id=$2",
      ["1", 10]
    );
    expect(res.json).toHaveBeenCalledWith({ success: true });
    expect(next).not.toHaveBeenCalled();
  });

  it("returns 404 and writes nothing when the chat belongs to someone else", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] }); // ownership check fails

    const req = {
      userId: 10,
      params: { id: "1" },
      body: { sender: "user", text: "injected" },
    };
    const res = mockRes();
    const next = mockNext();

    await chatController.addMessage(req, res, next);

    expect(mockQuery).toHaveBeenCalledTimes(1); // no INSERT/UPDATE ran
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404 })
    );
  });

  it.each([
    ["unknown sender", { sender: "system", text: "hi" }],
    ["missing text", { sender: "user" }],
    ["empty text", { sender: "user", text: "   " }],
    ["oversized text", { sender: "user", text: "x".repeat(20001) }],
  ])("rejects %s with 400 before touching the database", async (_label, body) => {
    const req = { userId: 10, params: { id: "1" }, body };
    const res = mockRes();
    const next = mockNext();

    await chatController.addMessage(req, res, next);

    expect(mockQuery).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 })
    );
  });
});
