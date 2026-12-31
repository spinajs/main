import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { WorkflowConnection } from '../src/connection.js';
import { bootTestEnv, disposeTestEnv, sqlite } from './support/env.js';

describe('the workflow connection', () => {
  after(disposeTestEnv);

  it('of the calling scope is the boot connection while no router moves it', async () => {
    await bootTestEnv();
    const connection = await DI.resolve(WorkflowConnection);
    expect(connection.scoped).to.equal(connection.root);
  });

  it('whose alias points nowhere is refused with the setting to add', async () => {
    await bootTestEnv({ extra: { db: { DefaultConnection: 'sqlite', Connections: [sqlite('sqlite'), sqlite('queue')], Aliases: { workflow: 'nowhere' } } } });
    const connection = await DI.resolve(WorkflowConnection);
    expect(() => connection.root).to.throw(InvalidOperation, "workflow: ORM connection 'workflow' not found; map it with db.Aliases.workflow");
  });
});
