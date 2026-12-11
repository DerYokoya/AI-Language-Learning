let generation = 0;
let currentPlayback = null;

export function stopSpeech() {
  generation += 1;
  if ("speechSynthesis" in globalThis) globalThis.speechSynthesis.cancel();
  if (!currentPlayback) return;

  const playback = currentPlayback;
  currentPlayback = null;
  playback.cleanup();
  playback.resolve(false);
}

// Split into sentence-sized chunks: some browsers (notably Chrome) cut off
// a single long utterance after ~15 seconds.
function chunkText(text, max = 200) {
  const sentences = text.match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [text];
  const chunks = [];
  let current = "";
  for (const s of sentences) {
    if (current && (current + s).length > max) {
      chunks.push(current.trim());
      current = "";
    }
    current += s;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function pickVoice(lang) {
  if (!lang) return null;
  const voices = globalThis.speechSynthesis.getVoices();
  const base = lang.split("-")[0].toLowerCase();
  return (
    voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(base)) ||
    null
  );
}

// Fallback: the browser's built-in voice. Resolves true when finished,
// false if stopped, and rejects if the browser can't speak at all.
function browserSpeak(text, lang, onPlaybackStart) {
  return new Promise((resolve, reject) => {
    if (!("speechSynthesis" in globalThis) || typeof SpeechSynthesisUtterance === "undefined") {
      reject(new Error("Browser speech is not supported."));
      return;
    }

    const synth = globalThis.speechSynthesis;
    const chunks = chunkText(text);
    if (!chunks.length) { resolve(true); return; }

    const playback = {
      resolve,
      cleanup: () => synth.cancel(),
    };
    currentPlayback = playback;

    const done = (error) => {
      if (currentPlayback !== playback) return;
      currentPlayback = null;
      if (error) reject(error);
      else resolve(true);
    };

    const voice = pickVoice(lang);
    let started = false;
    chunks.forEach((chunk, i) => {
      const utterance = new SpeechSynthesisUtterance(chunk);
      if (lang) utterance.lang = lang;
      if (voice) utterance.voice = voice;
      utterance.onstart = () => {
        if (!started && currentPlayback === playback) {
          started = true;
          onPlaybackStart?.();
        }
      };
      utterance.onerror = (e) => {
        if (e.error === "canceled" || e.error === "interrupted") return;
        done(new Error(`Browser speech failed (${e.error || "unknown"}).`));
      };
      if (i === chunks.length - 1) utterance.onend = () => done();
      synth.speak(utterance);
    });
  });
}

export async function playSpeech(text, onPlaybackStart, lang) {
  stopSpeech();
  const requestGeneration = generation;

  // Any failure of the server voice (network error, HTTP error, bad audio,
  // playback blocked) falls back to the browser voice.
  const fallback = async (reason) => {
    if (requestGeneration !== generation) return false;
    console.warn("Server TTS failed, using browser voice:", reason);
    try {
      return await browserSpeak(text, lang, onPlaybackStart);
    } catch (fallbackError) {
      throw reason instanceof Error ? reason : fallbackError;
    }
  };

  let response;
  try {
    response = await fetch("/api/ai/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: text }),
    });
  } catch (error) {
    return fallback(error);
  }

  if (requestGeneration !== generation) return false;
  if (!response.ok) {
    let message = `Speech request failed (${response.status})`;
    try {
      const body = await response.json();
      if (body.error) message = body.error;
    } catch {
      // Keep the status-based message if the server response is not JSON.
    }
    return fallback(new Error(message));
  }

  let audioBlob;
  try {
    audioBlob = await response.blob();
  } catch (error) {
    return fallback(error);
  }
  if (requestGeneration !== generation) return false;

  const objectUrl = URL.createObjectURL(audioBlob);
  const audio = new Audio(objectUrl);
  let started = false;

  const result = await new Promise((resolve) => {
    const playback = {
      resolve,
      cleanup: () => {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        URL.revokeObjectURL(objectUrl);
      },
    };
    currentPlayback = playback;

    const finish = (error) => {
      if (currentPlayback !== playback) return;
      currentPlayback = null;
      URL.revokeObjectURL(objectUrl);
      resolve(error ? { error } : true);
    };

    audio.addEventListener("ended", () => finish(), { once: true });
    audio.addEventListener("error", () => finish(new Error("Audio playback failed.")), {
      once: true,
    });
    audio.play()
      .then(() => {
        if (currentPlayback === playback) {
          started = true;
          onPlaybackStart?.();
        }
      })
      .catch(finish);
  });

  if (result && result.error) {
    // If audio already started and then broke, don't replay from the top.
    if (started) throw result.error;
    return fallback(result.error);
  }
  return result;
}
