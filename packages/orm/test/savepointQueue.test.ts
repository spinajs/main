import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { Log } from '@spinajs/log-common';
import * as sinon from 'sinon';
import { AsyncResource } from 'async_hooks';

import { OrmDriver } from '../src/driver.js';
import { Builder } from '../src/builders.js';
import { ISupportedFeature, ITransactionContext } from '../src/interfaces.js';
import { ConnectionState, DefaultReplicaRouter, QueryBuilder } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const outcome = (transaction: Promise<unknown>) => transaction.then(() => 'committed', (err: Error) => err.message);

/** Statements go through withSessionSettings, as a dialect driver's executeOnDb does, and settle one macrotask later. */
class LevelTxDriver extends OrmDriver {
  public readonly calls: string[] = [];

  /** The savepoint whose SAVEPOINT statement fails, as on a lost connection. */
  public failSavepoint: string | undefined;

  public readonly warnings: unknown[][] = [];
  /** COMMIT settles once this does, to hold the transaction in its end window. */
  public commitGate: Promise<void> = Promise.resolve();
  /** Called as RELEASE is sent, to issue work from the releasing savepoint's own async path. */
  public onRelease: (name: string) => void = () => undefined;

  constructor() {
    super({ Driver: 'level-tx', Name: 'level-tx' });
    // only warn is called; the abstract Log has no instance to build
    const log: Log = Object.create(Log.prototype);
    log.warn = (...args: unknown[]) => {
      this.warnings.push(args);
    };
    this.Log = log;
  }

  public statement(label: string, ticks = 1): Promise<void> {
    return this.Transactions.withSessionSettings(async () => {
      this.calls.push(`${label}:start`);
      for (let i = 0; i < ticks; i++) await tick();
      this.calls.push(`${label}:end`);
    });
  }

  public async execute(_builder: Builder<unknown>): Promise<unknown[]> {
    return [];
  }

  public async ping(): Promise<boolean> {
    return true;
  }

  public async connect(): Promise<OrmDriver> {
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    return this;
  }

  public supportedFeatures(): ISupportedFeature {
    return { events: false, insertReturning: false };
  }

  protected async _begin(): Promise<ITransactionContext> {
    this.calls.push('begin');
    return { depth: 0 };
  }

  protected async _commit(_ctx: ITransactionContext): Promise<void> {
    this.calls.push('commit');
    await this.commitGate;
  }

  protected async _rollback(_ctx: ITransactionContext): Promise<void> {
    this.calls.push('rollback');
  }

  protected async _savepoint(_ctx: ITransactionContext, name: string): Promise<void> {
    this.calls.push(`savepoint ${name}`);
    await tick();
    if (name === this.failSavepoint) throw new Error(`savepoint ${name} failed`);
  }

  protected async _releaseSavepoint(_ctx: ITransactionContext, name: string): Promise<void> {
    this.onRelease(name);
    this.calls.push(`release ${name}`);
  }

  protected async _rollbackToSavepoint(_ctx: ITransactionContext, name: string): Promise<void> {
    this.calls.push(`rollback to ${name}`);
  }

  protected async _dispose(_ctx: ITransactionContext): Promise<void> {
    this.calls.push('dispose');
  }
}

/** Sends RELEASE and ROLLBACK TO through withSessionSettings, as sqlite's executeOnDb does. */
class EndThroughSessionDriver extends LevelTxDriver {
  public readonly endStartedAtOnce: boolean[] = [];

  public onEnd: () => void = () => undefined;

  protected _releaseSavepoint(_ctx: ITransactionContext, name: string): Promise<void> {
    return this._end(`release ${name}`);
  }

  protected _rollbackToSavepoint(_ctx: ITransactionContext, name: string): Promise<void> {
    return this._end(`rollback to ${name}`);
  }

  private _end(label: string): Promise<void> {
    let started = false;
    const sent = this.Transactions.withSessionSettings(async () => {
      started = true;
      this.calls.push(label);
    });
    this.endStartedAtOnce.push(started);
    this.onEnd();
    return sent;
  }
}

class StreamingDriver extends LevelTxDriver {
  public override supportedFeatures(): ISupportedFeature {
    return { events: false, insertReturning: false, streaming: true };
  }
}

/** Keeps work from an ended transaction on that transaction, as orm-mssql does. */
class KeepsEndedDriver extends LevelTxDriver {
  protected override readonly ReroutesEndedTransaction = false;
}

