import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractMigrations } from '../../src/extractors/migrations.js';
import { fixtureProgram } from '../helpers/fixture-programs.js';

describe('extractMigrations', () => {
  const loaded = fixtureProgram('pkg-basic');
  const ctx = createContext(loaded, 'pkg-basic', 'test/fixtures/pkg-basic');
  const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('migration.ts'))!;

  it('connection, env and file', () => {
    expect(extractMigrations(ctx, file)).to.deep.equal([
      {
        id: 'pkg-basic:Posts_2026_01_01_00_00_00',
        className: 'Posts_2026_01_01_00_00_00',
        connection: 'default',
        env: ['test'],
        file: 'src/migration.ts',
        source: { file: 'src/migration.ts', line: 3, col: 1, package: 'pkg-basic' },
      },
    ]);
  });
});
