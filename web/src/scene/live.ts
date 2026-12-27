// Mutable state shared by the frame loop. Kept out of React so that a frame never re-renders the tree.
class PourClock {
  t = -1;
  duration = 0;
  playing = false;
  start(duration: number) {
    this.t = 0;
    this.duration = duration;
    this.playing = true;
    wake();
  }
  reset() {
    this.t = -1;
    this.duration = 0;
    this.playing = false;
    wake();
  }
  skip() {
    if (this.t >= 0) this.t = this.duration + 3;
    this.playing = false;
    wake();
  }
  toggle() {
    if (this.t >= 0 && this.t < this.duration) this.playing = !this.playing;
    wake();
  }
  seek(t: number) {
    this.t = t;
    this.playing = false;
    wake();
  }
}
export const clock = new PourClock();

export const activity = { last: 0 };
/** Ask the frame loop to run at full rate for a moment. */
export function wake() {
  activity.last = typeof performance === 'undefined' ? 0 : performance.now();
}

/** Screen pixels the plates cover; the camera frames the hall in what is left. */
export const insets = { left: 0, right: 0, top: 0, bottom: 0 };
export const orbit = { azimuth: 0, zoom: 1, dragging: false };
/** Seconds since the current schema arrived; drives the crucibles rising. */
export const intro = { t: 0, scale: 1 };
export const resetIntro = (scale = 1) => {
  intro.t = 0;
  intro.scale = scale;
};
