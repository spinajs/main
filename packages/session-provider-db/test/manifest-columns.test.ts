import 'mocha';
import { fileURLToPath } from 'node:url';
import { expect } from 'chai';
import { analyzePackage } from '@spinajs/compiler';
import { columnDrift, sqlDialectOf } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { bootStore, disposeStore, sessionConnection } from './support.js';

describe('the DbSession columns the manifest lists', function () {
  this.timeout(60000);

  after(async () => {
    await disposeStore();
  });

  it('are the columns of the migrated table, and the nullable ones are nullable in both', async () => {
    const packageRoot = fileURLToPath(new URL('../', import.meta.url));
    const { models } = await analyzePackage({ tsconfig: `${packageRoot}tsconfig.build.json`, packageRoot, declaredDirsOnly: true });
    await bootStore();
    const connection = await sessionConnection();
    const live = await connection.schema().tableInfo('user_sessions');

    const [model] = models;
    expect(model.className).to.equal('DbSession');
    const drift = columnDrift(model, live, sqlDialectOf(SqliteOrmDriver), connection.Options.Name);
    expect(drift.map((d) => d.message)).to.deep.equal([]);
  });
});
