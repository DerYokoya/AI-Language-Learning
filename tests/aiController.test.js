const mockCreate = jest.fn();
const mockSpeechCreate = jest.fn();
jest.mock("../src/services/openrouter", () => ({
  chat: {
    completions: {
      create: mockCreate,
    },
  },
  audio: {
    speech: {
      create: mockSpeechCreate,
    },
  },
}));

const aiController = require("../src/controllers/aiController");

function mockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  res.setHeader = jest.fn();
  res.flushHeaders = jest.fn();
  res.write = jest.fn();
  res.end = jest.fn();
  return res;
}

function mockNext() {
  return jest.fn();
}

beforeEach(() => {
  mockCreate.mockReset();
  mockSpeechCreate.mockReset();
});

describe("aiController.ask", () => {
  it("returns the AI reply on a successful request", async () => {
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: "¡Hola! ¿Cómo estás?" } }],
    });

    const req = { body: { prompt: "Hello", targetLanguage: "Spanish", difficulty: "beginner" } };
    const res = mockRes();
    const next = mockNext();

    await aiController.ask(req, res, next);

    expect(res.json).toHaveBeenCalledWith({ reply: "¡Hola! ¿Cómo estás?" });
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: "meta/muse-ember-1.1:free" }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("passes the target language and difficulty into the prompt", async () => {
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: "Bonjour" } }],
    });

    const req = { body: { prompt: "Hi", targetLanguage: "French", difficulty: "advanced" } };
    const res = mockRes();
    const next = mockNext();

    await aiController.ask(req, res, next);

    const callArg = mockCreate.mock.calls[0][0];
    const userMessage = callArg.messages.find((m) => m.role === "user");
    expect(userMessage.content).toContain("French");
    expect(userMessage.content).toContain("advanced");
  });

  it("forwards the error to next() when the AI client throws", async () => {
    mockCreate.mockRejectedValueOnce(new Error("API down"));

    const req = { body: { prompt: "Hi", targetLanguage: "Spanish", difficulty: "beginner" } };
    const res = mockRes();
    const next = mockNext();

    await aiController.ask(req, res, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(res.status).not.toHaveBeenCalled();
  });

  it.each([
    ["missing prompt", { targetLanguage: "Spanish", difficulty: "beginner" }],
    ["empty prompt", { prompt: "   ", targetLanguage: "Spanish", difficulty: "beginner" }],
    ["oversized prompt", { prompt: "x".repeat(8001), targetLanguage: "Spanish", difficulty: "beginner" }],
    ["missing targetLanguage", { prompt: "Hi", difficulty: "beginner" }],
    ["missing difficulty", { prompt: "Hi", targetLanguage: "Spanish" }],
  ])("rejects %s with a 400 AppError before calling the AI", async (_label, body) => {
    const req = { body };
    const res = mockRes();
    const next = mockNext();

    await aiController.ask(req, res, next);

    expect(mockCreate).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400, isOperational: true })
    );
    expect(res.json).not.toHaveBeenCalled();
  });

  it("passes max_tokens to the completion request", async () => {
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: "ok" } }],
    });

    const req = { body: { prompt: "Hi", targetLanguage: "Spanish", difficulty: "beginner" } };
    const res = mockRes();
    const next = mockNext();

    await aiController.ask(req, res, next);

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ max_tokens: expect.any(Number) })
    );
  });
});

describe("aiController.stream", () => {
  it("streams content deltas as SSE events", async () => {
    mockCreate.mockResolvedValueOnce((async function* () {
      yield { choices: [{ delta: { content: "¡Hola! " } }] };
      yield { choices: [{ delta: { content: "¿Cómo estás?" } }] };
    })());

    const req = { body: { prompt: "Hello", targetLanguage: "Spanish", difficulty: "beginner" } };
    const res = mockRes();
    const next = mockNext();

    await aiController.stream(req, res, next);

    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ stream: true }));
    expect(res.setHeader).toHaveBeenCalledWith("Content-Type", "text/event-stream; charset=utf-8");
    expect(res.write).toHaveBeenNthCalledWith(1, 'data: "¡Hola! "\n\n');
    expect(res.write).toHaveBeenNthCalledWith(2, 'data: "¿Cómo estás?"\n\n');
    expect(res.write).toHaveBeenNthCalledWith(3, "data: [DONE]\n\n");
    expect(res.end).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects an oversized recentMessages array with a 400 before streaming", async () => {
    const req = {
      body: {
        prompt: "Hello",
        targetLanguage: "Spanish",
        difficulty: "beginner",
        recentMessages: Array(21).fill({ sender: "user", text: "hi" }),
      },
    };
    const res = mockRes();
    const next = mockNext();

    await aiController.stream(req, res, next);

    expect(mockCreate).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 })
    );
  });
});

describe("aiController.summarize", () => {
  it("rejects a non-array messages field with a 400", async () => {
    const req = { body: { summary: "", messages: "not-an-array" } };
    const res = mockRes();
    const next = mockNext();

    await aiController.summarize(req, res, next);

    expect(mockCreate).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 })
    );
  });
});

describe("aiController.speech", () => {
  it("returns generated MP3 audio from the configured TTS model", async () => {
    const audioBytes = Buffer.from("fake mp3 data");
    mockSpeechCreate.mockResolvedValueOnce({
      arrayBuffer: async () => audioBytes,
    });

    const req = { body: { input: "  Hola, ¿cómo estás?  " } };
    const res = mockRes();
    const next = mockNext();

    await aiController.speech(req, res, next);

    expect(mockSpeechCreate).toHaveBeenCalledWith({
      model: "fish-audio/s2.1-pro-free:free",
      input: "Hola, ¿cómo estás?",
      response_format: "mp3",
    });
    expect(res.setHeader).toHaveBeenCalledWith("Content-Type", "audio/mpeg");
    expect(res.send).toHaveBeenCalledWith(audioBytes);
    expect(next).not.toHaveBeenCalled();
  });

  it.each([
    ["missing request body", undefined],
    ["missing text", {}],
    ["empty text", { input: "   " }],
    ["text over the limit", { input: "a".repeat(5001) }],
  ])("rejects %s without calling the TTS provider", async (_label, body) => {
    const req = { body };
    const res = mockRes();
    const next = mockNext();

    await aiController.speech(req, res, next);

    expect(mockSpeechCreate).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
  });

  it("maps provider rate limits to a friendly 429 error", async () => {
    const error = new Error("rate limited");
    error.status = 429;
    mockSpeechCreate.mockRejectedValueOnce(error);

    const req = { body: { input: "Hello" } };
    const res = mockRes();
    const next = mockNext();

    await aiController.speech(req, res, next);

    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 429 }),
    );
  });
});