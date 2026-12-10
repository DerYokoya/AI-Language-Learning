process.env.JWT_SECRET = "test-secret-key";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
process.env.OPENROUTER_API_KEY = "test-key";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const realDb = require("./helpers/realDb");

const fakeOpenrouter = require("./helpers/fakeOpenrouter");
jest.mock("../../src/services/openrouter", () => require("./helpers/fakeOpenrouter"));

const request = require("supertest");
const app = require("../../server");

beforeEach(async () => {
  await realDb.reset();
  fakeOpenrouter.chat.completions.create.mockClear();
  fakeOpenrouter.audio.speech.create.mockClear();
});

afterAll(() => realDb.end());

describe("POST /api/ai/speech", () => {
  it("returns MP3 bytes from the TTS provider", async () => {
    const res = await request(app).post("/api/ai/speech").send({
      input: "Hola, ¿cómo estás?",
    });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/audio\/mpeg/);
    expect(res.body).toEqual(Buffer.from("fake mp3 data"));
    expect(fakeOpenrouter.audio.speech.create).toHaveBeenCalledWith({
      model: "fish-audio/s2.1-pro-free:free",
      input: "Hola, ¿cómo estás?",
      response_format: "mp3",
    });
  });
});

describe("POST /api/ai/ask", () => {
  it("returns a tutor reply for the default conversation mode", async () => {
    fakeOpenrouter.__setReply("¡Hola! ¿Cómo estás?");

    const res = await request(app).post("/api/ai/ask").send({
      prompt: "Hello",
      targetLanguage: "Spanish",
      difficulty: "Beginner",
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reply: "¡Hola! ¿Cómo estás?" });

    const callArg = fakeOpenrouter.chat.completions.create.mock.calls[0][0];
    const userMessage = callArg.messages.find(m => m.role === "user");
    expect(userMessage.content).toContain("Spanish");
    expect(userMessage.content).toContain("Beginner");
  });

  it("returns raw JSON for cloze mode using a strict system prompt", async () => {
    fakeOpenrouter.__setReply('[{"sentence":"Yo ___ estudiante","options":["soy","es","son"],"answer":"soy","hint":"ser"}]');

    const res = await request(app).post("/api/ai/ask").send({
      prompt: "Give me a cloze exercise",
      targetLanguage: "Spanish",
      difficulty: "Beginner",
      mode: "cloze",
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body.reply)).toHaveLength(1);

    const callArg = fakeOpenrouter.chat.completions.create.mock.calls[0][0];
    expect(callArg.messages[0].role).toBe("system");
    expect(callArg.messages[0].content).toContain("raw JSON array");
  });

  it("returns raw JSON for flashcard mode", async () => {
    fakeOpenrouter.__setReply('[{"front":"hola","back":"hello\\n\\nHola, ¿qué tal?"}]');

    const res = await request(app).post("/api/ai/ask").send({
      prompt: "Give me flashcards",
      targetLanguage: "Spanish",
      difficulty: "Beginner",
      mode: "flashcard",
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body.reply)).toEqual([{ front: "hola", back: "hello\n\nHola, ¿qué tal?" }]);
  });

  it("returns a single bare sentence for listening mode", async () => {
    fakeOpenrouter.__setReply("El gato duerme en el sofá");

    const res = await request(app).post("/api/ai/ask").send({
      prompt: "Give me a sentence",
      targetLanguage: "Spanish",
      difficulty: "Beginner",
      mode: "listening",
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reply: "El gato duerme en el sofá" });
  });

  it("maps an upstream 429 to a friendly 429 AppError", async () => {
    fakeOpenrouter.__failNext(429);

    const res = await request(app).post("/api/ai/ask").send({
      prompt: "Hi",
      targetLanguage: "Spanish",
      difficulty: "Beginner",
    });

    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: "Rate limit reached. Please wait a moment before trying again." });
  });

  it("maps a generic upstream failure to a 503", async () => {
    fakeOpenrouter.__failNext();

    const res = await request(app).post("/api/ai/ask").send({
      prompt: "Hi",
      targetLanguage: "Spanish",
      difficulty: "Beginner",
    });

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "AI request failed" });
  });

  it("works for anonymous (logged-out) requests since /api/ai isn't behind requireAuth", async () => {
    fakeOpenrouter.__setReply("Bonjour!");
    const res = await request(app).post("/api/ai/ask").send({
      prompt: "Hi",
      targetLanguage: "French",
      difficulty: "Beginner",
    });
    expect(res.status).toBe(200);
  });
});

describe("POST /api/ai/stream", () => {
  it("returns tutor deltas as server-sent events", async () => {
    fakeOpenrouter.__setStream(["¡Hola! ", "¿Cómo estás?"]);

    const res = await request(app).post("/api/ai/stream").send({
      prompt: "Hello",
      targetLanguage: "Spanish",
      difficulty: "Beginner",
    });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
    expect(res.text).toContain('data: "¡Hola! "\n\n');
    expect(res.text).toContain('data: "¿Cómo estás?"\n\n');
    expect(res.text).toContain("data: [DONE]\n\n");
  });
});
