import { expect } from 'chai';
import 'mocha';
import { DecisionReplay, DecisionReplayBusy, ReplayInTransaction } from '@spinajs/authz';
import type { ReplayOptions, ReplayReport } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { OrmMigrationGuard } from '@spinajs/orm';

import { AuthzReplayCommand } from '../../src/cli/commands/replay.js';

const ID = '019a8e2c-6c1e-7a51-9f3e-2b1c4d5e6f70';

const report = (over: Partial<ReplayReport> = {}): ReplayReport => ({
  decision: { id: ID, at: '2026-11-17T10:00:00.000Z', domain: 'root', principal: 'user:alice', permission: 'doc:read', resource: { type: 'doc', id: '1' }, allowed: true, cached: false, policyHash: 'a'.repeat(64), modelVersions: {}, inputsHash: 'h' },
  currentPolicy: true,
  replay: 'faithful',
  evidence: 'outcome',
  outcome: { recorded: 'allow', replayed: 'allow' },
  inputsHash: { recorded: 'h', replayed: null },
  missing: [],
  divergence: [],
  tree: { label: 'doc:1#doc:read', truth: 'allow', source: 'union', children: [{ label: 'doc:1#parent', truth: 'allow', source: 'stored', children: [] }] },
  reads: [{ kind: 'column', key: 'doc:1#parent', origin: 'history', seq: 7 }],
  limits: { changes: 3, maxChanges: 50000, keys: 1, durationMs: 4 },
  ...over,
});

class StubReplay extends DecisionReplay {
  public answers: Array<() => Promise<ReplayReport | undefined>> = [];
  public options: Array<ReplayOptions | undefined> = [];

  public async replay(_id: string, options?: ReplayOptions): Promise<ReplayReport | undefined> {
    this.options.push(options);
    return (this.answers.shift() ?? (async () => report()))();
  }
}

/** The command, its output kept in `lines`. */
class CapturedCommand extends AuthzReplayCommand {
  public readonly lines: string[] = [];

  protected override out(line = ''): void {
    this.lines.push(line);
  }

  protected override fail(message: string): void {
    this.lines.push(`FAIL ${message}`);
    process.exitCode = 1;
  }

  protected override warn(line: string): void {
    this.lines.push(`WARN ${line}`);
  }
}

/** The command without its ORM boot. */
class TestCommand extends CapturedCommand {
  protected override prepare(): Promise<void> {
    return Promise.resolve();
  }
}

