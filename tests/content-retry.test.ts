import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

class FakeVTTCue {
  startTime: number;
  endTime: number;
  text: string;
  id = "";
  snapToLines = true;
  line = 0;
  lineAlign = "center";
  vertical = "";
  position = 50;
  positionAlign = "auto";
  size = 100;
  align = "center";

  constructor(startTime: number, endTime: number, text: string) {
    this.startTime = startTime;
    this.endTime = endTime;
    this.text = text;
  }
}

test("reselecting English retries after a partial translation failure", async () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div><button aria-label="Subtitles"></button><video></video></div>
    </body></html>`,
    { url: "https://www.dr.dk/drtv/se/den-falske-caster_213105" }
  );
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = [
    "window",
    "document",
    "location",
    "HTMLVideoElement",
    "VTTCue",
    "MutationObserver",
    "getComputedStyle",
    "chrome",
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
  ];
  const previous = new Map(names.map((name) => [name, globals[name]]));
  const video = dom.window.document.querySelector("video")!;
  const nativeCues: FakeVTTCue[] = [];
  const textTrack = {
    cues: nativeCues,
    mode: "hidden",
    addCue(cue: FakeVTTCue) {
      nativeCues.push(cue);
    },
    removeCue(cue: FakeVTTCue) {
      const index = nativeCues.indexOf(cue);
      if (index >= 0) nativeCues.splice(index, 1);
    },
  };
  Object.defineProperty(video, "textTracks", { value: [textTrack] });
  Object.defineProperty(video, "paused", { value: false, writable: true });
  Object.defineProperty(video, "pause", {
    value() {
      Object.defineProperty(video, "paused", { value: true, writable: true });
    },
  });
  Object.defineProperty(video, "play", {
    value() {
      Object.defineProperty(video, "paused", { value: false, writable: true });
      return Promise.resolve();
    },
  });
  Object.defineProperty(video, "addTextTrack", { value: () => textTrack });

  const sentMessages: Array<{ type: string }> = [];
  const eventListeners: Array<(event: unknown) => void> = [];
  const port = {
    name: "drtv-en",
    sender: { tab: { id: 1 } },
    onMessage: {
      addListener: (listener: (event: unknown) => void) =>
        eventListeners.push(listener),
    },
    onDisconnect: { addListener() {} },
    postMessage: (message: { type: string }) => sentMessages.push(message),
    disconnect() {},
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    HTMLVideoElement: dom.window.HTMLVideoElement,
    VTTCue: FakeVTTCue,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    chrome: { runtime: { connect: () => port } },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
  });

  try {
    await import("../src/content/index.ts");
    await new Promise((resolve) => setImmediate(resolve));

    const selectEnglish = () => {
      dom.window.document
        .querySelector<HTMLButtonElement>('button[aria-label="Subtitles"]')!
        .click();
      dom.window.document
        .querySelector<HTMLElement>('[data-drtv-en="menu"] button:nth-child(3)')!
        .click();
    };

    selectEnglish();
    assert.equal(
      sentMessages.filter((message) => message.type === "request-translate").length,
      1
    );

    eventListeners[0]!({ type: "cues", cues: [{ start: 0, end: 1, text: "Partial" }] });
    eventListeners[0]!({ type: "error", message: "Translation failed" });

    selectEnglish();

    assert.equal(nativeCues.length, 0);
    assert.equal(
      sentMessages.filter((message) => message.type === "request-translate").length,
      2
    );
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete globals[name];
      else globals[name] = value;
    }
    dom.window.close();
  }
});
