const client = require("../services/openrouter");
const AppError = require("../utils/AppError");
const TEXT_MODEL = "meta/muse-ember-1.1:free";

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
      const { prompt, targetLanguage, difficulty, mode } = req.body;

      // Special handling for cloze mode - bypass the tutor wrapper entirely
      if (mode === "cloze") {
        const completion = await client.chat.completions.create({
          model: TEXT_MODEL,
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
        });

        const reply = completion.choices[0].message.content;
        return res.json({ reply });
      }

      // Flashcard mode — also needs clean JSON output, not tutor prose
      if (mode === "flashcard") {
        const completion = await client.chat.completions.create({
          model: TEXT_MODEL,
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
        });
        const reply = completion.choices[0].message.content;
        return res.json({ reply });
      }

      // Listening mode — must return ONLY the sentence, no extra text
      if (mode === "listening") {
        const completion = await client.chat.completions.create({
          model: TEXT_MODEL,
          messages: [
            {
              role: "system",
              content: `You generate single sentences in ${targetLanguage} for listening practice. Output ONLY the sentence — no quotes, no labels, no explanations, no punctuation beyond what the sentence itself needs. The sentence must be natural, grammatically correct ${targetLanguage} at ${difficulty} level.`,
            },
            { role: "user", content: prompt },
          ],
          temperature: 0.5,
        });
        const reply = completion.choices[0].message.content;
        return res.json({ reply });
      }
      const fullPrompt = buildTutorPrompt(prompt, targetLanguage, difficulty);

      const completion = await client.chat.completions.create({
        model: TEXT_MODEL,
        messages: [
          { role: "system", content: "You are a helpful language tutor." },
          { role: "user", content: fullPrompt },
        ],
      });

      const reply = completion.choices[0].message.content;
      res.json({ reply });
    } catch (err) {
      if (err.status === 429) {
        return next(new AppError("Rate limit reached. Please wait a moment before trying again.", 429));
      }
      console.error("AI request failed:", err);
      next(new AppError("AI request failed", 503));
    }
  },

  async stream(req, res, next) {
    try {
      const { prompt, targetLanguage, difficulty, summary, recentMessages } = req.body;
      const completion = await client.chat.completions.create({
        model: TEXT_MODEL,
        messages: [
          { role: "system", content: "You are a helpful language tutor." },
          { role: "user", content: buildTutorPrompt(prompt, targetLanguage, difficulty) + buildContextPrompt(summary, recentMessages) },
        ],
        stream: true,
      });

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      if (typeof res.flushHeaders === "function") res.flushHeaders();

      for await (const chunk of completion) {
        const content = chunk.choices?.[0]?.delta?.content;
        if (content) res.write(`data: ${JSON.stringify(content)}\n\n`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
    } catch (err) {
      if (res.headersSent) {
        res.write(`event: error\ndata: ${JSON.stringify("AI request failed")}\n\n`);
        return res.end();
      }
      if (err.status === 429) {
        return next(new AppError("Rate limit reached. Please wait a moment before trying again.", 429));
      }
      console.error("AI streaming request failed:", err);
      next(new AppError("AI request failed", 503));
    }
  },

  async summarize(req, res, next) {
    try {
      const { summary, messages } = req.body;
      const transcript = (messages || [])
        .map(({ sender, text }) => `${sender === "user" ? "Student" : "Tutor"}: ${text}`)
        .join("\n");
      const completion = await client.chat.completions.create({
        model: TEXT_MODEL,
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
      });
      res.json({ summary: completion.choices[0].message.content });
    } catch (err) {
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

      const audio = await client.audio.speech.create({
        model: "fish-audio/s2.1-pro-free:free",
        input: input.trim(),
        response_format: "mp3",
      });

      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Cache-Control", "no-store");
      res.send(Buffer.from(await audio.arrayBuffer()));
    } catch (err) {
      if (err.status === 429) {
        return next(new AppError("Rate limit reached. Please wait a moment before trying again.", 429));
      }
      console.error("AI speech request failed:", err);
      next(new AppError("Speech generation failed", 503));
    }
  },
};