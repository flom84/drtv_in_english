import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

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

test("native cues retain WebVTT identifiers and cue settings", async () => {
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
  manager.addCues([
    {
      start: 1,
      end: 2,
      text: "Subtitle",
      id: "cue-1",
      settings: {
        vertical: "rl",
        line: { value: 10, snapToLines: false, align: "end" },
        position: { value: 40, align: "line-right" },
        size: 60,
        align: "start",
      },
    },
  ]);

  assert.equal(cues[0]?.id, "cue-1");
  assert.equal(cues[0]?.vertical, "rl");
  assert.equal(cues[0]?.line, 12);
  assert.equal(cues[0]?.snapToLines, false);
  assert.equal(cues[0]?.lineAlign, "end");
  assert.equal(cues[0]?.position, 40);
  assert.equal(cues[0]?.positionAlign, "line-right");
  assert.equal(cues[0]?.size, 60);
  assert.equal(cues[0]?.align, "start");
});

test("cues with different settings are not deduplicated", async () => {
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
  manager.addCues([
    {
      start: 1,
      end: 2,
      text: "Same text",
      settings: { position: { value: 30 } },
    },
    {
      start: 1,
      end: 2,
      text: "Same text",
      settings: { position: { value: 70 } },
    },
  ]);

  assert.equal(cues.length, 2);
  assert.deepEqual(
    cues.map((cue) => cue.position),
    [30, 70]
  );
});

test("identical cue keys are added only once", async () => {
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
  const cue = { start: 1, end: 2, text: "Repeated subtitle" };
  manager.addCues([cue, { ...cue }]);

  assert.equal(cues.length, 1);
});
