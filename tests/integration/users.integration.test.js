process.env.JWT_SECRET = "test-secret-key";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
process.env.OPENROUTER_API_KEY = "test-key";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const realDb = require("./helpers/realDb");

const request = require("supertest");
const app = require("../../server");

beforeEach(() => realDb.reset());
afterAll(() => realDb.end());

async function loggedInAgent(email = "learner@example.com") {
  const agent = request.agent(app);
  await agent.post("/api/auth/signup").send({ email, password: "password123" });
  return agent;
}

describe("users routes", () => {
  it("returns the authenticated user's email from /me", async () => {
    const agent = await loggedInAgent("learner@example.com");
    const res = await agent.get("/api/users/me");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ email: "learner@example.com" });
  });

  it("requires authentication for user routes", async () => {
    const res = await request(app).get("/api/users/me");
    expect(res.status).toBe(401);
  });
});
