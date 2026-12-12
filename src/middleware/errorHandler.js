module.exports = function errorHandler(err, req, res, next) {
  // Body-parser failures are client errors, not bugs — map them to proper
  // status codes instead of a generic 500.
  if (err.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body too large" });
  }
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Malformed JSON body" });
  }

  // Operational errors (AppError) — expected, safe to expose message
  if (err.isOperational) {
    const response = { error: err.message };
    if (err.code) response.code = err.code;
    return res.status(err.statusCode).json(response);
  }

  // Unexpected bugs — log fully, hide internals from client
  console.error("Unexpected error:", err);
  res.status(500).json({ error: "Internal server error" });
};