import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { CloneTableQueryBuilder, Orm, SelectQueryBuilder } from '@spinajs/orm';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('deepClone() of a table clone', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;
  let execute: sinon.SinonStub;

  beforeEach(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    await DI.resolve(Configuration);
    const orm = await DI.resolve(Orm);
    const driver = orm.Connections.get('sqlite');
    if (!(driver instanceof SqliteOrmDriver)) throw new Error('no sqlite connection');
    connection = driver;

    // sqlite has no clone compiler: the statement is captured at the driver, never compiled
    execute = sinon.stub(connection, 'execute').resolves([]);
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  const builder = () => connection.Container.resolve(CloneTableQueryBuilder, [connection]);

  it('returns the builder itself, with the filter already applied', () => {
    const clone = builder();

    const result = clone.deepClone('dc_users', 'dc_users_copy', (query) => {
      query.where('Role', 'admin');
    });

    expect(result).to.equal(clone);
    expect(clone.Shallow).to.equal(false);
    expect(clone.CloneSource).to.equal('dc_users');
    expect(clone.Filter).to.be.instanceOf(SelectQueryBuilder);
  });

  it('runs no statement until the builder is awaited', async () => {
    const clone = builder();

    clone.deepClone('dc_users', 'dc_users_copy');
    await settle();

    expect(execute.called).to.equal(false);

    await clone;

    expect(execute.calledOnceWith(clone)).to.equal(true);
  });

  it('runs no statement inside a cloneTable() callback until the schema builder is awaited', async () => {
    const clone = connection.schema().cloneTable((table) => {
      table.deepClone('dc_users', 'dc_users_copy');
    });
    await settle();

    expect(execute.called).to.equal(false);

    await clone;

    expect(execute.calledOnceWith(clone)).to.equal(true);
  });
});
