const crypto = require("crypto");

// In-memory TTL cache for deterministic AI responses (flashcards, cloze,
// listening, one-shot tutor answers). Keyed by a hash of the request inputs;
// oldest entries are evicted once MAX_ENTRIES is reached.
const TTL_MS = parseInt(process.env.AI_CACHE_TTL_MS || String(10 * 60 * 1000), 10);
const MAX_ENTRIES = parseInt(process.env.AI_CACHE_MAX_ENTRIES || "500", 10);

const store = new Map(); // key -> { value, expiresAt }

function keyFor(parts) {
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function get(key) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    store.delete(key);
    return undefined;
  }
  // Refresh recency for LRU-ish eviction.
  store.delete(key);
  store.set(key, entry);
  return entry.value;
}

function set(key, value) {
  if (store.size >= MAX_ENTRIES) {
    store.delete(store.keys().next().value);
  }
  store.set(key, { value, expiresAt: Date.now() + TTL_MS });
}

// Returns the cached value or invokes `produce`, caching its result.
async function remember(key, produce) {
  const hit = get(key);
  if (hit !== undefined) return { value: hit, cached: true };
  const value = await produce();
  set(key, value);
  return { value, cached: false };
}

module.exports = { keyFor, get, set, remember };
