import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { ReplayBusy, ReplayService } from '@spinajs/replay';
import type { ReplayReport, ReplayRunOptions, ReplayVerdict } from '@spinajs/replay';

import { ReplayCommand } from '../../src/cli/commands/replay.js';

const report = (over: Partial<ReplayReport> = {}): ReplayReport => ({ id: 'r1', domain: 'docs', replay: 'faithful', evidence: 'outcome', missing: [], divergences: [], tree: { steps: 2 }, ...over });

class StubReplay extends ReplayService {
  answers: Array<() => Promise<ReplayReport | undefined>> = [];
  calls: Array<{ domain: string; id: string; options: ReplayRunOptions | undefined }> = [];

  replay(domain: string, id: string, options?: ReplayRunOptions): Promise<ReplayReport | undefined> {
    this.calls.push({ domain, id, options });
    return (this.answers.shift() ?? (() => Promise.resolve(report())))();
  }
}

/** The command with its output kept and no ORM to boot. */
class Captured extends ReplayCommand {
  readonly lines: string[] = [];

  protected override boot(): Promise<void> {
    return Promise.resolve();
  }

  protected override out(line: string): void {
    this.lines.push(line);
  }

  protected override warn(line: string): void {
    this.lines.push(`WARN ${line}`);
  }

  protected override fail(message: string): void {
    this.lines.push(`FAIL ${message}`);
    process.exitCode = 1;
  }
}

describe('spinajs replay', () => {
  let replay: StubReplay;
  let cmd: Captured;

  const run = async (options: Record<string, string> = {}): Promise<void> => {
    cmd = Object.assign(new Captured(), { Container: DI.RootContainer, Replay: replay, RetryMs: 1, BusyWaitMs: 1000 });
    await cmd.execute('docs', 'r1', options);
  };
  const failed = (text: string): boolean => cmd.lines.some((l) => l.startsWith('FAIL') && l.includes(text));

  beforeEach(() => {
    replay = new StubReplay();
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  it('text: the verdict with its evidence, the recording and the tree', async () => {
    await run();
    expect(cmd.lines).to.deep.equal(['faithful (evidence: outcome)', 'recording r1 of the domain docs', 'tree: {"steps":2}']);
    expect(replay.calls).to.deep.equal([{ domain: 'docs', id: 'r1', options: {} }]);
    expect(process.exitCode).to.equal(undefined);
  });

  it('text: lists what is missing and what diverged', async () => {
    replay.answers.push(() =>
      Promise.resolve(report({ replay: 'unreplayable', evidence: undefined, missing: [{ input: 'rp_doc', key: 'k1', reason: 'not covered' }], divergences: [{ part: 'outcome', recorded: '3', replayed: '2' }], tree: undefined })),
    );
    await run({ failOn: 'never' });
    expect(cmd.lines).to.deep.equal(['unreplayable', 'recording r1 of the domain docs', 'missing:', '  rp_doc k1: not covered', 'divergence:', '  outcome: recorded 3, replayed 2']);
  });

  it('json: prints the report as JSON, nothing else', async () => {
    await run({ format: 'json' });
    expect(cmd.lines).to.have.length(1);
    expect(JSON.parse(cmd.lines[0])).to.deep.equal(report());
  });

  it('exits 1 when the verdict is at or past --fail-on (default divergent)', async () => {
    const cases: Array<[ReplayVerdict, string | undefined, number | undefined]> = [
      ['faithful', undefined, undefined],
      ['divergent', undefined, 1],
      ['unreplayable', undefined, 1],
      ['divergent', 'unreplayable', undefined],
      ['unreplayable', 'unreplayable', 1],
      ['unreplayable', 'never', undefined],
    ];
    for (const [verdict, failOn, code] of cases) {
      process.exitCode = undefined;
      replay.answers.push(() => Promise.resolve(report({ replay: verdict })));
      await run({ format: 'json', ...(failOn === undefined ? {} : { failOn }) });
      expect(process.exitCode, `${verdict} --fail-on ${failOn ?? 'divergent'}`).to.equal(code);
    }
  });

  it('an id the domain does not hold fails', async () => {
    replay.answers.push(() => Promise.resolve(undefined));
    await run();
    expect(failed('replay: no recording r1 in the domain docs')).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });

  it('hands --max-changes to the replay and refuses a value that is not a positive integer', async () => {
    await run({ maxChanges: '1200' });
    expect(replay.calls[0].options).to.deep.equal({ maxChanges: 1200 });
    await run({ maxChanges: 'many' });
    expect(failed('replay: --max-changes must be a positive integer, not many')).to.equal(true);
    expect(replay.calls).to.have.length(1);
  });

  it('refuses an unknown --format or --fail-on before it replays', async () => {
    await run({ format: 'yaml' });
    expect(failed('replay: --format must be one of text, json')).to.equal(true);
    await run({ failOn: 'sometimes' });
    expect(failed('replay: --fail-on must be one of divergent, unreplayable, never')).to.equal(true);
    expect(replay.calls).to.have.length(0);
  });

  it('waits while the replays of the domain are busy, and says so once on stderr', async () => {
    replay.answers.push(
      () => Promise.reject(new ReplayBusy('docs', 2)),
      () => Promise.reject(new ReplayBusy('docs', 2)),
    );
    await run();
    expect(replay.calls).to.have.length(3);
    expect(cmd.lines.slice(0, 2)).to.deep.equal([`WARN ${new ReplayBusy('docs', 2).message}; asking again every 1 ms`, 'faithful (evidence: outcome)']);
    expect(process.exitCode).to.equal(undefined);
  });

  // A replayer abandoned at its timeout keeps its slot until it settles, which one that ignores its signal never does.
  it('fails when the domain stays busy past its wait, naming why', async () => {
    replay.answers = Array.from({ length: 10_000 }, () => () => Promise.reject(new ReplayBusy('docs', 1)));
    cmd = Object.assign(new Captured(), { Container: DI.RootContainer, Replay: replay, RetryMs: 1, BusyWaitMs: 20 });
    await cmd.execute('docs', 'r1', {});
    expect(failed('still busy after 20 ms: a replayer of the domain that ignores its signal keeps its slot')).to.equal(true);
    expect(cmd.lines.filter((l) => l.startsWith('WARN'))).to.have.length(1);
    expect(process.exitCode).to.equal(1);
  });

  it('text: names a replay stopped at timeoutMs as the wall clock, not as a verdict on the recording', async () => {
    replay.answers.push(() => Promise.resolve(report({ replay: 'unreplayable', evidence: undefined, missing: [{ input: 'timeout', reason: 'the replay ran past timeoutMs 50' }], tree: undefined })));
    await run({ failOn: 'never' });
    expect(cmd.lines).to.deep.equal([
      'unreplayable',
      'recording r1 of the domain docs',
      'missing:',
      '  timeout: the replay ran past timeoutMs 50',
      'the replay stopped at its wall clock, which says nothing of the recording: raise replay.domains.docs.timeoutMs (else replay.timeoutMs) and run it again',
    ]);
  });

  it('fails on a domain this process cannot replay', async () => {
    replay.answers.push(() => Promise.reject(new InvalidOperation('replay: no RecordingSource is registered for the domain docs')));
    await run();
    expect(failed('replay: no RecordingSource is registered for the domain docs')).to.equal(true);
    expect(replay.calls).to.have.length(1);
  });
});