describe('OrmDriver savepoints take turns', () => {
  it('runs two savepoints started together one after the other', async () => {
    const d = new LevelTxDriver();

    await d.transaction(async () => {
      await Promise.all([
        d.transaction(async () => {
          await d.statement('a1');
          await d.statement('a2');
        }),
        d.transaction(async () => {
          await d.statement('b1');
        }),
      ]);
    });

    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 'a1:start', 'a1:end', 'a2:start', 'a2:end', 'release sp_1', 'savepoint sp_2', 'b1:start', 'b1:end', 'release sp_2', 'commit', 'dispose']);
  });

  it('holds a statement of the enclosing transaction until the open savepoint ends', async () => {
    const d = new LevelTxDriver();

    await d.transaction(async () => {
      await Promise.all([
        d.transaction(async () => {
          await d.statement('inner1');
          await d.statement('inner2');
        }),
        (async () => {
          await tick();
          await d.statement('outer');
        })(),
      ]);
    });

    expect(d.calls.indexOf('outer:start')).to.be.greaterThan(d.calls.indexOf('release sp_1'));
  });

  it('takes a savepoint only after the statements already running on its level settled', async () => {
    const d = new LevelTxDriver();

    await d.transaction(async () => {
      const running = d.statement('outer');
      await d.transaction(async () => {
        await d.statement('inner');
      });
      await running;
    });

    expect(d.calls.indexOf('savepoint sp_1')).to.be.greaterThan(d.calls.indexOf('outer:end'));
  });

  it('lets a savepoint open a savepoint of its own', async () => {
    const d = new LevelTxDriver();

    const result = await d.transaction(async () =>
      d.transaction(async () =>
        d.transaction(async () => {
          await d.statement('deepest');
          return 'done';
        }),
      ),
    );

    expect(result).to.equal('done');
    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 'savepoint sp_2', 'deepest:start', 'deepest:end', 'release sp_2', 'release sp_1', 'commit', 'dispose']);
  });

  it('holds a statement a finished savepoint left running like one of the enclosing transaction', async () => {
    const d = new LevelTxDriver();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<void> = Promise.resolve();

    await d.transaction(async () => {
      await d.transaction(async () => {
        late = gate.then(() => d.statement('late'));
      });
      await d.transaction(async () => {
        release();
        await tick();
        await d.statement('second');
      });
      await late;
    });

    expect(d.calls.indexOf('late:start')).to.be.greaterThan(d.calls.indexOf('release sp_2'));
  });

  it('ends the transaction only after the savepoints and statements still waiting for a turn ran', async () => {
    const d = new LevelTxDriver();
    let late: Promise<unknown>[] = [];

    const result = await outcome(
      d.transaction(async () => {
        const failing = d.transaction(async () => {
          await d.statement('a');
          throw new Error('a fails');
        });
        late = [d.transaction(async () => d.statement('b')), d.statement('outer')];
        await Promise.all([failing, ...late]);
      }),
    );

    expect(result).to.equal('a fails');
    expect((await Promise.allSettled(late)).map((s) => s.status)).to.deep.equal(['fulfilled', 'fulfilled']);
    expect(d.calls.indexOf('rollback')).to.be.greaterThan(d.calls.indexOf('release sp_2'));
    expect(d.calls.indexOf('rollback')).to.be.greaterThan(d.calls.indexOf('outer:end'));
  });

  it('runs a sibling still waiting behind a failed one before the rollback', async () => {
    const d = new LevelTxDriver();
    let third: Promise<void> = Promise.resolve();

    const result = await outcome(
      d.transaction(async () => {
        const first = d.transaction(() => d.statement('first'));
        const middle = d.transaction(async () => {
          await d.statement('middle');
          throw new Error('middle fails');
        });
        third = d.transaction(() => d.statement('third'));
        await Promise.all([first, middle, third]);
      }),
    );

    expect(result).to.equal('middle fails');
    await expect(third).to.be.fulfilled;
    expect(d.calls.slice(-7)).to.deep.equal(['rollback to sp_2', 'savepoint sp_3', 'third:start', 'third:end', 'release sp_3', 'rollback', 'dispose']);
  });

  it('lets a savepoint that is mid-statement finish before the rollback a failing sibling caused', async () => {
    const d = new LevelTxDriver();

    const result = await outcome(
      d.transaction(async () => {
        await Promise.all([
          d.transaction(() => d.statement('long', 3)),
          (async () => {
            await tick();
            await tick();
            throw new Error('validation fails');
          })(),
        ]);
      }),
    );

    expect(result).to.equal('validation fails');
    expect(d.calls.slice(-5)).to.deep.equal(['long:start', 'long:end', 'release sp_1', 'rollback', 'dispose']);
  });

  it('runs the savepoints a failing callback started and left waiting before the rollback', async () => {
    const d = new LevelTxDriver();
    const children: Promise<void>[] = [];

    await expect(
      d.transaction(async () => {
        children.push(d.transaction(() => d.statement('c1')), d.transaction(() => d.statement('c2')));
        throw new Error('body fails');
      }),
    ).to.be.rejectedWith('body fails');

    expect((await Promise.allSettled(children)).map((s) => s.status)).to.deep.equal(['fulfilled', 'fulfilled']);
    expect(d.calls.slice(-4)).to.deep.equal(['c2:end', 'release sp_2', 'rollback', 'dispose']);
  });

  it('commits only after a savepoint the callback started and did not await', async () => {
    const d = new LevelTxDriver();
    let child: Promise<string> = Promise.resolve('');

    await d.transaction(async () => {
      child = d.transaction(async () => {
        await d.statement('forgotten', 3);
        return 'child done';
      });
    });

    expect(await child).to.equal('child done');
    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 'forgotten:start', 'forgotten:end', 'release sp_1', 'commit', 'dispose']);
  });

  it('does not hold work that reaches the driver only after the transaction ended', async () => {
    const d = new LevelTxDriver();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let late: Promise<void> = Promise.resolve();

    await d.transaction(async () => {
      late = gate.then(() => d.statement('late'));
    });
    release();
    await late;

    expect(d.calls).to.deep.equal(['begin', 'commit', 'dispose', 'late:start', 'late:end']);
  });

  it('releases a savepoint only after a savepoint it started and did not await', async () => {
    const d = new LevelTxDriver();

    await d.transaction(async () => {
      await Promise.all([
        d.transaction(async () => {
          void d.transaction(() => d.statement('child', 3));
        }),
        d.transaction(() => d.statement('sibling')),
      ]);
    });

    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 'savepoint sp_2', 'child:start', 'child:end', 'release sp_2', 'release sp_1', 'savepoint sp_3', 'sibling:start', 'sibling:end', 'release sp_3', 'commit', 'dispose']);
  });

  it('hands the turn to exactly one waiting savepoint at a time, in call order', async () => {
    const d = new LevelTxDriver();
    let queued = 0;

    await d.transaction(async () => {
      await d.statement('first');
      const level = d.Transactions.Current?.level;
      if (level === undefined) throw new Error('no level after a statement');
      const push = level.waiting.push.bind(level.waiting);
      level.waiting.push = (...entries) => {
        queued += entries.length;
        return push(...entries);
      };
      await Promise.all(Array.from({ length: 100 }, (_, i) => d.transaction(() => d.statement(`s${i}`))));
    });

    expect(d.calls.filter((c) => /^s\d+:start$/.test(c))).to.deep.equal(Array.from({ length: 100 }, (_, i) => `s${i}:start`));
    expect(d.calls.filter((c) => c.startsWith('savepoint '))).to.deep.equal(Array.from({ length: 100 }, (_, i) => `savepoint sp_${i + 1}`));
    expect(queued).to.equal(99);
  });

  it('hands the turn on in arrival order to statements and savepoints alike', async () => {
    const d = new LevelTxDriver();

    await d.transaction(async () => {
      await Promise.all([d.transaction(() => d.statement('a')), d.statement('s1'), d.transaction(() => d.statement('b')), d.statement('s2')]);
    });

    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 'a:start', 'a:end', 'release sp_1', 's1:start', 's1:end', 'savepoint sp_2', 'b:start', 'b:end', 'release sp_2', 's2:start', 's2:end', 'commit', 'dispose']);
  });

  it('passes the turn on when a waiting savepoint fails as it opens', async () => {
    const d = new LevelTxDriver();
    d.failSavepoint = 'sp_2';

    const outcomes = await d.transaction(() => Promise.allSettled([1, 2, 3].map((i) => d.transaction(() => d.statement(`s${i}`)))));

    expect(outcomes.map((o) => o.status)).to.deep.equal(['fulfilled', 'rejected', 'fulfilled']);
    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 's1:start', 's1:end', 'release sp_1', 'savepoint sp_2', 'savepoint sp_3', 's3:start', 's3:end', 'release sp_3', 'commit', 'dispose']);
  });

  it('waits before the commit for a statement that queued behind the drain', async () => {
    const d = new LevelTxDriver();
    let late: Promise<void> = Promise.resolve();

    await d.transaction(async () => {
      void d.transaction(() => d.statement('child', 3));
      late = (async () => {
        await tick();
        await d.statement('outer');
      })();
    });
    await late;

    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 'child:start', 'child:end', 'release sp_1', 'outer:start', 'outer:end', 'commit', 'dispose']);
  });

  it('sends a statement its savepoint path issues while the savepoint ends to the enclosing level', async () => {
    const d = new LevelTxDriver();
    let late: () => Promise<void> = () => Promise.resolve();
    let ran: Promise<void> = Promise.resolve();
    d.onRelease = (name) => {
      if (name === 'sp_1') ran = late();
    };

    await d.transaction(async () => {
      await Promise.all([
        d.transaction(async () => {
          late = AsyncResource.bind(() => d.statement('late', 2));
        }),
        d.transaction(() => d.statement('sibling')),
      ]);
      await ran;
    });

    expect(d.calls.indexOf('late:start')).to.be.greaterThan(d.calls.indexOf('release sp_2'));
  });

  it('keeps an afterCommit callback queued beside a savepoint that rolls back', async () => {
    const d = new LevelTxDriver();
    const ran: string[] = [];

    await d.transaction(async () => {
      await Promise.all([
        d
          .transaction(async () => {
            await d.Transactions.afterCommit(() => {
              ran.push('inner');
            });
            await tick();
            await tick();
            throw new Error('inner fails');
          })
          .catch(() => undefined),
        (async () => {
          await tick();
          await d.Transactions.afterCommit(() => {
            ran.push('outer');
          });
        })(),
      ]);
    });

    expect(ran).to.deep.equal(['outer']);
  });

  it('rolls back a savepoint that queued an afterCommit callback with its own error, and runs only the callback beside it', async () => {
    const d = new LevelTxDriver();
    const ran: string[] = [];
    let failure: unknown;

    await d.transaction(async () => {
      await d.Transactions.afterCommit(() => {
        ran.push('beside');
      });
      failure = await d
        .transaction(async () => {
          await d.Transactions.afterCommit(() => {
            ran.push('inside');
          });
          throw new Error('inside fails');
        })
        .catch((err: unknown) => err);
    });

    expect(failure).to.be.instanceOf(Error).with.property('message', 'inside fails');
    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 'rollback to sp_1', 'commit', 'dispose']);
    expect(ran).to.deep.equal(['beside']);
  });

  it('reports no transaction to join while its COMMIT is in flight, except on a driver that keeps ended work on it', async () => {
    for (const [d, joinable] of [
      [new LevelTxDriver(), false],
      [new KeepsEndedDriver(), true],
    ] as const) {
      let release: () => void = () => undefined;
      d.commitGate = new Promise<void>((resolve) => (release = resolve));
      let current: () => ITransactionContext | undefined = () => undefined;
      let inScope: () => ITransactionContext | undefined = () => undefined;
      let inside: ITransactionContext | undefined;
      const outer = d.transaction(async () => {
        inside = d.Transactions.Current;
        current = AsyncResource.bind(() => d.Transactions.Current);
        inScope = AsyncResource.bind(() => d.Transactions.InScope);
      });
      while (!d.calls.includes('commit')) await tick();
      const inWindow = current();
      release();
      await outer;

      expect(inside, d.constructor.name).to.not.equal(undefined);
      expect(inWindow, d.constructor.name).to.equal(joinable ? inside : undefined);
      expect(current(), d.constructor.name).to.equal(undefined);
      expect(inScope(), d.constructor.name).to.equal(joinable ? inside : undefined);
    }
  });

  it('routes a select issued while the COMMIT is in flight to the primary, as one inside the transaction', async () => {
    const d = new LevelTxDriver();
    const replica = { Options: { Name: 'replica', Driver: 'fake' }, Lifecycle: { State: ConnectionState.Connected }, Transactions: { InScope: undefined } } as unknown as OrmDriver;
    const router = new DefaultReplicaRouter();
    router.register(d, [replica]);
    let release: () => void = () => undefined;
    d.commitGate = new Promise<void>((resolve) => (release = resolve));
    let inScope: () => ITransactionContext | undefined = () => undefined;
    let pick: () => OrmDriver = () => replica;
    const outer = d.transaction(async () => {
      inScope = AsyncResource.bind(() => d.Transactions.InScope);
      pick = AsyncResource.bind(() => router.pick(d, {} as QueryBuilder));
    });
    while (!d.calls.includes('commit')) await tick();
    const inWindow = { transaction: inScope(), picked: pick() };
    release();
    await outer;

    expect(inWindow.transaction).to.not.equal(undefined);
    expect(inWindow.picked).to.equal(d);
    expect(pick()).to.equal(replica);
  });

  it('runs a statement issued while the COMMIT is in flight only once the transaction ended, except on a driver that keeps ended work on it', async () => {
    for (const [d, expected] of [
      [new LevelTxDriver(), ['begin', 'commit', 'dispose', 'late:start', 'late:end']],
      [new KeepsEndedDriver(), ['begin', 'commit', 'late:start', 'late:end', 'dispose']],
    ] as const) {
      let release: () => void = () => undefined;
      d.commitGate = new Promise<void>((resolve) => (release = resolve));
      let late: () => Promise<void> = () => Promise.resolve();
      const outer = d.transaction(async () => {
        late = AsyncResource.bind(() => d.statement('late'));
      });
      while (!d.calls.includes('commit')) await tick();
      const ran = late();
      await tick();
      await tick();
      release();
      await Promise.all([outer, ran]);

      expect(d.calls, d.constructor.name).to.deep.equal(expected);
    }
  });

  it('holds no native cursor for a select issued while the COMMIT is in flight', async () => {
    const d = new StreamingDriver();
    let release: () => void = () => undefined;
    d.commitGate = new Promise<void>((resolve) => (release = resolve));
    let canStream: () => Promise<boolean> = () => Promise.resolve(true);
    const outer = d.transaction(async () => {
      canStream = AsyncResource.bind(() => d.canStreamNatively());
    });
    while (!d.calls.includes('commit')) await tick();
    const inWindow = await canStream();
    release();
    await outer;

    expect(inWindow).to.equal(false);
    expect(await canStream()).to.equal(true);
  });

  it('sends no RELEASE or ROLLBACK TO for a savepoint taken after its transaction ended', async () => {
    for (const fails of [false, true]) {
      const d = new KeepsEndedDriver();
      let late: () => Promise<unknown> = () => Promise.resolve();
      await d.transaction(async () => {
        late = AsyncResource.bind(() =>
          d.transaction(async () => {
            if (fails) throw new Error('late fails');
          }),
        );
      });
      await late().catch(() => undefined);
      expect(d.calls).to.deep.equal(['begin', 'commit', 'dispose', 'savepoint sp_1']);
    }
  });

  it('drops the afterCommit callbacks of a released savepoint when its enclosing savepoint rolls back', async () => {
    const d = new LevelTxDriver();
    const ran: string[] = [];

    await d.transaction(async () => {
      await d
        .transaction(async () => {
          await d.transaction(async () => {
            await d.Transactions.afterCommit(() => {
              ran.push('child');
            });
          });
          throw new Error('parent fails');
        })
        .catch(() => undefined);
      await d.Transactions.afterCommit(() => {
        ran.push('outer');
      });
    });

    expect(ran).to.deep.equal(['outer']);
  });

  it('drops a callback that a released child path queues after the child ended when the enclosing savepoint rolls back', async () => {
    const d = new LevelTxDriver();
    const ran: string[] = [];

    await d.transaction(async () => {
      await d
        .transaction(async () => {
          await d.transaction(async () => {
            void (async () => {
              await tick();
              await tick();
              await d.Transactions.afterCommit(() => {
                ran.push('late child');
              });
            })();
          });
          for (let i = 0; i < 6; i++) await tick();
          throw new Error('parent fails');
        })
        .catch(() => undefined);
    });

    expect(ran).to.deep.equal([]);
  });

  it('runs a callback function once when the transaction and a rolled-back child of a rolled-back savepoint both queued it', async () => {
    const d = new LevelTxDriver();
    let runs = 0;
    const publish = () => {
      runs++;
    };

    await d.transaction(async () => {
      await d.Transactions.afterCommit(publish);
      await d
        .transaction(async () => {
          await d
            .transaction(async () => {
              await d.Transactions.afterCommit(publish);
              throw new Error('child fails');
            })
            .catch(() => undefined);
          throw new Error('parent fails');
        })
        .catch(() => undefined);
    });

    expect(runs).to.equal(1);
  });

  it('sends the end statement of a savepoint at once, not behind the turn its own savepoint holds', async () => {
    const d = new EndThroughSessionDriver();
    const firstEnd = new Promise<void>((resolve) => (d.onEnd = resolve));

    const done = d.transaction(async () => {
      await d.transaction(() => d.statement('a'));
      await d
        .transaction(async () => {
          await d.statement('b');
          throw new Error('b fails');
        })
        .catch(() => undefined);
    });
    // asserted before awaiting the transaction: an end statement queued behind its own savepoint never runs
    await firstEnd;
    expect(d.endStartedAtOnce).to.deep.equal([true]);
    await done;

    expect(d.endStartedAtOnce).to.deep.equal([true, true]);
    expect(d.calls).to.deep.equal(['begin', 'savepoint sp_1', 'a:start', 'a:end', 'release sp_1', 'savepoint sp_2', 'b:start', 'b:end', 'rollback to sp_2', 'commit', 'dispose']);
  });

  it('never runs a statement of the savepoint path beside its end statement, however late after the last one it arrives', async () => {
    const overlaps: number[] = [];
    for (let k = 0; k < 30; k++) {
      const d = new LevelTxDriver();
      await d.transaction(async () => {
        await d.transaction(async () => {
          void d.statement('a').then(async () => {
            for (let i = 0; i < k; i++) await Promise.resolve();
            return d.statement('late');
          });
        });
        for (let i = 0; i < 4; i++) await tick();
      });
      const start = d.calls.indexOf('late:start');
      const release = d.calls.indexOf('release sp_1');
      if (start < release && release < d.calls.indexOf('late:end')) overlaps.push(k);
    }

    expect(overlaps).to.deep.equal([]);
  });
});

