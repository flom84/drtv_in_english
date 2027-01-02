// Gate playback on translation progress.
//
// Source of truth: the schedule of source cue start times (sent by the
// background once the Danish VTT has been parsed). Each batch of
// translated cues marks its source cues "ready". On each check we
// compute the frontier *dynamically* — the smallest un-ready cue at or
// ahead of the current playhead. That way a seek forward doesn't make
// us wait on stale cues from earlier in the episode.
//
// Pauses we initiate are tagged so manual user pauses aren't fought:
// if the user pauses while we're buffered, we don't auto-resume when
// the frontier moves; if the user resumes during a buffer, we'll
// re-pause on the next timeupdate.

// Pause when the next un-ready cue is within this much of the playhead.
const LOOKAHEAD_S = 0.5;

// Hysteresis: once we've paused, don't resume until at least this much
// translated runway is available ahead. Grows exponentially each time
// we re-enter buffer state shortly after resuming — so a slow run
// settles into a few long pauses rather than constant stutter.
const RUNWAY_BASE_S = 2;
const RUNWAY_MAX_S = 30;
// If we manage to play for this long after resuming, the streak resets.
const RUNWAY_STREAK_RESET_MS = 15_000;

/**
 * Gates media playback until translated subtitle cues provide enough runway.
 *
 * The guard distinguishes pauses it starts from pauses initiated by the
 * viewer and can increase its resume threshold after repeated buffer states.
 */
export class BufferGuard {
  private video: HTMLVideoElement;
  private onStatus: (msg: string | null) => void;
  private starts: number[] = [];
  private startIndices = new Map<number, number[]>();
  private ready = new Uint8Array();
  private nextPending = new Int32Array();
  private active = false;
  private autoPaused = false;
  private userPaused = false;
  private requiredRunwayS = RUNWAY_BASE_S;
  private lastResumeAt = 0;

  /**
   * Attach buffering and manual playback tracking to a video element.
   *
   * @param video - Media element whose playback is guarded.
   * @param onStatus - Callback for buffer status or null to clear it.
   */
  constructor(video: HTMLVideoElement, onStatus: (msg: string | null) => void) {
    this.video = video;
    this.onStatus = onStatus;
    video.addEventListener("timeupdate", this.check);
    video.addEventListener("seeking", this.check);
    video.addEventListener("pause", this.onPause);
    video.addEventListener("play", this.onPlay);
  }

  /**
   * Replace the cue start schedule and reset translation readiness.
   *
   * @param starts - Source cue start times in seconds.
   */
  setSchedule(starts: number[]): void {
    this.starts = starts;
    this.startIndices.clear();
    for (let i = 0; i < starts.length; i++) {
      const key = Math.round(starts[i]! * 1000);
      const indices = this.startIndices.get(key);
      if (indices) indices.push(i);
      else this.startIndices.set(key, [i]);
    }
    this.ready = new Uint8Array(starts.length);
    this.nextPending = Int32Array.from(
      { length: starts.length + 1 },
      (_, index) => index
    );
    this.check();
  }

  /**
   * Pause immediately while waiting for the first cue schedule.
   *
   * Records whether the viewer had already paused so automatic resume does
   * not override a manual pause.
   */
  beginGate(): void {
    this.active = true;
    this.userPaused = this.video.paused;
    this.autoPaused = true;
    this.requiredRunwayS = RUNWAY_BASE_S;
    if (!this.video.paused) this.video.pause();
    this.onStatus("Preparing English subtitles…");
  }

  /**
   * Mark matching source cues as translated.
   *
   * @param cueStarts - Start times of translated source cues, in seconds.
   */
  markReady(cueStarts: number[]): void {
    for (const t of cueStarts) {
      const key = Math.round(t * 1000);
      for (let offset = -1; offset <= 1; offset++) {
        for (const idx of this.startIndices.get(key + offset) ?? []) {
          if (Math.abs(this.starts[idx]! - t) < 0.001) {
            if (!this.ready[idx]) {
              this.ready[idx] = 1;
              this.nextPending[idx] = this.findPending(idx + 1);
            }
          }
        }
      }
    }
    this.check();
  }

  /**
   * Clear cue state and resume after an automatic pause.
   *
   * Existing manual pauses remain paused.
   */
  reset(): void {
    this.starts = [];
    this.startIndices.clear();
    this.ready = new Uint8Array();
    this.nextPending = new Int32Array();
    if (this.autoPaused) this.resume();
    this.onStatus(null);
  }

  /**
   * Enable buffering checks and evaluate the current playhead immediately.
   */
  enable(): void {
    this.active = true;
    this.check();
  }

  /**
   * Disable buffering checks and resume after an automatic pause.
   */
  disable(): void {
    this.active = false;
    if (this.autoPaused) this.resume();
    this.onStatus(null);
  }

  /**
   * Stop guarding and leave the current status message unchanged.
   *
   * Removes media event listeners while retaining any status already shown.
   */
  stop(): void {
    this.active = false;
    this.video.removeEventListener("timeupdate", this.check);
    this.video.removeEventListener("seeking", this.check);
    this.video.removeEventListener("pause", this.onPause);
    this.video.removeEventListener("play", this.onPlay);
  }

  /**
   * Remove all media event listeners owned by this guard.
   */
  destroy(): void {
    this.video.removeEventListener("timeupdate", this.check);
    this.video.removeEventListener("seeking", this.check);
    this.video.removeEventListener("pause", this.onPause);
    this.video.removeEventListener("play", this.onPlay);
  }

