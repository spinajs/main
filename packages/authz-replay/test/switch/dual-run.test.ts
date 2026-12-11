import { expect } from 'chai';
import 'mocha';

import { ChangeLog, resourceKey } from '@spinajs/authz';
import type { ReplayReport, ReplayTreeNode } from '@spinajs/authz';
import { CHANGE_LOG_TABLE, DbChangeLog, pruneChangeLog } from '@spinajs/authz-orm/changelog';
import { DbDecisionReplay } from '@spinajs/authz-orm/replay';
import { attributeChangeKey, scopeAttributeId } from '@spinajs/authz-orm/scope-attributes';
import { replayAgreement, replayAgreementRuns, testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';

import { E2E_DIALECTS, withPostgres } from '../../../authz-testing/test/e2e/support/stack.js';
import { AuthzDecisionReplay } from '../../src/index.js';
import { SWITCH_CASES } from './cases.js';
import type { CaseRun, Leaf } from './cases.js';
import { TRAIL, TrailStack, replayRacing } from './stack.js';
import type { StackHooks } from './stack.js';

// The lane-L half of the dual run (architecture plan 11.1): lane L's DbDecisionReplay against the trail's
// AuthzDecisionReplay, on one database where the stores write both histories.

const INSTANT = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g;
const SEQ = /\bseq \d+/g;
const LANE_L_COLUMN = /^([^:#/]+):([^#]+)#[^#]+$/;
const RETENTION_DAYS = 400;
const tally = { equal: 0 };
const laneLRace: { write: (() => Promise<void>) | undefined } = { write: undefined };
let readKeys: ReadonlyMap<string, string> = new Map();
let tables: ReadonlyMap<string, string> = new Map();

/** Lane L's changelog with one write made before its first head read, as the trail's racing reader makes it. */
class RacingChangeLog extends DbChangeLog {
  override async latest(...args: Parameters<DbChangeLog['latest']>): Promise<Awaited<ReturnType<DbChangeLog['latest']>>> {
    const write = laneLRace.write;
    laneLRace.write = undefined;
    if (write !== undefined) await write();
    return super.latest(...args);
  }
}

const LANE_L: StackHooks = {
  clean: async (stack) => {
    tables = stack.tableTypes();
    await stack.harness.db().raw(`DELETE FROM ${CHANGE_LOG_TABLE}`, [], stack.kind);
  },
  window: (w) => testHost.config().set(['authz', 'replay'], w),
  prune: async (now) => void (await pruneChangeLog(RETENTION_DAYS, now)),
  dispose: () => testHost.config().unset(['authz', 'replay']),
};

/** Both keys of a captured leaf, named alike: lane L keys its reads by the changelog hash, the trail by the row id. */
function keysOf(leaves: readonly Leaf[]): ReadonlyMap<string, string> {
  return new Map(
    leaves.flatMap(({ scope, path }) => {
      const name = `${resourceKey(scope)}#${path}`;
      return [
        [attributeChangeKey(scope, path), name],
        [scopeAttributeId(scope.type, scope.id ?? '', path), name],
      ] as const;
    }),
  );
}

/** A column read's object: lane L keys it `<type>:<id>#<relation>`, the trail `<table>/<row id>` (RP03C-D1). */
function objectOf(key: string): string | undefined {
  const laneL = LANE_L_COLUMN.exec(key);
  if (laneL !== null) return `${laneL[1]}:${laneL[2]}`;
  const slash = key.indexOf('/');
  const type = slash < 0 ? undefined : tables.get(key.slice(0, slash));
  return type === undefined ? undefined : `${type}:${key.slice(slash + 1)}`;
}

const nameOf = (column: boolean, key: string): string => readKeys.get(key) ?? (column ? objectOf(key) : undefined) ?? key;
const masked = (text: string): string => text.replace(INSTANT, '<instant>').replace(SEQ, 'seq <n>');
const renamed = (text: string, key: string, name: string): string => masked(text.split(key).join(name));
/**
 * A gap's label is the '; '-joined reasons of its gap reads (TupleSourceGap), normalised as those reads' reasons are.
 * A label with a part that is no gap read's reason stays raw, so the comparison stays strict for it.
 */
function gapLabels(node: ReplayTreeNode, reasons: ReadonlyMap<string, string>): ReplayTreeNode {
  const parts = node.source === 'gap' ? node.label.split('; ') : [];
  const derived = parts.length > 0 && parts.every((p) => reasons.has(p));
  return {
    ...node,
    ...(derived ? { label: parts.map((p) => reasons.get(p) ?? p).join('; ') } : {}),
    children: node.children.map((c) => gapLabels(c, reasons)),
  };
}

/**
 * A report as both stacks must give it. Left out by construction: a read's seq (two tables), the count of changes
 * scanned (a replaced leaf is one changelog put and two trail events) and the duration. Instants and seqs inside
 * reasons are masked: each history starts its coverage and numbers its changes itself. Attribute and column keys
 * are named by what they key, since the two stacks hash or place them differently. A column read's origin is kept as
 * gap or known: row history answers `history` for any later change of the row, lane L only for one of that column.
 */
function comparable(report: ReplayReport | undefined) {
  if (report === undefined) return undefined;
  const { changes: _changes, durationMs: _durationMs, ...limits } = report.limits;
  const reasons = new Map(
    report.reads.flatMap((r) => (r.origin === 'gap' && r.reason !== undefined ? [[r.reason, renamed(r.reason, r.key, nameOf(r.kind === 'column', r.key))] as const] : [])),
  );
  const reads = report.reads.map(({ seq: _seq, ...read }) => {
    const key = nameOf(read.kind === 'column', read.key);
    const origin = read.kind === 'column' && read.origin !== 'gap' ? 'known' : read.origin;
    return { ...read, key, origin, ...(read.reason === undefined ? {} : { reason: renamed(read.reason, read.key, key) }) };
  });
  const missing = report.missing.map((m) => {
    if (m.key === undefined) return { ...m, reason: masked(m.reason) };
    const key = nameOf(m.input.startsWith('column'), m.key);
    return { ...m, key, reason: renamed(m.reason, m.key, key) };
  });
  return { ...report, limits, missing, tree: report.tree === null ? null : gapLabels(report.tree, reasons), reads: reads.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
}

async function bothStacks(id: string): Promise<ReplayReport | undefined> {
  const trail = await new AuthzDecisionReplay().replay(id);
  const laneL = await new DbDecisionReplay().replay(id);
  expect(comparable(trail), `decision ${id}: the trail's report (actual) against lane L's (expected)`).to.deep.equal(comparable(laneL));
  tally.equal++;
  return trail;
}

/** The trail first, lane L second; with a race, each makes it once inside its own replay. */
async function replayBoth(stack: TrailStack, run: CaseRun): Promise<ReplayReport | undefined> {
  readKeys = keysOf(run.leaves ?? []);
  if (run.race === undefined) return replayRacing(stack, run.id);
  laneLRace.write = run.race;
  DI.register(RacingChangeLog).as(ChangeLog);
  DI.RootContainer.uncache(ChangeLog);
  try {
    return await replayRacing(stack, run.id, run.race);
  } finally {
    laneLRace.write = undefined;
    DI.RootContainer.Registry.unregister(RacingChangeLog);
    DI.RootContainer.uncache(ChangeLog);
  }
}

after(() => void process.stdout.write(`      dual run: ${tally.equal} report pairs equal\n`));

for (const kind of E2E_DIALECTS) {
  describe(`dual run (P4), ${kind}: lane L and the trail replay the engine's decisions alike`, function () {
    this.timeout(1_800_000);
    const stack = new TrailStack(kind, bothStacks, LANE_L);

    before(async function () {
      await withPostgres(this, kind);
      await stack.before();
    });
    after(() => stack.after());

    for (const captureInputs of [false, true]) {
      it(`${captureInputs ? 'with' : 'without'} captured inputs`, async () => {
        readKeys = new Map();
        stack.seen = { allow: 0, assignment: 0, tuple: 0, column: 0 };
        const compared = tally.equal;
        await replayAgreement({ fixture: stack, captureInputs });
        // Every scenario logs at least one decision and each is one compared pair: a run that compared none proved nothing.
        // A rerun from a shrink path starts inside the run list, so it has no such bound.
        expect(tally.equal - compared, 'report pairs compared').to.be.at.least(process.env.AUTHZ_REPLAY_AGREEMENT_PATH ? 1 : replayAgreementRuns());
        if (replayAgreementRuns() >= 50) expect(Object.values(stack.seen).every((n) => n > 0), JSON.stringify(stack.seen)).to.equal(true);
      });
    }
  });

  for (const c of SWITCH_CASES) {
    describe(`dual run, ${kind}: ${c.name}`, function () {
      this.timeout(120_000);
      const stack = new TrailStack(kind, bothStacks, LANE_L);

      before(async function () {
        await withPostgres(this, kind);
        await stack.before();
      });
      after(() => stack.after());

      it('lane L and the trail answer alike, as the case expects', async () => {
        const compared = tally.equal;
        const run = await c.run(stack);
        const report = await replayBoth(stack, run);
        if (report === undefined) throw new Error(`no record ${run.id}`);
        expect(tally.equal - compared, 'report pairs compared').to.equal(1);
        c.check(report);
      });
    });
  }

  // The comparison must be able to fail, and each replay must answer from its own history. With one history emptied
  // behind the stores, that stack no longer knows the grant that was revoked after the decision; the other still does.
  for (const emptied of [CHANGE_LOG_TABLE, TRAIL.table]) {
    describe(`dual run, ${kind}: with ${emptied} emptied the two reports differ`, function () {
      this.timeout(120_000);
      const stack = new TrailStack(kind, (id) => new AuthzDecisionReplay().replay(id), LANE_L);

      before(async function () {
        await withPostgres(this, kind);
        await stack.before();
      });
      after(() => stack.after());

      it('only the stack whose history is whole stays faithful', async () => {
        const revoked = SWITCH_CASES.find((c) => c.name.startsWith('a tuple, an assignment'));
        if (revoked === undefined) throw new Error('the case with a grant revoked after the decision is gone');
        const run = await revoked.run(stack);
        await stack.harness.db().raw(`DELETE FROM ${emptied}`, [], kind);
        const trail = await new AuthzDecisionReplay().replay(run.id);
        const laneL = await new DbDecisionReplay().replay(run.id);
        expect(comparable(trail), 'a comparison that cannot tell these two apart compares nothing').to.not.deep.equal(comparable(laneL));
        expect([trail?.replay === 'faithful', laneL?.replay === 'faithful']).to.deep.equal([emptied === CHANGE_LOG_TABLE, emptied === TRAIL.table]);
      });
    });
  }
}
