import { expect } from 'chai';
import 'mocha';
import { SingleFlight } from '../src/single-flight.js';

describe('SingleFlight', () => {
  let flights: SingleFlight<string>;
  let settle: Map<string, () => void>;

  beforeEach(() => {
    flights = new SingleFlight();
    settle = new Map();
  });

  /** Starts a computation that ends when settle.get(name) is called, and answers whether it was still the newest then. */
  const start = (key: string, reading: string, name: string): Promise<string> =>
    flights.start(key, reading, async (newest) => {
      await new Promise<void>((resolve) => settle.set(name, resolve));
      return `${name} ${newest() ? 'newest' : 'replaced'}`;
    });

  it('is joined only from the same key and reading', () => {
    const done = start('k', 'v1', 'a');
    expect([flights.running('k', 'v1') === done, flights.running('k', 'v2'), flights.running('other', 'v1')]).to.deep.eq([true, undefined, undefined]);
  });

  it('tells an older computation that it was replaced, and keeps the newer one when the older settles', async () => {
    const older = start('k', 'v1', 'older');
    const newer = start('k', 'v2', 'newer');
    settle.get('older')?.();
    expect([await older, flights.running('k', 'v1'), flights.running('k', 'v2') === newer]).to.deep.eq(['older replaced', undefined, true]);
    settle.get('newer')?.();
    expect(await newer).to.eq('newer newest');
  });

  it('forgets a computation once it settled, also a failed one', async () => {
    const done = start('k', 'v1', 'a');
    settle.get('a')?.();
    await done;
    await flights.start('failing', 'v1', () => Promise.reject(new Error('down'))).catch(() => undefined);
    expect([flights.running('k', 'v1'), flights.running('failing', 'v1')]).to.deep.eq([undefined, undefined]);
  });
});
