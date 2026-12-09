import 'mocha';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect } from 'chai';
import { Injectable } from '@spinajs/di';
import { IdempotencyKeyModel, IdempotencyStore, OrmIdempotencyStore, type IdempotencyClaim, type IdempotencyClaimOptions } from '@spinajs/idempotency';
import { runSuite, type FaultRule } from '../src/index.js';
import { idempotencySuite } from '../suites/idempotency.sim.js';
import { keepNoFailingDatabases } from './support/keep-no-databases.js';

/** Takes a running claim over before its lease ends: it ends every running lease of the key, then claims. */
@Injectable(IdempotencyStore)
class LiveTakeoverStore extends OrmIdempotencyStore {
  protected override async take(key: string, opts: IdempotencyClaimOptions): Promise<IdempotencyClaim> {
    await IdempotencyKeyModel.update({ LeaseUntil: opts.now - 1 }).where('Key', key).where('State', 'running');
    return super.take(key, opts);
  }
}

/** Releases whatever claim on the key is running, not only its own: a stale caller frees another caller's claim. */
@Injectable(IdempotencyStore)
class ReleaseAnyStore extends OrmIdempotencyStore {
  public override async release(key: string): Promise<void> {
    await IdempotencyKeyModel.destroy().where('Key', key).where('State', 'running');
  }
}

describe('idempotency suite', function () {
  this.timeout(0);
  keepNoFailingDatabases();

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

  it('reaches idempotency.handler-after-effect, releases the claim and goes on', async () => {
    const report = await runSuite(idempotencySuite({ faults: [{ point: 'idempotency.handler-after-effect', when: { nth: 1 }, effect: 'fail' }] }), 3, 80);
    expect(report.failure).to.equal(undefined);
    expect(report.faults.map((h) => h.point)).to.deep.equal(['idempotency.handler-after-effect']);
  });

  // every handler fails after its effect, so every claim is released; seed 1 holds a release by a caller whose claim was taken over
  const RELEASE_FAULTS: FaultRule[] = [{ point: 'idempotency.handler-after-effect', when: 'always', effect: 'fail' }];

  it('keeps one claim at a time when every handler fails and releases its own claim', async () => {
    const report = await runSuite(idempotencySuite({ faults: RELEASE_FAULTS }), 1, 80);
    expect(report.failure).to.equal(undefined);
  });

  it('catches a release that frees the claim of another caller', async () => {
    const report = await runSuite(idempotencySuite({ store: ReleaseAnyStore.name, faults: RELEASE_FAULTS }), 1, 80);
    if (report.databaseFile) rmSync(dirname(report.databaseFile), { recursive: true, force: true });
    expect(report.failure?.invariant).to.equal('no-claim-starts-while-another-is-live');
  });
});
