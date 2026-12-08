import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import { existsSync, unlinkSync } from 'fs';
import { join } from 'path';
import '@spinajs/log';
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

interface IWarnings {
  Log: { warn: (...args: unknown[]) => void };
}

/** Connects a driver with `options` and answers the warnings it logged while connecting. */
async function warningsAtConnect(options: Record<string, unknown>): Promise<string[]> {
  const driver = await DI.resolve<SqliteOrmDriver>('orm-driver-sqlite', [{ Driver: 'orm-driver-sqlite', Name: 'ox60', Filename: DB_FILE, ...options }]);
  const log = (driver as unknown as IWarnings).Log;
  const warnings: string[] = [];
  // an own property over the shared logger's method, removed again below
  log.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
  try {
    await driver.connect();
  } finally {
    Reflect.deleteProperty(log, 'warn');
    await driver.disconnect();
  }
  return warnings;
}

describe('Sqlite - a connection Database the read handles cannot see', function () {
  this.timeout(20000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(removeDbFiles);

  after(() => {
    removeDbFiles();
    DI.clearCache();
  });

  it('warns at connect, naming Pool.Max: 1, when Database names an attached database and read handles are open', async () => {
    const warnings = await warningsAtConnect({ Database: 'archive', Pool: { Max: 2 } });

    expect(warnings).to.have.length(1);
    expect(warnings[0]).to.contain('archive').and.to.contain('Pool.Max: 1').and.to.contain('ox60');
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