  /**
   * Evaluate playback readiness and pause or resume as required.
   */
  private check = (): void => {
    if (!this.active) return;
    if (this.starts.length === 0) {
      // No schedule yet but we may already be gating (beginGate). Keep
      // the overlay alive so it doesn't blank out between user-pick and
      // the first schedule event.
      if (this.autoPaused) {
        if (!this.video.paused) this.video.pause();
        this.onStatus(this.bufferLabel());
      }
      return;
    }
    const t = this.video.currentTime;
    // First un-ready cue at or ahead of the playhead. Cues behind the
    // playhead aren't needed right now — if the user scrolls back to
    // them, they'll be ready (or near-ready) thanks to background
    // re-prioritization.
    const frontier = this.frontierAhead(t);
    if (frontier === -1) {
      if (this.autoPaused) this.resume();
      this.onStatus(null);
      return;
    }
    const frontierTime = this.starts[frontier]!;
    const gap = frontierTime - t;
    // Is the very next cue the viewer will encounter already translated?
    // If not, the gap to the frontier is just untranslated dead air, not
    // runway — we mustn't let it count toward resuming.
    const nextIdx = this.firstAhead(t);
    const nextReady = nextIdx >= 0 && this.ready[nextIdx]!;

    if (this.autoPaused) {
      // Hysteresis: only resume once we have an actually-translated
      // runway — the next cue must be ready and we need at least
      // requiredRunwayS before hitting an un-ready wall.
      if (nextReady && gap >= this.requiredRunwayS) {
        this.resume();
        this.onStatus(null);
      } else {
        this.onStatus(this.bufferLabel());
      }
      return;
    }

    if (!nextReady || gap < LOOKAHEAD_S) {
      // Entering buffer state. If we re-entered shortly after the
      // last resume, ramp the runway requirement up.
      if (
        this.lastResumeAt > 0 &&
        Date.now() - this.lastResumeAt < RUNWAY_STREAK_RESET_MS
      ) {
        this.requiredRunwayS = Math.min(RUNWAY_MAX_S, this.requiredRunwayS * 2);
      } else {
        this.requiredRunwayS = RUNWAY_BASE_S;
      }
      this.onStatus(this.bufferLabel());
      if (!this.video.paused) {
        this.autoPaused = true;
        this.video.pause();
      }
    } else {
      this.onStatus(null);
    }
  };

  /**
   * Return the status label shown while English cues are buffering.
   *
   * @returns Buffering status text.
   */
  private bufferLabel(): string {
    return "Buffering English subtitles…";
  }

  /**
   * Find the first untranslated cue at or ahead of the playhead.
   *
   * @param t - Current playback time in seconds.
   * @returns Cue index, or -1 when all remaining cues are ready.
   */
  private frontierAhead(t: number): number {
    const index = this.lowerBound(t - 0.25);
    const pending = this.findPending(index);
    return pending < this.starts.length ? pending : -1;
  }

  /**
   * Find the first cue at or after a start-time threshold.
   *
   * @param threshold - Minimum cue start time.
   * @returns Cue index, or schedule length when none is ahead.
   */
  private lowerBound(threshold: number): number {
    let low = 0;
    let high = this.starts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.starts[mid]! < threshold) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /**
   * Find the first untranslated cue at or after an index.
   *
   * @param index - Minimum cue index.
   * @returns Pending cue index or the schedule-length sentinel.
   */
  private findPending(index: number): number {
    let root = index;
    while (this.nextPending[root] !== root) {
      root = this.nextPending[root]!;
    }
    let current = index;
    while (this.nextPending[current] !== current) {
      const next = this.nextPending[current]!;
      this.nextPending[current] = root;
      current = next;
    }
    return root;
  }

  /**
   * Find the first cue that may be encountered by the viewer.
   *
   * @param t - Current playback time in seconds.
   * @returns Cue index, or -1 when the playhead is past the schedule.
   */
  private firstAhead(t: number): number {
    const low = this.lowerBound(t - 0.25);
    return low < this.starts.length ? low : -1;
  }

  /**
   * Resume playback unless the viewer previously paused manually.
   *
   * Records the resume time for buffer-streak hysteresis. Rejected play calls
   * leave playback stopped for the viewer to retry.
   */
  private resume(): void {
    this.autoPaused = false;
    this.lastResumeAt = Date.now();
    if (this.userPaused) return;
    void this.video.play().catch(() => {
      // Playback can refuse if not in a user-gesture window — that's
      // acceptable; the user can hit play themselves.
    });
  }

  /**
   * Record manual pauses while excluding pauses started by this guard.
   */
  private onPause = (): void => {
    if (!this.autoPaused) this.userPaused = true;
  };

  /**
   * Clear manual-pause state and re-pause if a user resumes during gating.
   */
  private onPlay = (): void => {
    this.userPaused = false;
    // If the user clicked play while we're still gating (no runway yet),
    // immediately re-pause and re-assert the overlay. Without this they
    // can resume mid-translation and the player tries to play untranslated
    // territory.
    if (this.active && this.autoPaused) {
      // Defer so the play event finishes propagating before we pause.
      setTimeout(() => {
        if (this.autoPaused && !this.video.paused) {
          this.video.pause();
          this.onStatus(this.bufferLabel());
        }
      }, 0);
    }
  };
}
