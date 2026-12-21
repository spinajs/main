import 'mocha';
import { expect } from 'chai';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Migration, Model, ModelBase, Orm, OrmDriver, OrmMigration, Primary, QueryContext } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

import { TestConfiguration } from './common.js';
import { IntlResource, Translatable, Translate } from '../src/index.js';
import type { TranslatableRow } from '../src/index.js';
import './migrations/Test_2022_06_28_01_13_00.js';

@Migration('sqlite')
export class LangCarrier_2026_12_08_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('lang_carrier', (table) => {
      table.int('Id').primaryKey().notNull();
      table.string('Text', 32);
      table.string('Language', 8);
    });
    await connection.insert().into('lang_carrier').values({ Id: 1, Text: 'witaj', Language: 'en_GB' });
  }

  public async down(): Promise<void> {}
}

// A table with a Language column: an ordinary column, not the language a row holds.
@Translatable()
@Connection('sqlite')
@Model('lang_carrier')
class LangCarrier extends ModelBase<LangCarrier> {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];
  declare TranslationLanguage?: string;

  @Primary()
  public Id: number;

  @Translate()
  public Text: string;
}

async function storedRow(id: number) {
  const rows = (await driver().executeOnDb(`SELECT Text, Language FROM lang_carrier WHERE Id = ${id}`, [], QueryContext.Select)) as { Text: string; Language: string | null }[];
  return rows[0];
}

function driver(): SqliteOrmDriver {
  return DI.get(Orm)!.Connections.get('sqlite') as SqliteOrmDriver;
}

/** The SQL `fn` sends. */
async function sqlOf(fn: () => PromiseLike<unknown>): Promise<string[]> {
  const sent: string[] = [];
  const original = driver().execute.bind(driver());
  driver().execute = (builder) => {
    const compiled = builder.toDB();
    for (const c of Array.isArray(compiled) ? compiled : [compiled]) sent.push(c.expression ?? '');
    return original(builder);
  };
  try {
    await fn();
  } finally {
    driver().execute = original;
  }
  return sent;
}

describe('TranslationLanguage is not a column', function () {
  this.timeout(60000);

  before(() => {
    DI.register(TestConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await migrateTestDatabase();
  });

  afterEach(() => {
    DI.clearCache();
  });

  it('is not written by an insert or an update', async () => {
    const row = new LangCarrier({ Id: 2, Text: 'nowy' });
    row.setLanguage('pl_PL');

    const inserted = await sqlOf(() => row.insert());
    row.Text = 'zmiana';
    const updated = await sqlOf(() => row.update());

    expect([...inserted, ...updated].filter((sql) => sql.includes('lang_carrier'))).to.have.length.greaterThan(0);
    expect([...inserted, ...updated].join('\n')).to.not.contain('TranslationLanguage');
    const stored = (await driver().executeOnDb('SELECT Language FROM lang_carrier WHERE Id = 2', [], QueryContext.Select)) as { Language: string | null }[];
    expect(stored[0].Language).to.eq(null);
  });

  it('is not emitted by dehydrate()', async () => {
    const row = await LangCarrier.where('Id', 1).first();
    row.setLanguage('en_GB');

    expect(row.dehydrate()).to.deep.eq({ Id: 1, Text: 'witaj', Language: 'en_GB' });
  });

  it('is not written by an update in another language', async () => {
    const row = await LangCarrier.where('Id', 1).first();
    row.setLanguage('en_GB');
    row.Text = 'hello';

    const sql = await sqlOf(() => row.update());

    expect(sql.some((s) => s.includes('intl_resources'))).to.eq(true);
    expect(sql.join('\n')).to.not.contain('Language');
    expect(await storedRow(1)).to.deep.eq({ Text: 'witaj', Language: 'en_GB' });
  });

  it('is not taken from a row: an update in the default language writes the row', async () => {
    const row = await LangCarrier.where('Id', 1).first();
    expect(Reflect.get(row, 'Language')).to.eq('en_GB');
    row.Text = 'zmiana';
    await row.update();

    expect(await storedRow(1)).to.deep.eq({ Text: 'zmiana', Language: 'en_GB' });
    expect(await IntlResource.where('Resource', 'LangCarrier')).to.have.length(0);
    expect(row.TranslationLanguage).to.eq(undefined);
  });

  it('is not taken from a row by refresh()', async () => {
    const row = await LangCarrier.where('Id', 1).first();
    await row.translate('de_DE');

    await row.refresh();

    expect(row.TranslationLanguage).to.eq('de_DE');
  });

  it('is not taken from input by the constructor or fill(), as a request body reaches them', () => {
    const body: object = { Id: 3, Text: 'x', TranslationLanguage: 'en_GB' };

    expect(new LangCarrier(body).TranslationLanguage).to.eq(undefined);

    // orm-http's DbModelHydrator: new RuntimeType(), then fill(body)
    const hydrated = new LangCarrier();
    hydrated.fill(body);
    expect(hydrated.TranslationLanguage).to.eq(undefined);
    expect(hydrated.Text).to.eq('x');

    hydrated.setLanguage('pl_PL');
    hydrated.fill(body);
    expect(hydrated.TranslationLanguage).to.eq('pl_PL');
  });

  it('is not taken from update() data: an update in the default language writes the row, then and after', async () => {
    const row = await LangCarrier.where('Id', 1).first();
    const data: object = { Text: 'zmiana', TranslationLanguage: 'en_GB' };

    await row.update(data);
    row.Text = 'znowu';
    await row.update();

    expect(row.TranslationLanguage).to.eq(undefined);
    expect(await storedRow(1)).to.deep.eq({ Text: 'znowu', Language: 'en_GB' });
    expect(await IntlResource.where('Resource', 'LangCarrier')).to.have.length(0);
  });
});
