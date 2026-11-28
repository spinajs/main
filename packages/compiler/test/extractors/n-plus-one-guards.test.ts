import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { checkNPlusOne, createContext, createProgramFromTsconfig } from '../../src/index.js';

describe('N+1: a member the relation classes declare needs no populate', () => {
  const GUARDS = 'test/fixtures/pkg-n-plus-one/src/guards.ts';
  const loaded = createProgramFromTsconfig('test/fixtures/pkg-n-plus-one/tsconfig.json');
  const ctx = createContext(loaded, 'pkg-n-plus-one', 'test/fixtures/pkg-n-plus-one');
  checkNPlusOne(ctx, loaded.sourceFiles.find((f) => f.fileName.endsWith('guards.ts'))!);
  const found = ctx.diagnostics.filter((d) => d.code === 'ORM101').map((d) => d.source?.line ?? 0).sort((a, b) => a - b);

  it('reports a read of loaded rows, and nothing for update(), junction() and the other own members', () => {
    const marked = readFileSync(GUARDS, 'utf8').split('\n').flatMap((text, i) => (text.includes('// expect ORM101') ? [i + 1] : []));
    expect(marked).to.have.length(2);
    expect(found).to.deep.equal(marked);
  });
});
