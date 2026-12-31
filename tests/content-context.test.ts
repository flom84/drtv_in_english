import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";

test("invalidated extension context stops reconnecting", async () => {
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
    "MutationObserver",
    "getComputedStyle",
    "chrome",
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
  ];
  const previous = new Map(names.map((name) => [name, globals[name]]));
  const timeoutCallbacks: TimerHandler[] = [];
  const clearedIntervals: number[] = [];
  let connectCalls = 0;

  const video = dom.window.document.querySelector("video")!;
  Object.defineProperty(video, "textTracks", { value: [] });
  Object.defineProperty(video, "addTextTrack", {
    value: () => ({ cues: null }),
  });

  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    HTMLVideoElement: dom.window.HTMLVideoElement,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    chrome: {
      runtime: {
        connect() {
          connectCalls++;
          throw runInNewContext('new Error("Extension context invalidated.")');
        },
      },
    },
    setTimeout: (callback: TimerHandler) => {
      timeoutCallbacks.push(callback);
      return timeoutCallbacks.length;
    },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval: (id: number) => {
      clearedIntervals.push(id);
    },
  });

  try {
    await import("../src/content/index.ts");
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(connectCalls, 1);
    assert.deepEqual(timeoutCallbacks, []);
    assert.deepEqual(clearedIntervals, [1]);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete globals[name];
      else globals[name] = value;
    }
    dom.window.close();
  }
});