describe('authz:replay', () => {
  let replay: StubReplay;
  let out: string[];

  beforeEach(() => {
    replay = new StubReplay();
    out = [];
  });
  afterEach(() => {
    process.exitCode = undefined;
  });

  const run = async (opts: Record<string, unknown> = {}, id = ID, busyWaitMs = 1000): Promise<void> => {
    const cmd = Object.assign(new TestCommand(), { Container: DI.RootContainer, Replay: replay, RetryMs: 1, BusyWaitMs: busyWaitMs });
    await cmd.execute(id, opts);
    out.push(...cmd.lines);
  };
  const failed = (text: string): boolean => out.some((l) => l.startsWith('FAIL') && l.includes(text));

  it('text: the verdict, the outcome, the evidence and the tree, indented', async () => {
    await run();
    expect(out[0]).to.equal('faithful (evidence: outcome)');
    expect(out).to.include(`decision ${ID} at 2026-11-17T10:00:00.000Z in root: user:alice doc:read doc:1`);
    expect(out).to.include('outcome recorded allow, replayed allow');
    expect(out).to.include('policy ' + 'a'.repeat(64) + ' (current); 3 changes scanned, 1 keys');
    expect(out).to.include('  doc:1#doc:read = allow (union)');
    expect(out).to.include('    doc:1#parent = allow (stored)');
    expect(process.exitCode).to.equal(undefined);
  });

  it('text: lists what is missing and what diverged', async () => {
    replay.answers.push(async () => report({ replay: 'unreplayable', evidence: undefined, missing: [{ input: 'column', key: 'column:doc', reason: 'the column history starts nowhere (not covered)' }], divergence: [{ part: 'outcome', recorded: 'allow', replayed: 'deny' }] }));
    await run({ failOn: 'never' });
    expect(out[0]).to.equal('unreplayable');
    expect(out).to.include('  column column:doc: the column history starts nowhere (not covered)');
    expect(out).to.include('  outcome: recorded allow, replayed deny');
  });

  it('json: prints the report as JSON, nothing else on stdout', async () => {
    await run({ format: 'json' });
    expect(JSON.parse(out.join('\n'))).to.deep.equal(report());
  });

  it('exits 1 when the verdict is at or past --fail-on (default divergent)', async () => {
    const cases: Array<[ReplayReport['replay'], string | undefined, number | undefined]> = [
      ['faithful', undefined, undefined],
      ['divergent', undefined, 1],
      ['unreplayable', undefined, 1],
      ['divergent', 'unreplayable', undefined],
      ['unreplayable', 'unreplayable', 1],
      ['unreplayable', 'never', undefined],
    ];
    for (const [verdict, failOn, code] of cases) {
      process.exitCode = undefined;
      replay.answers.push(async () => report({ replay: verdict }));
      await run({ format: 'json', ...(failOn === undefined ? {} : { failOn }) });
      expect(process.exitCode, `${verdict} --fail-on ${failOn ?? 'divergent'}`).to.equal(code);
    }
  });

  it('an unknown id prints an error and exits 1', async () => {
    replay.answers.push(async () => undefined);
    await run();
    expect(failed(`no decision ${ID} in the decision log`)).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });

  it('--max-changes is handed to the replay; a value that is not a positive integer is refused', async () => {
    await run({ maxChanges: '1200' });
    expect(replay.options[0]?.maxChanges).to.equal(1200);
    await run({ maxChanges: 'many' });
    expect(failed('--max-changes')).to.equal(true);
    expect(replay.options).to.have.length(1);
  });

  it('refuses an unknown --format or --fail-on', async () => {
    await run({ format: 'yaml' });
    expect(failed('--format')).to.equal(true);
    await run({ failOn: 'sometimes' });
    expect(failed('--fail-on')).to.equal(true);
    expect(replay.options).to.have.length(0);
  });

  it('names a replay refused inside a transaction', async () => {
    replay.answers.push(async () => Promise.reject(new ReplayInTransaction()));
    await run();
    expect(failed('authz:replay: refused: authz replay: refused inside a transaction')).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });

  it('waits while the replays of the process are busy, and says so once on stderr', async () => {
    replay.answers.push(
      async () => Promise.reject(new DecisionReplayBusy(2)),
      async () => Promise.reject(new DecisionReplayBusy(2)),
    );
    await run();
    expect(replay.options).to.have.length(3);
    expect(out.slice(0, 2)).to.deep.equal([`WARN ${new DecisionReplayBusy(2).message}; asking again every 1 ms`, 'faithful (evidence: outcome)']);
    expect(process.exitCode).to.equal(undefined);
  });

  // A replayer abandoned at its timeout keeps its slot until it settles, which one that ignores its signal never does.
  it('fails when the replays stay busy past the wait, naming why', async () => {
    replay.answers = Array.from({ length: 10_000 }, () => async () => Promise.reject(new DecisionReplayBusy(1)));
    await run({}, ID, 20);
    expect(failed('still busy after 20 ms: a replayer of the process that ignores its signal keeps its slot')).to.equal(true);
    expect(out.filter((l) => l.startsWith('WARN'))).to.have.length(1);
    expect(process.exitCode).to.equal(1);
  });

  // As when a CLI hook resolved the Orm before the command: the Orm, and the guard of its container, are the application's.
  it("refuses an Orm booted as the application's before the command, and replays nothing", async function () {
    // prepare() imports the package index first.
    this.timeout(60_000);
    const container = DI.RootContainer.child();
    container.resolve(OrmMigrationGuard, [{ Enabled: true }]);
    const cmd = Object.assign(new CapturedCommand(), { Container: container, Replay: replay, RetryMs: 1 });
    await cmd.execute(ID, {});
    out.push(...cmd.lines);
    expect(failed('resolveMigrationTool() needs the boot guard disabled')).to.equal(true);
    expect(replay.options).to.have.length(0);
    expect(process.exitCode).to.equal(1);
  });

  it('prints any other refusal of the replay once and exits 1, without asking again', async () => {
    replay.answers.push(async () => Promise.reject(new Error('replay.domains.authz.maxChange is not a replay setting')));
    await run();
    expect(failed('replay.domains.authz.maxChange is not a replay setting')).to.equal(true);
    expect(replay.options).to.have.length(1);
    expect(process.exitCode).to.equal(1);
  });
});
