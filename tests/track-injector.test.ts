import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

class FakeVTTCue {
  startTime: number;
  endTime: number;
  text: string;
  snapToLines = true;
  line = 0;

  constructor(startTime: number, endTime: number, text: string) {
    this.startTime = startTime;
    this.endTime = endTime;
    this.text = text;
  }
}

const globals = globalThis as unknown as Record<string, unknown>;
const originalVttCue = globals.VTTCue;

beforeEach(() => {
  globals.VTTCue = FakeVTTCue;
});

afterEach(() => {
  if (originalVttCue === undefined) {
    delete globals.VTTCue;
  } else {
    globals.VTTCue = originalVttCue;
  }
});

test("English cues default to the top position", async () => {
  const cues: FakeVTTCue[] = [];
  const textTrack = {
    cues: null,
    mode: "hidden",
    addCue(cue: FakeVTTCue) {
      cues.push(cue);
    },
  };
  const video = {
    textTracks: [],
    setAttribute() {},
    addTextTrack() {
      return textTrack;
    },
  };

  const { TrackManager } = await import("../src/content/track-injector.ts");
  const manager = new TrackManager(video as unknown as HTMLVideoElement);
  manager.addCues([{ start: 1, end: 2, text: "Top English subtitle" }]);

  assert.equal(cues.length, 1);
  assert.equal(cues[0]?.snapToLines, false);
  assert.equal(cues[0]?.line, 12);
});

test("English cues can still be moved to the bottom", async () => {
  const cues: FakeVTTCue[] = [];
  const textTrack = {
    cues: null,
    mode: "hidden",
    addCue(cue: FakeVTTCue) {
      cues.push(cue);
    },
  };
  const video = {
    textTracks: [],
    setAttribute() {},
    addTextTrack() {
      return textTrack;
    },
  };

  const { TrackManager } = await import("../src/content/track-injector.ts");
  const manager = new TrackManager(video as unknown as HTMLVideoElement);
  manager.setTopPosition(false);
  manager.addCues([{ start: 1, end: 2, text: "Bottom English subtitle" }]);

  assert.equal(cues.length, 1);
  assert.equal(cues[0]?.line, 88);
});
