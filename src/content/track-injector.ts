// Manages one English TextTrack on the page's <video> element.
//
// Single-attach-path invariant (see docs/extension-plan.md §"Lessons"):
// the manager guards against double-creating the track when the menu
// is clicked repeatedly. ensureTrack() is the only entry point.

import type { Cue, CueSettings, SubMode } from "../shared/types.js";

const LABEL = "English (DRTV in English)";
const MARK = "data-drtv-en-track";

type CueKey = readonly string[];

/**
 * Build a stable identity for a source cue.
 *
 * @param cue - Cue to identify.
 * @returns Canonical cue identity fields.
 */
function cueKey(cue: Cue): CueKey {
  const settings = cue.settings;
  return [
    cue.start.toFixed(3),
    cue.end.toFixed(3),
    cue.id ?? "",
    cue.text,
    settings?.vertical ?? "",
    settings?.line?.align ?? "center",
    settings?.position?.value ?? 50,
    settings?.position?.align ?? "auto",
    settings?.size ?? 100,
    settings?.align ?? "center",
  ].map(String);
}

/**
 * Build a stable identity for an existing native text cue.
 *
 * @param cue - Native cue to identify.
 * @returns Canonical native cue identity fields.
 */
function nativeCueKey(cue: VTTCue): CueKey {
  return [
    cue.startTime.toFixed(3),
    cue.endTime.toFixed(3),
    cue.id,
    cue.text,
    cue.vertical,
    cue.lineAlign,
    cue.position,
    cue.positionAlign,
    cue.size,
    cue.align,
  ].map(String);
}

/**
 * Hash cue key fields for compact bucket lookup.
 *
 * @param key - Canonical cue identity fields.
 * @returns Unsigned 32-bit hash.
 */
function hashCueKey(key: CueKey): number {
  let hash = 2166136261;
  for (const field of key) {
    for (let i = 0; i < field.length; i++) {
      hash = Math.imul(hash ^ field.charCodeAt(i), 16777619);
    }
    hash = Math.imul(hash ^ 255, 16777619);
  }
  return hash >>> 0;
}

/**
 * Compare exact cue identity fields after hash bucket lookup.
 *
 * @param left - First cue identity.
 * @param right - Second cue identity.
 * @returns True when every identity field matches.
 */
function sameCueKey(left: CueKey, right: CueKey): boolean {
  return left.length === right.length && left.every((field, i) => field === right[i]);
}

/** Manages the extension-owned English HTML track on a video element. */
export class TrackManager {
  private video: HTMLVideoElement;
  private track: TextTrack | null = null;
  private existingCueKeys = new Map<number, VTTCue[]>();
  // When true, render cues near the top of the frame — used to dodge
  // burnt-in Danish subtitles on the accessibility ("tale-tekstning")
  // variants of some DR shows.
  private topPosition = true;

  /**
   * Create a track manager for a video element.
   *
   * @param video - DR player video element.
   */
  constructor(video: HTMLVideoElement) {
    this.video = video;
  }

  // Vertical inset (percent of player height) from the nearest edge, so
  // our overlay sits in the same band DR uses for its own Danish subs
  // instead of flush against the frame edge.
  private static readonly EDGE_GAP_PCT = 12;

  /**
   * Move existing English cues between top and bottom position bands.
   *
   * @param top - True for top positioning, false for bottom.
   */
  setTopPosition(top: boolean): void {
    if (this.topPosition === top) return;
    this.topPosition = top;
    const cues = this.track?.cues;
    if (!cues) return;
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      if (cue instanceof VTTCue) this.positionCue(cue);
    }
  }

  /**
   * Apply the configured vertical cue position.
   *
   * @param cue - Native cue to position.
   */
  private positionCue(cue: VTTCue): void {
    cue.snapToLines = false;
    cue.line = this.topPosition
      ? TrackManager.EDGE_GAP_PCT
      : 100 - TrackManager.EDGE_GAP_PCT;
  }

  /**
   * Return or create the injected English text track.
   *
   * @returns Extension-owned text track.
   */
  ensureTrack(): TextTrack {
    if (this.track) return this.track;
    for (const t of Array.from(this.video.textTracks)) {
      if (t.label === LABEL) {
        this.track = t;
        this.indexExistingCues(t);
        return t;
      }
    }
    const track = this.video.addTextTrack("subtitles", LABEL, "en");
    this.video.setAttribute(MARK, "1");
    this.track = track;
    this.indexExistingCues(track);
    return track;
  }

  /**
   * Index cues already attached to the English track.
   *
   * @param track - Track to inspect.
   */
  private indexExistingCues(track: TextTrack): void {
    const cues = track.cues;
    if (!cues) return;
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      if (!(cue instanceof VTTCue)) continue;
      this.addCueKey(nativeCueKey(cue), cue);
    }
  }

  /**
   * Add deduplicated translated cues to the native text track.
   *
   * @param cues - Translated cues to append.
   */
  addCues(cues: Cue[]): void {
    const track = this.ensureTrack();
    for (const c of cues) {
      const key = cueKey(c);
      if (this.hasCueKey(key)) continue;
      try {
        const vtt = new VTTCue(c.start, c.end, c.text);
        vtt.id = c.id ?? "";
        this.applyCueSettings(vtt, c.settings);
        this.positionCue(vtt);
        track.addCue(vtt);
        this.addCueKey(key, vtt);
      } catch (err) {
        console.warn("[drtv-en/content] addCue failed", err, c);
      }
    }
  }

  /**
   * Copy WebVTT cue settings onto a native VTTCue.
   *
   * @param cue - Native cue to configure.
   * @param settings - Optional source cue settings.
   */
  private applyCueSettings(cue: VTTCue, settings: CueSettings | undefined): void {
    if (!settings) return;
    if (settings.vertical) cue.vertical = settings.vertical;
    if (settings.line) {
      cue.line = settings.line.value;
      cue.snapToLines = settings.line.snapToLines;
      if (settings.line.align) cue.lineAlign = settings.line.align;
    }
    if (settings.position) {
      cue.position = settings.position.value;
      if (settings.position.align) {
        cue.positionAlign = settings.position.align;
      }
    }
    if (settings.size !== undefined) cue.size = settings.size;
    if (settings.align) cue.align = settings.align;
  }

  /** Remove every cue owned by the English text track. */
  clear(): void {
    this.existingCueKeys.clear();
    if (!this.track) return;
    const cues = this.track.cues;
    if (!cues) return;
    for (let i = cues.length - 1; i >= 0; i--) {
      const cue = cues[i];
      if (cue) this.track.removeCue(cue);
    }
  }

  private hasCueKey(key: CueKey): boolean {
    return (this.existingCueKeys.get(hashCueKey(key)) ?? []).some((candidate) =>
      sameCueKey(nativeCueKey(candidate), key)
    );
  }

  private addCueKey(key: CueKey, cue: VTTCue): void {
    const hash = hashCueKey(key);
    const bucket = this.existingCueKeys.get(hash);
    if (bucket) bucket.push(cue);
    else this.existingCueKeys.set(hash, [cue]);
  }

  /**
   * Show or hide the injected English track.
   *
   * @param mode - Current subtitle mode.
   */
  applyMode(mode: SubMode): void {
    // We only control our injected English track. DR's Danish subs are
    // rendered through their player's own DOM (confirmed in initial
    // Firefox testing: flipping `video.textTracks[i].mode` from outside
    // does nothing visible) — toggling those is left to DR's own
    // subtitle button, which the menu drives via a synthetic click.
    const track = this.ensureTrack();
    track.mode = mode === "english" ? "showing" : "hidden";
  }
}
