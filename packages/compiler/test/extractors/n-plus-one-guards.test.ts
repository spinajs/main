import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { readPluginList } from '@spinajs/compiler-api';
import { createContext } from '../../src/context.js';
import { checkNPlusOne } from '../../src/extractors/n-plus-one.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('N+1: a member the relation classes declare needs no populate', () => {
  const GUARDS = 'test/fixtures/pkg-n-plus-one/src/guards.ts';
  const loaded = createProgramFromTsconfig('test/fixtures/pkg-n-plus-one/tsconfig.json');
  const ctx = createContext(loaded, 'pkg-n-plus-one', 'test/fixtures/pkg-n-plus-one', { trusted: readPluginList('test/fixtures/pkg-n-plus-one') });
  checkNPlusOne(ctx, loaded.sourceFiles.find((f) => f.fileName.endsWith('guards.ts'))!);
  const found = ctx.diagnostics.filter((d) => d.code === 'ORM101').map((d) => d.source?.line ?? 0).sort((a, b) => a - b);

  it('reports a read of loaded rows, and nothing for update(), junction() and the other own members', () => {
    const marked = readFileSync(GUARDS, 'utf8').split('\n').flatMap((text, i) => (text.includes('// expect ORM101') ? [i + 1] : []));
    expect(marked).to.have.length(2);
    expect(found).to.deep.equal(marked);
  });
});

describe('N+1: the guards are read from the orm classes of the relation', () => {
  const CLASSES = 'test/fixtures/pkg-n-plus-one/src/guard-classes.ts';
  const loaded = createProgramFromTsconfig('test/fixtures/pkg-n-plus-one/tsconfig.json');
  const ctx = createContext(loaded, 'pkg-n-plus-one', 'test/fixtures/pkg-n-plus-one', { trusted: readPluginList('test/fixtures/pkg-n-plus-one') });
  checkNPlusOne(ctx, loaded.sourceFiles.find((f) => f.fileName.endsWith('guard-classes.ts'))!);
  const found = ctx.diagnostics.filter((d) => d.code === 'ORM101').map((d) => d.source?.line ?? 0).sort((a, b) => a - b);

  it('takes no name list: TargetModelDescriptor is a guard, so is a member of an optional relation or of one typed as populated, and an application subclass named Relation adds none', () => {
    const marked = readFileSync(CLASSES, 'utf8').split('\n').flatMap((text, i) => (text.includes('// expect ORM101') ? [i + 1] : []));
    expect(marked).to.have.length(1);
    expect(found).to.deep.equal(marked);
  });
});
