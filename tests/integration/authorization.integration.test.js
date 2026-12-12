process.env.JWT_SECRET = "test-secret-key";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
process.env.OPENROUTER_API_KEY = "test-key";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const realDb = require("./helpers/realDb");

const request = require("supertest");
const jwt = require("jsonwebtoken");
const app = require("../../server");

beforeEach(() => realDb.reset());
afterAll(() => realDb.end());

describe("requireAuth wiring across protected routers", () => {
  const protectedRequests = [
    { method: "get", path: "/api/users/me" },
    { method: "get", path: "/api/chats" },
    { method: "get", path: "/api/flashcards" },
    { method: "get", path: "/api/storage/some-key" },
  ];

  it.each(protectedRequests)("rejects %s $path with 401 when no cookie is present", async ({ method, path }) => {
    const res = await request(app)[method](path);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "Not authenticated" });
  });

  it("rejects a tampered/invalid token with 401", async () => {
    const res = await request(app).get("/api/chats").set("Cookie", "token=not-a-real-jwt");
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "Invalid token" });
  });

  it("rejects an expired token with a 401 the client can recognize as expired", async () => {
    const expired = jwt.sign({ id: 1 }, "test-secret-key", { expiresIn: -1 });
    const res = await request(app).get("/api/chats").set("Cookie", `token=${expired}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "Token expired", code: "TOKEN_EXPIRED" });
  });
});

describe("per-user data isolation", () => {
  async function signup(email) {
    const agent = request.agent(app);
    const res = await agent.post("/api/auth/signup").send({ email, password: "password123" });
    return { agent, userId: res.body.id };
  }

  it("keeps one user's chats invisible and unreachable to another user", async () => {
    const { agent: alice } = await signup("alice@example.com");
    const { agent: bob } = await signup("bob@example.com");

    const created = await alice.post("/api/chats").send({
      title: "Alice's chat",
      mode: "conversation",
      language: "Spanish",
      difficulty: "Beginner",
    });
    const chatId = created.body.id;

    // Bob doesn't see Alice's chat in his list.
    const bobList = await bob.get("/api/chats");
    expect(bobList.body).toEqual([]);

    // Bob can't fetch it directly either — ownership is enforced and the
    // response is a plain 404 (previously it returned 200 with the chat's
    // messages attached even when the chat row itself wasn't found).
    const bobGet = await bob.get(`/api/chats/${chatId}`);
    expect(bobGet.status).toBe(404);
    expect(bobGet.body.messages).toBeUndefined();

    // Bob's delete for Alice's chat id is a no-op; Alice still has her chat.
    const bobDelete = await bob.delete(`/api/chats/${chatId}`);
    expect(bobDelete.status).toBe(404);
    const aliceList = await alice.get("/api/chats");
    expect(aliceList.body).toHaveLength(1);
    expect(aliceList.body[0].id).toBe(chatId);
  });

  it("does not leak, accept, or destroy messages on another user's chat", async () => {
    const { agent: alice } = await signup("alice3@example.com");
    const { agent: bob } = await signup("bob3@example.com");

    const created = await alice.post("/api/chats").send({
      title: "Alice's private chat",
      mode: "conversation",
      language: "Spanish",
      difficulty: "Beginner",
    });
    const chatId = created.body.id;
    await alice.post(`/api/chats/${chatId}/messages`).send({
      sender: "user",
      text: "secret study notes",
    });

    // Bob cannot read Alice's messages through the chat endpoint.
    const bobGet = await bob.get(`/api/chats/${chatId}`);
    expect(bobGet.status).toBe(404);
    expect(JSON.stringify(bobGet.body)).not.toContain("secret study notes");

    // Bob cannot inject a message into Alice's chat.
    const bobAdd = await bob.post(`/api/chats/${chatId}/messages`).send({
      sender: "user",
      text: "injected",
    });
    expect(bobAdd.status).toBe(404);

    // Bob's delete attempt must not wipe Alice's messages. This is the
    // regression test for the old deleteChat, which deleted chat_messages
    // BEFORE the ownership-scoped chat delete ran.
    const bobDelete = await bob.delete(`/api/chats/${chatId}`);
    expect(bobDelete.status).toBe(404);

    const aliceGet = await alice.get(`/api/chats/${chatId}`);
    expect(aliceGet.status).toBe(200);
    expect(aliceGet.body.messages).toHaveLength(1);
    expect(aliceGet.body.messages[0].text).toBe("secret study notes");
    expect(
      await realDb.count("chat_messages")
    ).toBe(1);
  });

  it("keeps one user's key/value storage separate from another's", async () => {
    const { agent: alice } = await signup("alice2@example.com");
    const { agent: bob } = await signup("bob2@example.com");

    await alice.put("/api/storage/theme").send({ value: "dark" });

    const bobRead = await bob.get("/api/storage/theme");
    expect(bobRead.body).toEqual({ value: null });

    const aliceRead = await alice.get("/api/storage/theme");
    expect(aliceRead.body).toEqual({ value: "dark" });
  });
});
