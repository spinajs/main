import { expect } from 'chai';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { packageList, ts } from '@spinajs/compiler-api';
import { analyzePackage } from '../../src/analyze-package.js';
import { createContext } from '../../src/context.js';
import { checkNPlusOne } from '../../src/extractors/n-plus-one.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { FIXTURES } from './support.js';

describe('marker trust in the engine', () => {
  const root = join(FIXTURES, 'own-marker');
  const loaded = createProgramFromTsconfig(join(root, 'tsconfig.json'));
  const methods = loaded.sourceFiles.flatMap((f) => f.statements.filter(ts.isClassDeclaration)).flatMap((c) => c.members.filter(ts.isMethodDeclaration));

  it('ignores a marker the application wrote on its own code and says so once per file', () => {
    const ctx = createContext(loaded, 'own-marker-app', root);
    expect(methods.map((m) => ctx.markers.declaration(m, 'authz-scope'))).to.deep.equal([undefined, undefined]);
    const notes = ctx.diagnostics.filter((d) => d.code === 'PLG010');
    expect(notes).to.have.length(1);
    expect(notes[0].severity).to.equal('info');
    expect(notes[0].source?.file).to.equal('src/index.ts');
    expect(notes[0].message).to.equal('@spinajs markers of own-marker-app are ignored: add "own-marker-app" to spinajs.compilerPlugins in package.json to make them count');
  });

  it('honours it when the package lists itself', () => {
    const ctx = createContext(loaded, 'own-marker-app', root, { trusted: packageList(['@spinajs/*', 'own-marker-app']) });
    expect(methods.map((m) => ctx.markers.declaration(m, 'authz-scope'))).to.deep.equal(['accessible', 'accessible']);
    expect(ctx.diagnostics).to.deep.equal([]);
  });
});

describe('marker trust in the passes', () => {
  const root = 'test/fixtures/pkg-n-plus-one';

  it('the N+1 pass reads markers through the context', () => {
    const loaded = createProgramFromTsconfig(`${root}/tsconfig.json`);
    const ctx = createContext(loaded, 'pkg-n-plus-one', root);
    const flow = loaded.sourceFiles.find((f) => f.fileName.endsWith('/src/flow.ts'));
    if (flow === undefined) throw new Error('fixture changed');
    checkNPlusOne(ctx, flow);
    expect(ctx.diagnostics.filter((d) => d.code === 'PLG010').map((d) => d.source?.file)).to.deep.equal(['src/augment.d.ts']);
  });

  it('analyzePackage hands the package list to the context', async () => {
    const fragment = await analyzePackage({ tsconfig: `${root}/tsconfig.json`, packageRoot: root });
    expect(fragment.diagnostics.filter((d) => d.code === 'PLG010')).to.deep.equal([]);
  });

  // The flow and tenancy passes have no fixture with an own-marked member; one reader per compile is what keeps them on the list.
  it('builds the marker reader in one place, the context', () => {
    const sources = readdirSync('src', { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.ts'));
    const readers = sources.filter((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8').includes('createMarkerReader('));
    expect(readers.map((entry) => entry.name)).to.deep.equal(['context.ts']);
  });
});
