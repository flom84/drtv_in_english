import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>");

afterEach(() => {
  dom.window.document.body.replaceChildren();
});

dom.window.HTMLMediaElement.prototype.play = async function () {
  Object.defineProperty(this, "paused", { value: false, configurable: true });
  return;
};
dom.window.HTMLMediaElement.prototype.pause = function () {
  Object.defineProperty(this, "paused", { value: true, configurable: true });
};

test("BufferGuard pauses until ready runway exists", async () => {
  const { BufferGuard } = await import("../src/content/buffer-guard.ts");
  const video = dom.window.document.createElement("video");
  dom.window.document.body.append(video);
  let status: string | null = null;
  const guard = new BufferGuard(video as unknown as HTMLVideoElement, (msg) => {
    status = msg;
  });

  guard.beginGate();
  assert.equal(status, "Preparing English subtitles…");

  guard.setSchedule([1, 3, 5]);
  guard.markReady([1, 3]);
  Object.defineProperty(video, "currentTime", { value: 0, configurable: true });
  guard.enable();
  guard.markReady([1, 3, 5]);
  assert.equal(status, null);
  guard.destroy();
});

test("BufferGuard reset and disable restore normal playback", async () => {
  const { BufferGuard } = await import("../src/content/buffer-guard.ts");
  const video = dom.window.document.createElement("video");
  dom.window.document.body.append(video);
  let status: string | null = null;
  const guard = new BufferGuard(video as unknown as HTMLVideoElement, (msg) => {
    status = msg;
  });

  guard.beginGate();
  guard.reset();
  assert.equal(status, null);
  guard.enable();
  guard.disable();
  assert.equal(status, null);
  guard.stop();
  guard.destroy();
});

test("BufferGuard preserves an existing manual pause", async () => {
  const { BufferGuard } = await import("../src/content/buffer-guard.ts");
  const video = dom.window.document.createElement("video");
  dom.window.document.body.append(video);
  Object.defineProperty(video, "paused", { value: true, configurable: true });
  let status: string | null = null;
  const guard = new BufferGuard(video as unknown as HTMLVideoElement, (msg) => {
    status = msg;
  });

  guard.beginGate();
  guard.setSchedule([1, 3, 5]);
  guard.markReady([1, 3, 5]);
  guard.reset();

  assert.equal(status, null);
  assert.equal(video.paused, true);
  guard.destroy();
});

test("BufferGuard finds pending cues after forward and backward seeks", async () => {
  const { BufferGuard } = await import("../src/content/buffer-guard.ts");
  const video = dom.window.document.createElement("video");
  dom.window.document.body.append(video);
  let status: string | null = null;
  const guard = new BufferGuard(video as unknown as HTMLVideoElement, (msg) => {
    status = msg;
  });

  guard.beginGate();
  guard.setSchedule([1, 3, 5]);
  guard.markReady([3, 5]);
  Object.defineProperty(video, "currentTime", { value: 4, configurable: true });
  video.dispatchEvent(new dom.window.Event("seeking"));
  assert.equal(status, null);

  Object.defineProperty(video, "currentTime", { value: 0, configurable: true });
  video.dispatchEvent(new dom.window.Event("seeking"));
  assert.equal(status, "Buffering English subtitles…");
  guard.destroy();
});
