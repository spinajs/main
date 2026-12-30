import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { DI, Injectable } from '@spinajs/di';
import { getScheduleDeclarations } from '@spinajs/scheduler';
import type { RunContext } from '@spinajs/scheduler';
import { MemorySessionStore, SessionProvider, UserSession } from '@spinajs/authn-session';
import { DbSessionStore } from '../src/index.js';
import { SESSION_SWEEP_SCHEDULE, SessionSweepTask } from '../src/scheduler.js';
import { bootStore, disposeStore, storedKeys } from './support.js';

@Injectable(SessionProvider)
class CustomSessionStore extends DbSessionStore {}

const save = (store: DbSessionStore, SessionId: string, Expiration: DateTime) => store.save(new UserSession({ SessionId, Subject: { type: 'user', id: 'alice' }, State: 'active', Expiration, Data: new Map() }));

async function run(): Promise<unknown> {
  let recorded: unknown;
  await (await DI.resolve(SessionSweepTask)).execute({ result: (r: unknown) => (recorded = r) } as unknown as RunContext);
  return recorded;
}

describe('SessionSweepTask', function () {
  this.timeout(30000);

  afterEach(async () => {
    await DI.get(CustomSessionStore)?.dispose();
    for (const type of [SessionSweepTask, CustomSessionStore, MemorySessionStore] as unknown[]) {
      DI.uncache(type as never);
    }
    await disposeStore();
  });

  it('declares one sweep per occurrence in the cluster', () => {
    const declaration = getScheduleDeclarations().find((d) => d.name === SESSION_SWEEP_SCHEDULE);
    expect(declaration?.target).to.equal(SessionSweepTask);
    expect(declaration?.options).to.deep.include({ every: '10m', runOn: 'leader', overlap: 'skip', misfire: 'run-once' });
  });

  for (const service of ['DbSessionStore', 'CustomSessionStore']) {
    it(`removes the expired sessions through ${service} and records how many`, async () => {
      const store = await bootStore({ service, db: { cleanupInterval: 0 } });
      await save(store, 'expired', DateTime.now().minus({ hours: 1 }));
      await save(store, 'live', DateTime.now().plus({ hours: 1 }));

      expect(await run()).to.deep.equal({ removed: 1 });
      expect(await storedKeys()).to.deep.equal(['live']);
    });
  }

  it('fails when the application keeps its sessions in another store', async () => {
    await bootStore({ service: 'MemorySessionStore', allowMemoryStore: true });

    const error: unknown = await run().catch((err: unknown) => err);

    expect(error).to.be.instanceOf(Error);
    expect((error as Error).message).to.contain('authn.session.service is MemorySessionStore');
  });
});