describe('OrmDriver warns about a turn held while work waits', () => {
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });

  // Not clock.restore(): the setTimeout spy below would stay in the sandbox, and the sinon.restore() of a later file would
  // put the fake setTimeout it wrapped back.
  afterEach(() => sinon.restore());

  it('warns once when a savepoint holds its level past db.Transaction.TurnWarnMs while a statement waits', async () => {
    const d = new LevelTxDriver();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let duringHold = -1;

    await d.transaction(async () => {
      const held = d.transaction(() => gate);
      const waiting = d.statement('waiting');
      await tick();
      clock.tick(30000);
      clock.tick(30000);
      clock.tick(30000);
      duringHold = d.warnings.length;
      release();
      await Promise.all([held, waiting]);
    });

    expect(duringHold).to.equal(1);
    expect(d.warnings).to.have.length(1);
    expect(d.warnings[0][0]).to.deep.equal({ connection: 'level-tx', depth: 0, heldMs: 30000, waiting: 1 });
  });

  it('starts the clock again when the turn passes to a waiting savepoint with work still waiting', async () => {
    const d = new LevelTxDriver();
    let releaseA: () => void = () => undefined;
    const gateA = new Promise<void>((resolve) => (releaseA = resolve));
    let releaseB: () => void = () => undefined;
    const gateB = new Promise<void>((resolve) => (releaseB = resolve));
    const counts: number[] = [];

    await d.transaction(async () => {
      const a = d.transaction(() => gateA);
      const b = d.transaction(() => gateB);
      const waiting = d.statement('waiting');
      await tick();
      clock.tick(30000);
      counts.push(d.warnings.length);
      releaseA();
      for (let i = 0; i < 4; i++) await tick();
      clock.tick(29999);
      counts.push(d.warnings.length);
      clock.tick(1);
      counts.push(d.warnings.length);
      releaseB();
      await Promise.all([a, b, waiting]);
    });

    expect(counts).to.deep.equal([1, 1, 2]);
  });

  it('does not keep the process alive with the warning timer', async () => {
    const d = new LevelTxDriver();
    const arm = sinon.spy(globalThis, 'setTimeout');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let referenced: boolean[] = [];

    try {
      await d.transaction(async () => {
        const held = d.transaction(() => gate);
        const waiting = d.statement('waiting');
        await tick();
        referenced = arm.returnValues.map((timer: NodeJS.Timeout) => timer.hasRef());
        release();
        await Promise.all([held, waiting]);
      });
    } finally {
      arm.restore();
    }

    expect(referenced).to.deep.equal([false]);
  });

  it('does not warn when the turn passes before db.Transaction.TurnWarnMs', async () => {
    const d = new LevelTxDriver();

    await d.transaction(async () => {
      await Promise.all([d.transaction(() => d.statement('short')), d.statement('behind')]);
    });
    clock.tick(60000);

    expect(d.warnings).to.deep.equal([]);
  });
});
