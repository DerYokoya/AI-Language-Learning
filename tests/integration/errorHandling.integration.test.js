process.env.JWT_SECRET = "test-secret-key";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
process.env.OPENROUTER_API_KEY = "test-key";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const realDb = require("./helpers/realDb");

const request = require("supertest");
const app = require("../../server");

beforeEach(() => realDb.reset());
afterAll(() => realDb.end());

describe("cross-cutting error handling", () => {
  it("returns Express's default 404 for an unknown route", async () => {
    const res = await request(app).get("/api/not-a-real-route");
    expect(res.status).toBe(404);
  });

  it("maps malformed JSON bodies to a 400 instead of a generic 500", async () => {
    // Malformed JSON is rejected by express.json() with a SyntaxError before
    // it ever reaches a controller — the error handler recognizes body-parser
    // failures and returns a proper client-error status.
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send("{not valid json");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Malformed JSON body" });
  });

  it("returns a consistent { error } shape for operational AppErrors raised deep in a controller", async () => {
    const res = await request(app).post("/api/auth/signup").send({ password: "onlypassword" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Email and password are required" });
  });

  it("serves the SPA shell for the /index route", async () => {
    const res = await request(app).get("/index");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/html/);
  });

  it("redirects /index.html to /index", async () => {
    const res = await request(app).get("/index.html");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/index");
  });
});
