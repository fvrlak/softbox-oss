export type SpeechPhase = "idle" | "listening" | "captured" | "transcribing";
type SpeechResults = ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
export interface SpeechEngine {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: SpeechResults }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export function speechEngineConstructor():
  | (new () => SpeechEngine)
  | undefined {
  const browser = window as unknown as {
    SpeechRecognition?: new () => SpeechEngine;
    webkitSpeechRecognition?: new () => SpeechEngine;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

// A result is sent only after release AND recognition ends. Cancellation never sends.
export function createPushToTalk(callbacks: {
  createEngine: () => SpeechEngine;
  language: string;
  onPhase: (phase: SpeechPhase) => void;
  onText: (text: string) => void;
  onCommand: (text: string) => void;
  onError: (message: string) => void;
}) {
  type Session = {
    engine: SpeechEngine;
    released: boolean;
    ended: boolean;
    started: boolean;
    finalText: string;
    limit?: ReturnType<typeof setTimeout>;
    deadline?: ReturnType<typeof setTimeout>;
  };
  let session: Session | null = null;
  function cancel() {
    const old = session;
    session = null;
    if (old) {
      clearTimeout(old.limit);
      clearTimeout(old.deadline);
      old.engine.onstart =
        old.engine.onresult =
        old.engine.onerror =
        old.engine.onend =
          null;
      try {
        old.engine.abort();
      } catch {
        /* Already stopped. */
      }
    }
    callbacks.onPhase("idle");
  }
  function finish() {
    if (!session?.released || !session.ended) return;
    const text = session.finalText.trim();
    cancel();
    if (text) callbacks.onCommand(text);
    else callbacks.onError("I didn’t catch that. Hold the mic and try again.");
  }
  function release() {
    if (!session || session.released) return;
    session.released = true;
    clearTimeout(session.limit);
    if (session.ended) {
      finish();
      return;
    }
    callbacks.onPhase("transcribing");
    session.deadline = setTimeout(() => {
      cancel();
      callbacks.onError("Transcription timed out. Please try again.");
    }, 8000);
    if (session.started) {
      try {
        session.engine.stop();
      } catch {
        cancel();
        callbacks.onError("Please try recording again.");
      }
    }
  }
  function press() {
    if (session) return;
    let engine: SpeechEngine;
    try {
      engine = callbacks.createEngine();
    } catch {
      callbacks.onError(
        "Voice recording isn’t available in this browser. You can type a command instead.",
      );
      return;
    }
    const current = {
      engine,
      released: false,
      ended: false,
      started: false,
      finalText: "",
    } as Session;
    session = current;
    engine.lang = callbacks.language;
    engine.continuous = true;
    engine.interimResults = true;
    callbacks.onText("");
    callbacks.onPhase("listening");
    engine.onstart = () => {
      if (session !== current) return;
      current.started = true;
      if (current.released) {
        try {
          engine.stop();
        } catch {
          cancel();
          callbacks.onError("Please try recording again.");
        }
      }
    };
    engine.onresult = (event) => {
      if (session !== current) return;
      const results = Array.from(event.results);
      current.finalText = results
        .filter((result) => result.isFinal)
        .map((result) => result[0].transcript)
        .join(" ");
      callbacks.onText(results.map((result) => result[0].transcript).join(" "));
    };
    engine.onerror = (event) => {
      if (session !== current) return;
      cancel();
      callbacks.onError(
        event.error === "not-allowed" || event.error === "service-not-allowed"
          ? "Allow microphone access in your browser, then try again."
          : event.error === "audio-capture"
            ? "No microphone is available. Check your microphone connection."
            : event.error === "network"
              ? "Speech recognition couldn’t connect. Try again or type your command."
              : "I didn’t catch that. Hold the mic and try again.",
      );
    };
    engine.onend = () => {
      if (session !== current) return;
      current.ended = true;
      if (current.released) finish();
      else callbacks.onPhase("captured");
    };
    current.limit = setTimeout(release, 20000);
    try {
      engine.start();
    } catch {
      cancel();
      callbacks.onError("Couldn’t start the microphone. Please try again.");
    }
  }
  return { press, release, cancel };
}
