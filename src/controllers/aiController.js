const { chatCreate, speechCreate } = require("../utils/aiQueue");
const aiCache = require("../utils/aiCache");
const AppError = require("../utils/AppError");
const TEXT_MODEL = "meta/muse-ember-1.1:free";
const SPEECH_MODEL = "fish-audio/s2.1-pro-free:free";
// Optional OpenRouter fallback: when AI_FALLBACK_MODEL is set, requests use the
// `models` array so OpenRouter retries on the fallback if the primary fails.
const FALLBACK_MODEL = process.env.AI_FALLBACK_MODEL || "";

function modelFields() {
  return FALLBACK_MODEL
    ? { models: [TEXT_MODEL, FALLBACK_MODEL] }
    : { model: TEXT_MODEL };
}

// Input caps — these endpoints are reachable by guests, so unbounded prompts
// or message arrays would translate directly into OpenRouter spend.
const MAX_PROMPT_LENGTH = 8_000;
const MAX_FIELD_LENGTH = 100;
const MAX_SUMMARY_LENGTH = 10_000;
const MAX_MESSAGE_TEXT_LENGTH = 5_000;
const MAX_RECENT_MESSAGES = 20;
const MAX_SUMMARY_MESSAGES = 50;
const DEFAULT_MAX_TOKENS = 2_000;

function requireText(value, name, maxLength = MAX_PROMPT_LENGTH) {
  if (typeof value !== "string" || !value.trim()) {
    throw new AppError(`${name} is required.`, 400);
  }
  if (value.length > maxLength) {
    throw new AppError(`${name} must be ${maxLength} characters or fewer.`, 400);
  }
  return value;
}

function optionalText(value, name, maxLength) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new AppError(`${name} must be a string.`, 400);
  }
  if (value.length > maxLength) {
    throw new AppError(`${name} must be ${maxLength} characters or fewer.`, 400);
  }
  return value;
}

// Validates the fields shared by ask/stream and returns sanitized values.
// Anything malformed throws AppError(400), which the catch blocks pass
// through via err.isOperational.
function validateChatRequest(body) {
  const { prompt, targetLanguage, difficulty, mode } = body || {};
  requireText(prompt, "prompt");
  requireText(targetLanguage, "targetLanguage", MAX_FIELD_LENGTH);
  requireText(difficulty, "difficulty", MAX_FIELD_LENGTH);
  if (mode !== undefined && (typeof mode !== "string" || mode.length > MAX_FIELD_LENGTH)) {
    throw new AppError("mode must be a string.", 400);
  }
  return { prompt, targetLanguage, difficulty, mode };
}

function sanitizeRecentMessages(messages) {
  if (messages === undefined || messages === null) return [];
  if (!Array.isArray(messages) || messages.length > MAX_RECENT_MESSAGES) {
    throw new AppError(
      `recentMessages must be an array of at most ${MAX_RECENT_MESSAGES} items.`,
      400,
    );
  }
  return messages.map((m) => ({
    sender: typeof m?.sender === "string" ? m.sender.slice(0, MAX_FIELD_LENGTH) : "user",
    text: typeof m?.text === "string" ? m.text.slice(0, MAX_MESSAGE_TEXT_LENGTH) : "",
  }));
}

// Maps validation errors thrown above to a 400 instead of the generic 503
// used for upstream failures. Call first thing in every catch block.
function passThroughOperational(err, next) {
  if (err.isOperational) {
    next(err);
    return true;
  }
  return false;
}

function buildTutorPrompt(prompt, targetLanguage, difficulty) {
  return `
        System: You are a multilingual language-learning tutor.
        The user may type in ANY language.
        Detect the language the user is writing in.
        Help the user learn ${targetLanguage}.
        Adjust your explanations to the user's difficulty level: ${difficulty}.

        Difficulty rules:
        - Beginner: Use simple vocabulary, short sentences, slow progression.
        - Intermediate: Use richer vocabulary, moderate complexity, examples.
        - Advanced: Use natural, fluent, native-level expressions and deeper explanations.

        Other rules:
        - Always respond in ${targetLanguage}.
        - ONLY correct the user when they write in ${targetLanguage}.
        - If the user writes in another language, do NOT correct them — just answer normally.
        - If the user switches languages, adapt automatically.

        User: ${prompt}
      `;
}

