import 'mocha';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from 'chai';
import { runSuite, summaryLine } from '../src/index.js';
import { SUITES } from '../suites/index.js';

// smoke only: the `simulation` CI job is the seed gate; SIM_SEEDS raises it locally. A workflow seed takes 50-460 s.
const SMOKE_SEEDS: ReadonlyMap<string, number> = new Map([['workflow', 1]]);
const seedsOf = (name: string): number => Number(process.env.SIM_SEEDS ?? SMOKE_SEEDS.get(name) ?? 3);

for (const [name, load] of Object.entries(SUITES)) {
  describe(`simulation suite ${name}`, function () {
    this.timeout(0);

    it(`passes seeds 1..${seedsOf(name)}`, async () => {
      const suite = await load();
      expect(suite.name).to.equal(name);
      const failures: string[] = [];
      for (let seed = 1; seed <= seedsOf(name); seed++) {
        const report = await runSuite(suite, seed);
        if (report.failure) failures.push(summaryLine(name, report));
      }
      expect(failures).to.deep.equal([]);
    });

    it('replays a seed identically', async () => {
      const suite = await load();
      const first = await runSuite(suite, 7, 120);
      const second = await runSuite(suite, 7, 120);
      expect(second.faults).to.deep.equal(first.faults);
      expect(second.trace).to.deep.equal(first.trace);
    });
  });
}

describe('simulation suite registry', () => {
  it('registers every suites/*.sim.ts file under its name', () => {
    const dir = fileURLToPath(new URL('../suites/', import.meta.url));
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sim.ts'))
      .map((f) => f.slice(0, -'.sim.ts'.length))
      .sort();
    expect(Object.keys(SUITES).sort()).to.deep.equal(files);
  });
});
