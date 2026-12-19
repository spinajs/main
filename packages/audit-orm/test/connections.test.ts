import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { ConnectionState, Orm } from '@spinajs/orm';
import type { IDriverOptions } from '@spinajs/orm';
import { pruneAudit } from '../src/index.js';
import { distinctConnections } from '../src/ship/services.js';
import { TestDb } from './support/db.js';

const expect = chai.expect;

const TABLE = 'audit_conn_short';
const TRAILS = { short: { connection: 'sqlite', table: TABLE, retentionDays: 30, onFailure: 'reject' } };
const added = (name: string): IDriverOptions => ({ Driver: 'orm-driver-sqlite', Name: name, Filename: ':memory:' });

function orm(): Orm {
  const found = DI.get(Orm);
  if (!found) throw new Error('the Orm is not resolved');
  return found;
}

describe('the connections the audit sweeps walk', function () {
  this.timeout(60000);
  let db: TestDb;

  before(async () => {
    db = await TestDb.open({ trails: TRAILS });
    await db.migrate('sqlite', TABLE);
  });

  after(async () => {
    await db?.drop('sqlite', TABLE);
    await db?.close();
  });

  afterEach(async () => {
    await orm().removeConnection('late');
    await orm().removeConnection('sqlite@acme');
  });

  // compared by name: a failing assertion on driver objects makes chai print their whole container graph
  it('are the boot connections, each once, and no connection added at run time', () => {
    const names = (): string[] => distinctConnections().map((d) => d.Options.Name);
    const boot = names();
    orm().addConnection('late', added('late'));

    expect(boot).to.include(db.driver('sqlite').Options.Name);
    expect(names()).to.have.ordered.members(boot);
  });

  it('never open a connection added at run time', async () => {
    orm().addConnection('sqlite@acme', added('sqlite@acme'));
    const tenantLike = orm().Connections.get('sqlite@acme');

    await pruneAudit({ trail: 'short' });
    expect(tenantLike?.Lifecycle.State).to.equal(ConnectionState.Disconnected);
  });
});
