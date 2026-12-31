import { EventEmitter } from 'node:events';
import { expect } from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Log, LogTarget, type ICommonTargetOptions, type ILogEntry } from '@spinajs/log';
import {
  LeaseStore,
  RunAbortedError,
  RunContext,
  RunExecutor,
  RunModel,
  RunStepModel,
  ScheduledTask,
} from '../src/index.js';
import { bootTestEnv } from './support/env.js';
import { getRun, journal, makeDef, queuedRun, seedSchedules } from './support/fixtures.js';

const T = Date.parse('2026-01-05T10:00:00Z');
let seen: unknown;
let badCheckpoint: unknown;
let lostCheckpoint: unknown;

class Logs extends ScheduledTask {
  public async execute(ctx: RunContext) {
    ctx.log.debug('not stored');
    ctx.log.info('outside a step');
    await ctx.step('load', () => ctx.log.warn('inside', { file: 'a.csv' }));
    ctx.log.error('no json', { n: BigInt(1) });
    ctx.result({ imported: 2 });
    return 'ignored because result() was called';
  }
}
class Checkpoints extends ScheduledTask {
  public async execute(ctx: RunContext) {
    seen = ctx.lastCheckpoint;
    await ctx.checkpoint({ cursor: 42 });
    try {
      await ctx.checkpoint({ fn: BigInt(1) });
    } catch (err) {
      badCheckpoint = err;
    }
  }
}
class LosesLease extends ScheduledTask {
  public async execute(ctx: RunContext) {
    await ctx.step('save', async (s) => {
      await RunModel.update({ LeaseOwner: 'r2' }).where('Id', ctx.runId);
      try {
        await ctx.checkpoint({ cursor: 1 });
      } catch (err) {
        lostCheckpoint = err;
      }
      s.message('after the refusal');
      ctx.log.info('after the refusal');
      throw lostCheckpoint;
    });
  }
}

@NewInstance()
@Injectable('RunLogRecorder')
class RunLogRecorder extends LogTarget<ICommonTargetOptions> {
  public static Lines: ILogEntry['Variables'][] = [];

  public write(entry: ILogEntry): void {
    RunLogRecorder.Lines.push(entry.Variables);
  }
}
/** `@Logger` caches the logger on the class prototype, so this is the logger the executor writes to. */
class ObservedExecutor extends RunExecutor {
  public get logger(): Log {
    return this.Log;
  }
}
const feed = new EventEmitter();
class Talks extends ScheduledTask {
  public async execute(ctx: RunContext) {
    ctx.log.info('from the body');
    await ctx.step('load', () => ctx.log.info('from a step', { file: 'a.csv' }));
  }
}
class Listens extends ScheduledTask {
  public execute(ctx: RunContext) {
    return new Promise<void>((resolve) => {
      feed.once('row', () => {
        ctx.log.info('from a listener');
        resolve();
      });
      feed.emit('listening');
    });
  }
}

describe('RunContext log, checkpoint, result', () => {
  let leases: LeaseStore;

  async function run(name: string, task: new () => ScheduledTask, extra: Partial<RunModel> = {}) {
    const def = makeDef(name, { manual: true }, task);
    await seedSchedules([def], T);
    const row = await queuedRun(name, T, extra);
    await leases.claimRun(row, T);
    await DI.resolve(RunExecutor, [leases]).start(row, def).done;
    return row;
  }

  beforeEach(async () => {
    seen = undefined;
    badCheckpoint = undefined;
    lostCheckpoint = undefined;
    await bootTestEnv({ now: '2026-01-05T10:00:00Z' });
    leases = DI.resolve(LeaseStore, ['r1']);
  });

  it('journals info and above with the current step, and stores the explicit result', async () => {
    const row = await run('logs', Logs);
    const logs = (await journal(row.Id)).filter((e) => e.type === 'log');
    expect(logs.map((e) => e.type === 'log' && [e.level, e.message, e.step])).to.deep.eq([
      ['info', 'outside a step', null],
      ['warn', 'inside', 'load'],
      ['error', 'no json', null],
    ]);
    expect(logs[1]).to.deep.include({ data: { file: 'a.csv' } });
    expect(logs[2]).to.not.have.property('data');
    expect((await getRun(row.Id)).Result).to.deep.eq({ imported: 2 });
  });

  it('persists checkpoints and exposes the stored one', async () => {
    const row = await run('checkpoints', Checkpoints, { Checkpoint: { cursor: 7 } });
    expect(seen).to.deep.eq({ cursor: 7 });
    expect((await getRun(row.Id)).Checkpoint).to.deep.eq({ cursor: 42 });
    expect(badCheckpoint).to.be.instanceOf(InvalidArgument);
  });

  it('refuses a checkpoint once another replica owns the run', async () => {
    const row = await run('loses-lease', LosesLease, { Checkpoint: { cursor: 0 } });
    expect(lostCheckpoint).to.be.instanceOf(RunAbortedError);
    expect(lostCheckpoint).to.include({ reason: 'lease-lost' });
    const after = await getRun(row.Id);
    expect(after.Checkpoint).to.deep.eq({ cursor: 0 });
    // the refusal aborts the run like a lost heartbeat: nothing is journaled behind the new owner
    expect((await journal(row.Id)).map((e) => (e.type === 'status' ? e.status : e.type))).to.deep.eq([
      'running',
      'step-start',
    ]);
    expect(after).to.include({ Status: 'running', LeaseOwner: 'r2' });
    expect((await RunStepModel.where('RunId', row.Id).first()).Status).to.eq('aborted');
  });

  describe('the fields of a run on the lines of ctx.log', () => {
    let logger: Log;
    const lines = () =>
      RunLogRecorder.Lines.filter((l) => String(l.message).startsWith('from ')).map((l) => [
        l.message,
        l.logger,
        l.runId,
        l.schedule,
        l.attempt,
        l.step,
      ]);

    beforeEach(() => {
      RunLogRecorder.Lines = [];
      logger = DI.resolve(ObservedExecutor, [leases]).logger;
      logger.addTarget({ name: 'RunLog', type: 'RunLogRecorder' }, { level: 'trace' });
    });
    afterEach(() => logger.removeTarget('RunLog'));

    it('names its own run on every line', async () => {
      const first = await run('talks-first', Talks);
      const second = await run('talks-second', Talks);
      expect(lines()).to.deep.eq([
        ['from the body', 'SCHEDULER', first.Id, 'talks-first', first.Attempt, null],
        ['from a step', 'SCHEDULER', first.Id, 'talks-first', first.Attempt, 'load'],
        ['from the body', 'SCHEDULER', second.Id, 'talks-second', second.Attempt, null],
        ['from a step', 'SCHEDULER', second.Id, 'talks-second', second.Attempt, 'load'],
      ]);
    });

    it('names its own run in a listener that fires outside the run', async () => {
      const rows: RunModel[] = [];
      for (const name of ['listens-first', 'listens-second']) {
        const listening = new Promise((resolve) => feed.once('listening', resolve));
        const done = run(name, Listens);
        await listening;
        feed.emit('row');
        rows.push(await done);
      }
      expect(lines()).to.deep.eq(
        rows.map((r) => ['from a listener', 'SCHEDULER', r.Id, r.Schedule, r.Attempt, null]),
      );
    });
  });
});
