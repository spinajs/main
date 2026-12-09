import { expect } from 'chai';
import { join } from 'node:path';
import { ts } from '@spinajs/compiler-api';
import { createContext, pluginContext, type ExtractorContext } from '../../src/context.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { APP_PACKAGES, install } from './support.js';

describe('the plugin context of the engine', () => {
  const root = install('app', APP_PACKAGES);
  const loaded = createProgramFromTsconfig(join(root, 'tsconfig.json'));
  const ctx = createContext(loaded, 'plugins-app', root);
  const invoice = ctx.sourceFiles.flatMap((f) => f.statements.filter(ts.isClassDeclaration)).find((c) => c.name?.text === 'Invoice');
  if (invoice === undefined) throw new Error('fixture changed');

  it('lists the package sources sorted by file name and starts with no sections', () => {
    const files = ctx.sourceFiles.map((f) => f.fileName);
    expect(files).to.deep.equal([...files].sort());
    expect(files.some((f) => f.endsWith('/src/index.ts'))).to.equal(true);
    expect(ctx.sections).to.deep.equal({});
  });

  it('finds the declaration an entry was read from by its source', () => {
    const source = ctx.sourceRef(invoice);
    expect(ctx.nodeAt(source, ts.isClassDeclaration)).to.equal(invoice);
    expect(ctx.nodeAt(source, ts.isMethodDeclaration)).to.equal(undefined);
    const member = invoice.members.find(ts.isPropertyDeclaration);
    expect(member && ctx.nodeAt(ctx.sourceRef(member), ts.isPropertyDeclaration)).to.equal(member);
    expect(ctx.nodeAt({ ...source, package: '@fixture/one' }, ts.isClassDeclaration)).to.equal(undefined);
    expect(ctx.nodeAt({ ...source, file: 'src/none.ts' }, ts.isClassDeclaration)).to.equal(undefined);
    expect(ctx.nodeAt({ ...source, line: 999 }, ts.isClassDeclaration)).to.equal(undefined);
  });

  it('reads the validated fragment of a dependency', () => {
    expect(ctx.dependencyFragment('@fixture/with-fragment')?.package.name).to.equal('@fixture/with-fragment');
    expect(ctx.dependencyFragment('plain-dep')).to.equal(undefined);
    expect(ctx.dependencyFragment('not-installed')).to.equal(undefined);
  });

  it('publishes a schema and finds it, and a derived one, by id', () => {
    ctx.publishSchema('spinajs/plugins-app/Explicit', { type: 'string' });
    expect(ctx.schema('spinajs/plugins-app/Explicit')).to.deep.equal({ type: 'string' });
    expect(ctx.schemas['spinajs/plugins-app/Explicit']).to.deep.equal({ type: 'string' });
    const ref = ctx.typeRef(ctx.checker.getTypeAtLocation(invoice), invoice);
    expect(ref.schema && ctx.schema(ref.schema)).to.have.property('type', 'object');
    expect(ctx.schema('spinajs/plugins-app/None')).to.equal(undefined);
  });

  it('gives each plugin its own sections and computes a value once per plugin', () => {
    let runs = 0;
    const compute = (own: ExtractorContext): string => `${own.packageName}:${++runs}`;
    const first = pluginContext(ctx, { models: [] });
    const second = pluginContext(ctx, {});
    expect(first.once(compute)).to.equal('plugins-app:1');
    expect(first.once(compute)).to.equal('plugins-app:1');
    expect(second.once(compute)).to.equal('plugins-app:2');
    expect(first.sections).to.deep.equal({ models: [] });
    expect(second.sections).to.deep.equal({});
    expect(first.diagnostics).to.equal(ctx.diagnostics);
  });
});
