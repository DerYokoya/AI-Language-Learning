let generation = 0;
let currentPlayback = null;

export function stopSpeech() {
  generation += 1;
  if (!currentPlayback) return;

  const playback = currentPlayback;
  currentPlayback = null;
  playback.audio.pause();
  playback.audio.removeAttribute("src");
  playback.audio.load();
  URL.revokeObjectURL(playback.objectUrl);
  playback.resolve(false);
}

export async function playSpeech(text, onPlaybackStart) {
  stopSpeech();
  const requestGeneration = generation;

  let response;
  try {
    response = await fetch("/api/ai/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: text }),
    });
  } catch (error) {
    if (requestGeneration !== generation) return false;
    throw error;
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
    throw new Error(message);
  }

  const audioBlob = await response.blob();
  if (requestGeneration !== generation) return false;

  const objectUrl = URL.createObjectURL(audioBlob);
  const audio = new Audio(objectUrl);
  return new Promise((resolve, reject) => {
    const playback = { audio, objectUrl, resolve };
    currentPlayback = playback;

    const finish = (error) => {
      if (currentPlayback !== playback) return;
      currentPlayback = null;
      URL.revokeObjectURL(objectUrl);
      if (error) reject(error);
      else resolve(true);
    };

    audio.addEventListener("ended", () => finish(), { once: true });
    audio.addEventListener("error", () => finish(new Error("Audio playback failed.")), {
      once: true,
    });
    audio.play()
      .then(() => {
        if (currentPlayback === playback) onPlaybackStart?.();
      })
      .catch(finish);
  });
}
