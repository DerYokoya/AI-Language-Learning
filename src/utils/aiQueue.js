const AppError = require("./AppError");
const client = require("../services/openrouter");

// Caps simultaneous in-flight OpenRouter calls so a traffic spike queues
// (or rejects) instead of stampeding the upstream rate limit. Slots are held
// for the entire streamed response, not just until create() resolves.
const MAX_CONCURRENT = parseInt(process.env.AI_MAX_CONCURRENT || "4", 10);
const MAX_QUEUE = parseInt(process.env.AI_MAX_QUEUE || "50", 10);

let active = 0;
const waiting = [];

function acquire() {
  if (active < MAX_CONCURRENT) {
    active++;
    return Promise.resolve();
  }
  if (waiting.length >= MAX_QUEUE) {
    return Promise.reject(
      new AppError("AI service is busy. Please try again shortly.", 503),
    );
  }
  return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
}

// Hand the slot directly to the next waiter; only decrement when idle.
function release() {
  const next = waiting.shift();
  if (next) next.resolve();
  else active--;
}

// Streaming results are async iterables — wrap them so the slot is released
// when iteration finishes (or errors), keeping the concurrency cap honest.
async function* wrapStream(stream) {
  try {
    for await (const chunk of stream) yield chunk;
  } finally {
    release();
  }
}

async function run(fn) {
  await acquire();
  let result;
  try {
    result = await fn();
  } catch (err) {
    release();
    throw err;
  }
  if (result && typeof result[Symbol.asyncIterator] === "function") {
    return wrapStream(result);
  }
  release();
  return result;
}

module.exports = {
  chatCreate: (params) => run(() => client.chat.completions.create(params)),
  speechCreate: (params) => run(() => client.audio.speech.create(params)),
  // Exposed for tests/diagnostics.
  _stats: () => ({ active, queued: waiting.length }),
};
