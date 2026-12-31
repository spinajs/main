import { expect } from 'chai';
import * as sinon from 'sinon';
import { DI } from '@spinajs/di';
import { AuthzService, SYSTEM, currentPrincipal, runWithPrincipal } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { hostHarness, runBehaviour, testHost, userPrincipal } from '@spinajs/authz-testing';

import { DbConfig } from '../src/index.js';
import { bootDb, DbHandle } from './support/db.js';

describe('configuration-db-source under authz', function () {
  this.timeout(10000);

  let db: DbHandle;

  before(async () => {
    await testHost.installHost();
    db = await bootDb((path, value) => testHost.config().set([...path], value));
    await db.seed([{ path: 'app.title', value: 'T' }]);
  });

  after(async () => {
    await db.dispose();
    testHost.config().reset();
    await testHost.uninstallHost();
  });

  it('polls as SYSTEM without an AuthzService and leaves the principal of its caller alone', async () => {
    const select = DbConfig.select.bind(DbConfig);
    const seen: Principal[] = [];
    const stub = sinon.stub(DbConfig, 'select').callsFake(() => {
      seen.push(currentPrincipal());
      return select();
    });

    try {
      const caller = userPrincipal('reader');
      await runWithPrincipal(caller, async () => {
        await db.poll();
        expect(currentPrincipal()).to.equal(caller);
      });
    } finally {
      stub.restore();
    }

    expect(seen).to.have.length(1);
    expect(seen[0]).to.equal(SYSTEM);
    expect(db.value('app.title')).to.equal('T');
    expect(DI.has(AuthzService), 'the poll booted no service').to.equal(false);
  });

  it("records runAs 'config-poll' once the service is booted", async () => {
    const service = await DI.resolve(AuthzService);
    const runAs = sinon.spy(service, 'runAs');

    try {
      await db.poll();
      expect(runAs.args.map(([principal, reason]) => [principal, reason])).to.eql([[SYSTEM, 'config-poll']]);
    } finally {
      runAs.restore();
    }
  });
});

runBehaviour(
  ['B09.configuration'],
  () =>
    hostHarness({
      facets: ['configuration'],
      async extend(host) {
        const db = await bootDb((path, value) => host.setConfig(path, value), host.domain);
        await db.seed(host.world.lane?.configuration?.rows ?? []);
        return {
          lane: { configuration: { poll: () => db.poll(), value: (path) => db.value(path) } },
          dispose: () => db.dispose(),
        };
      },
    }),
  { strict: true },
);
