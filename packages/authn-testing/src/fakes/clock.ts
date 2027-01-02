import FakeTimers from '@sinonjs/fake-timers';
import type { AuthnContext } from '@spinajs/authn/contracts';
import { ManualClock } from '@spinajs/util';

const DEFAULT_IP = '192.0.2.10';

/** Moves `Date` only; timers, `performance.now()` and `process.hrtime` stay real. */
export class FakeClock extends ManualClock {
  private timers: { setSystemTime(now: Date): void; uninstall(): void } | null = null;

  /** Starts at the current whole second by default. */
  constructor(start: Date = new Date(Math.floor(Date.now() / 1000) * 1000)) {
    super(start);
  }

  get installed(): boolean {
    return this.timers !== null;
  }

  override advance(ms: number): this {
    super.advance(ms);
    this.timers?.setSystemTime(this.now());
    return this;
  }

  override set(at: Date): this {
    super.set(at);
    this.timers?.setSystemTime(at);
    return this;
  }

  install(): void {
    if (this.timers) {
      return;
    }
    this.timers = FakeTimers.withGlobal(globalThis).install({ now: this.now(), toFake: ['Date'], shouldAdvanceTime: false });
  }

  uninstall(): void {
    this.timers?.uninstall();
    this.timers = null;
  }

  ctx(over?: Partial<AuthnContext>): AuthnContext {
    return { now: this.now(), ip: DEFAULT_IP, userAgent: 'authn-testing', purpose: 'login', ...over };
  }
}
