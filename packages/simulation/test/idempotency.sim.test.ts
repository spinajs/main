import 'mocha';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect } from 'chai';
import { Injectable } from '@spinajs/di';
import { IdempotencyKeyModel, IdempotencyStore, OrmIdempotencyStore, type IdempotencyClaim, type IdempotencyClaimOptions } from '@spinajs/idempotency';
import { runSuite } from '../src/index.js';
import { idempotencySuite } from '../suites/idempotency.sim.js';

/** Takes a running claim over before its lease ends: it ends every running lease of the key, then claims. */
@Injectable(IdempotencyStore)
class LiveTakeoverStore extends OrmIdempotencyStore {
  protected override async take(key: string, opts: IdempotencyClaimOptions): Promise<IdempotencyClaim> {
    await IdempotencyKeyModel.update({ LeaseUntil: opts.now - 1 }).where('Key', key).where('State', 'running');
    return super.take(key, opts);
  }
}

describe('idempotency suite', function () {
  this.timeout(0);

  it('reaches idempotency.after-claim and survives a crash there', async () => {
    const report = await runSuite(idempotencySuite({ faults: [{ point: 'idempotency.after-claim', when: { nth: 1 }, effect: 'crash' }] }), 3, 80);
    expect(report.failure).to.equal(undefined);
    expect(report.faults.map((h) => h.point)).to.deep.equal(['idempotency.after-claim']);
  });

  it('catches work that runs outside a claim', async () => {
    const report = await runSuite(idempotencySuite({ bypass: true, faults: [] }), 3, 80);
    expect(report.failure?.invariant).to.be.oneOf(['one-execution-per-claim', 'stored-reply-has-one-effect-under-the-final-claim']);
  });

  it('catches a claim taken over while its lease is live', async () => {
    const report = await runSuite(idempotencySuite({ store: LiveTakeoverStore.name, faults: [] }), 3, 80);
    // a failing seed keeps its database folder for a replay; this failure is expected
    if (report.databaseFile) rmSync(dirname(report.databaseFile), { recursive: true, force: true });
    expect(report.failure?.invariant).to.equal('no-claim-starts-while-another-is-live');
  });
});
