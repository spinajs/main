import { FakeClock } from '@spinajs/authn-testing';

/**
 * A clock that stands still in every test of the suite that calls this, until the test moves it. Call it before the
 * suite's own hooks: Date is real again when the app stops.
 */
export function stoppedClock(): FakeClock {
  const clock = new FakeClock();
  beforeEach(() => {
    clock.set(new Date());
    clock.install();
  });
  afterEach(() => clock.uninstall());
  return clock;
}
