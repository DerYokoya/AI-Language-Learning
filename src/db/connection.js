const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: parseInt(process.env.PG_POOL_MAX || "10", 10),
  idleTimeoutMillis: parseInt(process.env.PG_POOL_IDLE_TIMEOUT_MS || "30000", 10),
  connectionTimeoutMillis: parseInt(
    process.env.PG_POOL_CONNECTION_TIMEOUT_MS || "5000",
    10,
  ),
});

module.exports = {
  query: (text, params) => pool.query(text, params),
  end: () => pool.end(),
};
