import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractModels } from '../../src/extractors/models.js';
import { fixtureProgram } from '../helpers/fixture-programs.js';

describe('the column family of a @Set() column', () => {
  const loaded = fixtureProgram('unit');
  const ctx = createContext(loaded, 'unit', 'test/fixtures/unit');
  const [tagged] = extractModels(ctx, loaded.sourceFiles.find((f) => f.fileName.endsWith('set-column.ts'))!);
  const sqlOf = (name: string) => tagged.columns.find((c) => c.name === name)?.sql;

  it('is text, as the converter stores it; an undecorated array stays json', () => {
    expect(sqlOf('Labels')).to.deep.equal({ family: 'text', inferred: true });
    expect(sqlOf('Extra')).to.deep.equal({ family: 'json', inferred: true });
  });

  it('comes from the decorator: a property typed as the JavaScript Set stays json', () => {
    expect(sqlOf('Unique')).to.deep.equal({ family: 'json', inferred: true });
  });
});
