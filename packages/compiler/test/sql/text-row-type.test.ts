import 'mocha';
import { expect } from 'chai';
import type { ColumnFamily, Manifest, ModelColumn, ModelSqlQuery, SqlDialectProfile, SqlRowColumn } from '@spinajs/manifest';
import { analyzeSql, GENERIC_SQL_DIALECT } from '../../src/sql/index.js';
import { columnRowType } from '../../src/sql/resolve.js';
import { MSSQL, MYSQL, PG, SQLITE } from './profiles.js';

const PROFILES: Record<string, SqlDialectProfile> = { mysql: MYSQL, postgres: PG, sqlite: SQLITE, mssql: MSSQL, generic: GENERIC_SQL_DIALECT };
const column = (text: string, family: ColumnFamily, name = 'c'): ModelColumn => ({ name, type: { text }, primary: false, nullable: false, sql: { family } });
const rowTypes = (text: string, family: ColumnFamily): Record<string, string> =>
  Object.fromEntries(Object.entries(PROFILES).map(([name, profile]) => [name, columnRowType(column(text, family), profile).ts]));
const everywhere = (ts: string): Record<string, string> => Object.fromEntries(Object.keys(PROFILES).map((name) => [name, ts]));

describe('the raw-SQL row type of a text column whose property is a list', () => {
  for (const text of ['string[]', 'readonly string[]', 'Array<string>', 'ReadonlyArray<string>', 'string[] | null', 'Array<string | null> | undefined', '("a" | "b")[]', '(() => string)[] | null']) {
    it(`reads ${text} in a text column as string on every profile`, () => {
      expect(rowTypes(text, 'text')).to.deep.equal(everywhere('string'));
    });
  }

  it('leaves a named alias unknown, an inline literal union and a plain string as they are', () => {
    expect(rowTypes('JobStatus', 'text')).to.deep.equal(everywhere('unknown'));
    expect(rowTypes('"a" | "b"', 'text')).to.deep.equal(everywhere('"a" | "b"'));
    expect(rowTypes('string', 'text')).to.deep.equal(everywhere('string'));
  });

  it('reads a list in a json column as before: by the profile', () => {
    expect(rowTypes('string[]', 'json')).to.deep.equal({ mysql: 'unknown', postgres: 'unknown', sqlite: 'string', mssql: 'string', generic: 'unknown' });
  });

  it('leaves a list in a column of another family that no profile declares unknown', () => {
    expect(rowTypes('string[]', 'enum')).to.deep.equal(everywhere('unknown'));
  });

  it('lets a profile that declares the text family win', () => {
    const profile: SqlDialectProfile = { ...GENERIC_SQL_DIALECT, families: { ...GENERIC_SQL_DIALECT.families, text: 'Buffer' } };
    expect(columnRowType(column('string[]', 'text'), profile).ts).to.equal('Buffer');
  });
});

describe('a @Set() column in a checked sql<R> template', () => {
  const source = { file: 'src/queries.ts', line: 7, col: 3, package: 'app' };
  const manifest = {
    models: [{ id: 'app:Tagged', className: 'Tagged', tableName: 'tagged', columns: [column('number', 'integer', 'Id'), column('string[]', 'text', 'Labels'), column('JobStatus', 'text', 'Status')], relations: [], source }],
  } as unknown as Manifest;
  const check = (text: string, declaredColumns: SqlRowColumn[]) => {
    const query: ModelSqlQuery = { id: 'src/queries.ts:7:3', text, placeholders: 0, dynamic: false, source, declaredColumns };
    return analyzeSql(query, manifest, SQLITE);
  };
  const problems = (text: string, declaredColumns: SqlRowColumn[]): string[] => check(text, declaredColumns).problems.map((p) => `${p.code} ${p.message}`);

  it('returns the stored string, which a declared string matches and the ESLint fix writes', () => {
    expect(problems('SELECT Labels FROM tagged', [{ name: 'Labels', ts: 'string', nullable: false }])).to.deep.equal([]);
    expect(check('SELECT Labels FROM tagged', [{ name: 'Labels', ts: 'string', nullable: false }]).row).to.deep.equal([{ name: 'Labels', ts: 'string', nullable: false }]);
  });

  it('reports a row that declares the list the property holds', () => {
    expect(problems('SELECT Labels FROM tagged', [{ name: 'Labels', ts: 'string[]', nullable: false }])).to.deep.equal(['SQL005 sql<…> row differs from the query: Labels is string, declared string[]']);
  });

  it('accepts the model\'s own named alias for a text column', () => {
    expect(problems('SELECT Status FROM tagged', [{ name: 'Status', ts: 'JobStatus', nullable: false }])).to.deep.equal([]);
  });
});
