import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { FrameworkLogger } from '@spinajs/log';
import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import { SqliteOrmDriver } from './../src/index.js';
import { ConnectionConf } from './common.js';

const DB_FILE = join(process.cwd(), 'test', 'ox60-attach.sqlite');

function removeDbFiles() {
  [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`].forEach((f) => {
    if (existsSync(f)) {
      unlinkSync(f);
    }
  });
}

/** Connects a driver with `options` and answers the `warn` calls its own logger made while connecting. */
async function warningsAtConnect(options: Record<string, unknown>): Promise<unknown[][]> {
  const driver = await DI.resolve<SqliteOrmDriver>('orm-driver-sqlite', [{ Driver: 'orm-driver-sqlite', Name: 'ox60', Filename: DB_FILE, ...options }]);
  const warn = sinon.spy(FrameworkLogger.prototype, 'warn');
  try {
    await driver.connect();
  } finally {
    warn.restore();
    await driver.disconnect();
  }
  return warn
    .getCalls()
    .filter((c) => c.thisValue instanceof FrameworkLogger && c.thisValue.Name === 'orm-driver-ox60')
    .map((c) => c.args);
}

describe('Sqlite - a connection Database the read handles cannot see', function () {
  this.timeout(20000);

  before(async () => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    // without a resolved Configuration the driver gets the bootstrap InternalLoggerProxy, not a FrameworkLogger
    await DI.resolve(Configuration);
  });

  beforeEach(removeDbFiles);

  after(() => {
    removeDbFiles();
    DI.clearCache();
  });

  it('warns at connect, naming Pool.Max: 1, when Database names an attached database and read handles are open', async () => {
    const warnings = await warningsAtConnect({ Database: 'archive', Pool: { Max: 2 } });

    expect(warnings).to.have.length(1);
    const [fields, template] = warnings[0];
    expect(fields).to.deep.equal({ connection: 'ox60', database: 'archive' });
    expect(template).to.be.a('string').and.contain('${connection}').and.contain('${database}').and.contain('Pool.Max: 1');
  });

  it('does not warn for Database main', async () => {
    expect(await warningsAtConnect({ Database: 'MAIN', Pool: { Max: 2 } })).to.deep.equal([]);
  });

  it('does not warn without read handles', async () => {
    expect(await warningsAtConnect({ Database: 'archive', Pool: { Max: 1 } })).to.deep.equal([]);
  });

  it('does not warn without Database', async () => {
    expect(await warningsAtConnect({ Pool: { Max: 2 } })).to.deep.equal([]);
  });
});
