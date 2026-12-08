// Demo Mode movement simulator. Produces fixes along the current route (labelled source="demo").
// Real GPS is never replaced outside Demo Mode.
import { bearing, cumulative, LocalProjection, pointAlong, projectOnLine } from '../geo/geo';
import type { Fix, LonLat } from '../types';

export class DemoSimulator {
  private coords: LonLat[] = [];
  private cum: number[] = [0];
  private along = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private deviateFor = 0;
  private position: LonLat | null = null;
  speed: number;
  private intervalMs: number;
  private now: () => number;

  constructor(
    private onFix: (f: Fix) => void,
    opts: { speed?: number; intervalMs?: number; now?: () => number } = {},
  ) {
    this.speed = opts.speed ?? 1.4;
    this.intervalMs = opts.intervalMs ?? 1000;
    this.now = opts.now ?? (() => Date.now());
  }

  get running() {
    return this.timer != null;
  }

  get current(): LonLat | null {
    return this.position;
  }

  /** Follow a (new) route; continues from the closest point to the current position. */
  setRoute(coords: LonLat[]) {
    this.coords = coords;
    this.cum = cumulative(coords);
    this.along = this.position ? projectOnLine(coords, this.position, this.cum).along : 0;
    this.deviateFor = 0;
  }

  teleport(p: LonLat) {
    this.position = p;
    this.emit(p, 0, null);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(this.intervalMs / 1000), this.intervalMs);
  }

  pause() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  stop() {
    this.pause();
    this.coords = [];
  }

  /** Walk sideways off the route for a few seconds to demonstrate deviation handling. */
  deviate(seconds = 8) {
    this.deviateFor = seconds;
  }

  tick(dt: number) {
    if (this.coords.length < 2) return;
    const total = this.cum[this.cum.length - 1];
    if (this.along >= total) {
      this.pause();
      return;
    }
    this.along = Math.min(total, this.along + this.speed * dt);
    let p = pointAlong(this.coords, this.along, this.cum);
    const ahead = pointAlong(this.coords, Math.min(total, this.along + 3), this.cum);
    const heading = bearing(p, ahead);
    if (this.deviateFor > 0) {
      this.deviateFor -= dt;
      // Offset ~25 m to the right of the walking direction.
      const proj = new LocalProjection(p[0], p[1]);
      const rad = ((heading + 90) * Math.PI) / 180;
      p = proj.toLonLat(Math.sin(rad) * 25, Math.cos(rad) * 25);
    }
    this.position = p;
    this.emit(p, this.speed, heading);
  }

  private emit(p: LonLat, speed: number, heading: number | null) {
    this.onFix({ lon: p[0], lat: p[1], accuracy: 4, heading, speed, timestamp: this.now(), source: 'demo' });
  }

  remaining(): number {
    return Math.max(0, this.cum[this.cum.length - 1] - this.along);
  }

  get progress(): number {
    return this.along;
  }
}
