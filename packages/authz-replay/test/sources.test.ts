import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { AuthzConfigError } from '@spinajs/authz';
import type { DecisionRecord } from '@spinajs/authz';
import { canonicalize, policyHash } from '@spinajs/authz-ir';
import { AuthzDecisionLogEntry, DECISION_LOG_TABLE, DbDecisionLog } from '@spinajs/authz-orm/audit';
import { recordPolicyVersion } from '@spinajs/authz-orm/changelog';
import { QueryMiddleware } from '@spinajs/orm';
import type { Orm, QueryBuilder } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { RecordingUnreadable } from '@spinajs/replay';
import { useTestApp } from '@spinajs/testing';

import { AUTHZ_POLICY_ARTIFACT, AuthzStateCoverage_2026_11_25_01_00_01, DecisionRecording, DecisionRecordingSource, PolicyArtifactSource } from '../src/index.js';
import { T, TEST_CONFIG, decisionOf, driverOf, irOf } from './support/db.js';

const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

describe('the recordings and artifacts of authz', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: TEST_CONFIG }));
  let orm: Orm;

  beforeEach(async () => {
    ({ orm } = await migrateTestDatabase(app().container));
  });

  async function write(record: DecisionRecord): Promise<string> {
    const errors: unknown[] = [];
    await new DbDecisionLog({ error: (e: unknown) => void errors.push(e) }).write([record]);
    expect(errors).to.deep.equal([]);
    return record.id;
  }

  it('creates the trail table on the authz connection, and history_coverage only where orm-history does not', async () => {
    const sqlite = driverOf(orm, 'sqlite');
    expect(await sqlite.schema().tableInfo('authz_state_history', sqlite.Options.Database)).to.not.equal(null);
    expect(await sqlite.schema().tableInfo('history_coverage', sqlite.Options.Database)).to.not.equal(null);
    const spare = driverOf(orm, 'spare');
    expect(await spare.schema().tableInfo('history_coverage', spare.Options.Database)).to.equal(null);
    await new AuthzStateCoverage_2026_11_25_01_00_01().up(spare);
    expect(await spare.schema().tableInfo('history_coverage', spare.Options.Database)).to.not.equal(null);
    // A connection that holds the table already (an application's own coverage migration) is left as it is.
    await new AuthzStateCoverage_2026_11_25_01_00_01().up(spare);
    // down leaves orm-history's table on the default connection alone
    await new AuthzStateCoverage_2026_11_25_01_00_01().down(sqlite);
    expect(await sqlite.schema().tableInfo('history_coverage', sqlite.Options.Database)).to.not.equal(null);
    await new AuthzStateCoverage_2026_11_25_01_00_01().down(spare);
    expect(await spare.schema().tableInfo('history_coverage', spare.Options.Database)).to.equal(null);
  });

  it('loads a logged decision as a recording of the authz domain, and nothing for an id it does not hold', async () => {
    const record = decisionOf({ durationMs: 7, loggedAt: new Date(T.getTime() + 3).toISOString() });
    const recording = await new DecisionRecordingSource().load(await write(record));
    expect(recording).to.deep.include({ id: record.id, domain: 'authz', at: new Date(T.getTime() + 3), now: T, durationMs: 7, outcome: 'allow', versions: { [AUTHZ_POLICY_ARTIFACT]: record.policyHash }, inputsHash: 'h' });
    if (!(recording?.payload instanceof DecisionRecording)) throw new Error('the payload is not a DecisionRecording');
    expect(recording.payload.record).to.deep.equal(record);
    expect(recording.payload.truncated).to.deep.equal([]);
    expect(await new DecisionRecordingSource().load('0190c5f0-0000-7000-8000-00000000ffff')).to.equal(undefined);
    const denied = await new DecisionRecordingSource().load(await write(decisionOf({ id: '0190c5f0-0000-7000-8000-000000000002', allowed: false })));
    expect(denied).to.deep.include({ outcome: 'deny' });
    const cut = await new DecisionRecordingSource().load(await write(decisionOf({ id: '0190c5f0-0000-7000-8000-000000000003', principal: `user:${'x'.repeat(120)}` })));
    if (!(cut?.payload instanceof DecisionRecording)) throw new Error('the payload is not a DecisionRecording');
    expect(cut.payload.truncated).to.deep.equal(['principal']);
  });

  it('reports a logged row it cannot read back as unreadable, with the reader message', async () => {
    const id = await write(decisionOf());
    await AuthzDecisionLogEntry.update({ facts: '{not json' }).where('id', id);
    const err = await failure(new DecisionRecordingSource().load(id));
    expect(err).to.be.instanceOf(RecordingUnreadable).with.property('message', `authz_decision_log row ${id}: facts is not JSON`);
  });

  it('marks every read of the decision log as one on rows that record their tenant, the record and the row of one it cannot read back', async () => {
    const id = await write(decisionOf());
    await AuthzDecisionLogEntry.update({ facts: '{not json' }).where('id', id);
    const seen: string[] = [];
    class MarkRecorder extends QueryMiddleware {
      afterQueryCreation(): void {}
      beforeQueryExecution(query: QueryBuilder): void {
        if (query.Table === DECISION_LOG_TABLE) seen.push(`${query.Context.scopedBy ?? '-'}/${query.Context.unconfined ?? '-'}`);
      }
      afterQueryExecution(): void {}
    }
    const container = app().container;
    container.register(MarkRecorder).as(QueryMiddleware);
    container.uncache(Array.ofType(QueryMiddleware));
    try {
      expect(await failure(new DecisionRecordingSource().load(id))).to.be.instanceOf(RecordingUnreadable);
      // An id that is no string fails readDecisionRecord before its read, and reaches the row read alone.
      expect(await failure(new DecisionRecordingSource().load(42 as unknown as string))).to.be.instanceOf(AuthzConfigError);
    } finally {
      container.unregister(MarkRecorder);
      container.uncache(MarkRecorder);
      container.uncache(Array.ofType(QueryMiddleware));
    }
    expect(seen).to.deep.equal(['tenant/-', 'tenant/-', 'tenant/-']);
  });

  it('loads the policy IR stored under its hash, and nothing for any other hash', async () => {
    const ir = irOf();
    await recordPolicyVersion(policyHash(ir), canonicalize(ir));
    const artifacts = new PolicyArtifactSource();
    expect(artifacts.kind).to.equal('authz-policy');
    expect(await artifacts.load(policyHash(ir))).to.equal(canonicalize(ir));
    expect(await artifacts.load('f'.repeat(64))).to.equal(undefined);
    expect(await artifacts.load('unknown')).to.equal(undefined);
  });
});

// Above, every authz alias names the default connection, where a migration on the wrong connection still lands.
describe('the authz-state migrations on an authz connection that is not the default one', function () {
  this.timeout(60_000);
  const app = useTestApp(() => ({ config: { ...TEST_CONFIG, db: { ...TEST_CONFIG.db, Aliases: { authz: 'spare', 'authz-audit': 'sqlite' } } } }));

  it('creates the trail table and history_coverage on the authz connection, and the trail table nowhere else', async () => {
    const { orm } = await migrateTestDatabase(app().container);
    const spare = driverOf(orm, 'spare');
    const sqlite = driverOf(orm, 'sqlite');
    expect(await spare.schema().tableInfo('authz_state_history', spare.Options.Database)).to.not.equal(null);
    expect(await spare.schema().tableInfo('history_coverage', spare.Options.Database)).to.not.equal(null);
    expect(await sqlite.schema().tableInfo('authz_state_history', sqlite.Options.Database)).to.equal(null);
  });
});