function buildContextPrompt(summary, recentMessages) {
  const recent = (recentMessages || [])
    .slice(-6)
    .map(({ sender, text }) => `${sender === "user" ? "Student" : "Tutor"}: ${text}`)
    .join("\n");
  if (!summary && !recent) return "";
  return `\nConversation context:\n${summary ? `Summary of earlier turns:\n${summary}\n` : ""}${recent ? `Recent turns:\n${recent}\n` : ""}Use this context to maintain continuity, but follow the current user request and tutor instructions.\n`;
}

module.exports = {
  async ask(req, res, next) {
    try {
      const { prompt, targetLanguage, difficulty, mode } = validateChatRequest(req.body);
      const cacheKey = aiCache.keyFor({
        mode: mode || "tutor",
        prompt,
        targetLanguage,
        difficulty,
      });

      // Special handling for cloze mode - bypass the tutor wrapper entirely
      if (mode === "cloze") {
        const { value: reply } = await aiCache.remember(cacheKey, async () => {
          const completion = await chatCreate({
          ...modelFields(),
          messages: [
            { 
              role: "system", 
              content: `You are a strict JSON generator for language-learning exercises. Follow these rules exactly:
1. Output ONLY a raw JSON array — no markdown, no code fences, no preamble, no explanation.
2. Every sentence, option, hint, and answer MUST be entirely in ${targetLanguage}. No English or other languages.
3. Each item MUST have: "sentence" (with exactly one "___"), "options" (array of exactly 3 strings), "answer" (string that exactly matches one of the options), "hint" (in ${targetLanguage}).
4. The "answer" value MUST be one of the 3 strings in "options" — identical spelling and case.
5. Sentences must be grammatically correct ${targetLanguage} at ${difficulty} level.
6. Return exactly 4 items in the array.` 
            },
            { role: "user", content: prompt },
          ],
          temperature: 0.3, // Lower temperature for more consistent JSON output
          max_tokens: 1500,
          });
          return completion.choices[0].message.content;
        });
        return res.json({ reply });
      }

      // Flashcard mode — also needs clean JSON output, not tutor prose
      if (mode === "flashcard") {
        const { value: reply } = await aiCache.remember(cacheKey, async () => {
          const completion = await chatCreate({
          ...modelFields(),
          messages: [
            {
              role: "system",
              content: `You are a strict JSON generator for language-learning flashcards. Follow these rules exactly:
1. Output ONLY a raw JSON array — no markdown, no code fences, no preamble, no explanation.
2. Each item must have exactly two keys: "front" (word or phrase in ${targetLanguage}) and "back" (English translation, two newlines, then a short usage example in ${targetLanguage}).
3. Return exactly 6 items.`,
            },
            { role: "user", content: prompt },
          ],
          temperature: 0.3,
          max_tokens: 2500,
          });
          return completion.choices[0].message.content;
        });
        return res.json({ reply });
      }

      // Listening mode — must return ONLY the sentence, no extra text
      if (mode === "listening") {
        const { value: reply } = await aiCache.remember(cacheKey, async () => {
          const completion = await chatCreate({
          ...modelFields(),
          messages: [
            {
              role: "system",
              content: `You generate single sentences in ${targetLanguage} for listening practice. Output ONLY the sentence — no quotes, no labels, no explanations, no punctuation beyond what the sentence itself needs. The sentence must be natural, grammatically correct ${targetLanguage} at ${difficulty} level.`,
            },
            { role: "user", content: prompt },
          ],
          temperature: 0.5,
          max_tokens: 200,
          });
          return completion.choices[0].message.content;
        });
        return res.json({ reply });
      }
      const fullPrompt = buildTutorPrompt(prompt, targetLanguage, difficulty);

      const { value: reply } = await aiCache.remember(cacheKey, async () => {
        const completion = await chatCreate({
          ...modelFields(),
          messages: [
            { role: "system", content: "You are a helpful language tutor." },
            { role: "user", content: fullPrompt },
          ],
          max_tokens: DEFAULT_MAX_TOKENS,
        });
        return completion.choices[0].message.content;
      });
      res.json({ reply });
    } catch (err) {
      if (passThroughOperational(err, next)) return;
      if (err.status === 429) {
        return next(new AppError("Rate limit reached. Please wait a moment before trying again.", 429));
      }
      console.error("AI request failed:", err);
      next(new AppError("AI request failed", 503));
    }
  },

  async stream(req, res, next) {
    try {
      const { prompt, targetLanguage, difficulty } = validateChatRequest(req.body);
      const summary = optionalText(req.body?.summary, "summary", MAX_SUMMARY_LENGTH);
      const recentMessages = sanitizeRecentMessages(req.body?.recentMessages);

      const completion = await chatCreate({
        ...modelFields(),
        messages: [
          { role: "system", content: "You are a helpful language tutor." },
          { role: "user", content: buildTutorPrompt(prompt, targetLanguage, difficulty) + buildContextPrompt(summary, recentMessages) },
        ],
        stream: true,
        max_tokens: DEFAULT_MAX_TOKENS,
      });

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      // Tell proxies (nginx/Render) not to buffer the stream.
      res.setHeader("X-Accel-Buffering", "no");
      if (typeof res.flushHeaders === "function") res.flushHeaders();

      // SSE comment heartbeat keeps the connection alive through proxies with
      // idle timeouts (e.g. Render's ~100s request limit).
      const heartbeat = setInterval(() => {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.write(": ping\n\n");
          } catch {}
        }
      }, 15_000);
      if (typeof res.on === "function") {
        res.on("close", () => clearInterval(heartbeat));
      }

      try {
        for await (const chunk of completion) {
          const content = chunk.choices?.[0]?.delta?.content;
          if (content) res.write(`data: ${JSON.stringify(content)}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
      } finally {
        clearInterval(heartbeat);
      }
    } catch (err) {
      if (res.headersSent) {
        res.write(`event: error\ndata: ${JSON.stringify("AI request failed")}\n\n`);
        return res.end();
      }
      if (passThroughOperational(err, next)) return;
      if (err.status === 429) {
        return next(new AppError("Rate limit reached. Please wait a moment before trying again.", 429));
      }
      console.error("AI streaming request failed:", err);
      next(new AppError("AI request failed", 503));
    }
  },

  async summarize(req, res, next) {
    try {
      const summary = optionalText(req.body?.summary, "summary", MAX_SUMMARY_LENGTH);
      const { messages } = req.body || {};
      if (
        messages !== undefined &&
        messages !== null &&
        (!Array.isArray(messages) || messages.length > MAX_SUMMARY_MESSAGES)
      ) {
        throw new AppError(
          `messages must be an array of at most ${MAX_SUMMARY_MESSAGES} items.`,
          400,
        );
      }
      const transcript = (messages || [])
        .map(
          (m) =>
            `${m && m.sender === "user" ? "Student" : "Tutor"}: ${
              typeof m?.text === "string" ? m.text.slice(0, MAX_MESSAGE_TEXT_LENGTH) : ""
            }`,
        )
        .join("\n");
      const completion = await chatCreate({
        ...modelFields(),
        messages: [
          {
            role: "system",
            content: "Summarize language-learning conversations compactly. Preserve goals, corrections, vocabulary, preferences, and unresolved topics. Return only the summary in plain text, under 120 words.",
          },
          {
            role: "user",
            content: `${summary ? `Existing summary:\n${summary}\n\n` : ""}Additional conversation turns:\n${transcript}`,
          },
        ],
        temperature: 0.2,
        max_tokens: 500,
      });
      res.json({ summary: completion.choices[0].message.content });

    } catch (err) {
      if (passThroughOperational(err, next)) return;
      if (err.status === 429) {
        return next(new AppError("Rate limit reached. Please wait a moment before trying again.", 429));
      }
      console.error("AI summary request failed:", err);
      next(new AppError("AI request failed", 503));
    }
  },

  async speech(req, res, next) {
    try {
      const { input } = req.body || {};
      if (typeof input !== "string" || !input.trim()) {
        return next(new AppError("Text to read is required.", 400));
      }
      if (input.length > 5000) {
        return next(new AppError("Text to read must be 5000 characters or fewer.", 400));
      }

      const audio = await speechCreate({
        model: SPEECH_MODEL,
        input: input.trim(),
        response_format: "mp3",
      });

      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Cache-Control", "no-store");
      res.send(Buffer.from(await audio.arrayBuffer()));
    } catch (err) {
      if (passThroughOperational(err, next)) return;
      if (err.status === 429) {
        return next(new AppError("Rate limit reached. Please wait a moment before trying again.", 429));
      }
      console.error("AI speech request failed:", err);
      next(new AppError("Speech generation failed", 503));
    }
  },
};