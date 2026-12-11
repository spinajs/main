import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractConfigModules } from '../../src/extractors/config.js';
import { extractServices } from '../../src/extractors/services.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { analyzePackage } from '../../src/analyze-package.js';
import { mergeFragments, publishedManifest } from '@spinajs/manifest';

describe('registrations in bootstrap() and in forwarding functions', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/registration-scopes/tsconfig.json');
  const fileOf = (name: string) => loaded.sourceFiles.find((f) => f.fileName.endsWith(name))!;

  describe('bootstrap()', () => {
    const ctx = createContext(loaded, 'registration-scopes', 'test/fixtures/registration-scopes');
    const services = extractServices(ctx, fileOf('src/bootstrap.ts'));
    const cond = (n: string) => services.find((s) => s.className === n)!.condition;

    it('a registration before any return runs at every boot: no condition', () => {
      expect(cond('BeforeReturn')).to.equal(undefined);
    });
    it('a registration after an early return is dynamic', () => {
      expect(cond('AfterReturn')).to.deep.equal({ kind: 'dynamic', reason: 'after a return in bootstrap()' });
    });
    it('a return inside a nested function does not end bootstrap()', () => {
      expect(cond('AfterCallback')).to.equal(undefined);
    });
    it('a registration inside a callback stays dynamic', () => {
      expect(cond('InCallback')).to.deep.equal({ kind: 'dynamic', reason: 'inside ArrowFunction' });
    });
    it('a bootstrapper declared inside a function stays dynamic: only a call of that function registers it', () => {
      expect(cond('InFactory')).to.deep.equal({ kind: 'dynamic', reason: 'inside FunctionDeclaration' });
    });
  });

  describe('CFG010', () => {
    const ctx = createContext(loaded, 'registration-scopes', 'test/fixtures/registration-scopes');
    const modules = extractConfigModules(ctx, fileOf('src/schemas.ts'));
    const lines = ctx.diagnostics.filter((d) => d.code === 'CFG010').map((d) => d.source?.line);

    it('is not reported where a function forwards a schema from its parameter', () => {
      for (const forwarded of [11, 15, 20, 35]) expect(lines).to.not.include(forwarded);
    });
    it('is reported for a schema the function builds itself, one it loops over, and a parameter default', () => {
      expect(lines).to.include.members([26, 27, 31]);
    });
    it('checks the schema at each call of a forwarding function of the package, also through another forwarder and an options literal', () => {
      expect(lines).to.deep.equal([26, 27, 31, 39, 41, 42]);
      expect(modules.map((m) => [m.module, m.schemaId, m.source.line])).to.deep.equal([['scopes', 'spinajs/scopes', 40]]);
    });
  });

  describe('CFG010 at calls of forwarding functions', () => {
    const ctx = createContext(loaded, 'registration-scopes', 'test/fixtures/registration-scopes');
    const modules = extractConfigModules(ctx, fileOf('src/forwarders.ts'));
    const lines = ctx.diagnostics.filter((d) => d.code === 'CFG010').map((d) => d.source?.line);

    it('checks a parameter default at the forwarder: an empty list registers nothing, a bad literal warns', () => {
      expect(lines).to.not.include(7);
      expect(lines).to.include(11);
    });
    it('reads nothing from an omitted argument, nor from arguments after a spread', () => {
      for (const silent of [83, 84, 85, 87]) expect(lines).to.not.include(silent);
    });
    it('follows rest parameters, overloads, recursion, a cycle entered at either function, this-calls, shorthand properties and constructors', () => {
      expect(lines).to.include.members([77, 82, 86, 88, 89, 90, 91, 92, 95]);
      expect(modules.map((m) => [m.module, m.source.line])).to.deep.equal([['forwarded', 88], ['forwarded', 94], ['deep', 118]]);
    });
    it('follows a cycle at least once from the function a call enters it at, and notes each call of a function that may miss more', () => {
      expect(lines.filter((l) => l === 100)).to.have.length(2);
      const notes = ctx.diagnostics.filter((d) => d.code === 'CMP001' && d.message.startsWith('schema forwarding'));
      const once = (callee: string): string => `schema forwarding through ${callee} is followed once around a cycle`;
      expect(notes.map((d) => [d.source?.line, d.message])).to.deep.equal([
        [35, once('recursive')],
        [40, once('cycleB')],
        [44, once('cycleA')],
        [53, once('nestedB')],
        [58, once('nestedA')],
        [90, once('recursive')],
        [91, once('cycleA')],
        [92, once('cycleB')],
        [100, once('nestedA')],
        [143, once('deepCycle')],
        [147, once('deepCycle')],
      ]);
    });
    it('skips a spread element of a list literal and still checks the other elements', () => {
      expect(lines).to.include(99);
    });
    it('checks a registration in a callback where it is, as no call of the callback can be found', () => {
      expect(lines).to.include(97);
    });
    it('follows a path of any length that no cycle builds, also through a wrapper', () => {
      expect(lines).to.include.members([118, 155]);
    });
    it('forwards a parameter named by a shorthand property', () => {
      expect(lines).to.include(119);
    });
    it('checks a registration that is the body of an arrow function, named or a callback', () => {
      expect(lines).to.include.members([120, 121]);
    });
    it('forwards a parameter that a function passes on whole, as a list or as options', () => {
      expect(lines).to.include.members([133, 134]);
    });
    it('checks a parenthesized arrow body', () => {
      expect(lines).to.include(138);
    });
    it('reports nothing else', () => {
      expect(lines).to.deep.equal([11, 77, 82, 86, 88, 89, 90, 91, 92, 95, 97, 99, 100, 100, 118, 119, 120, 121, 133, 134, 138, 147, 155]);
    });
  });

  describe('CFG010 through a cycle, whichever of its functions is read first', () => {
    const ctx = createContext(loaded, 'registration-scopes', 'test/fixtures/registration-scopes');
    const modules = extractConfigModules(ctx, fileOf('src/cycle-order.ts'));
    const notes = ctx.diagnostics.filter((d) => d.code === 'CMP001' && d.message.startsWith('schema forwarding'));

    it('checks a call of each function of the cycle and of a wrapper around it, and keeps the module a wrapper call registers', () => {
      expect(ctx.diagnostics.filter((d) => d.code === 'CFG010').map((d) => d.source?.line)).to.deep.equal([17, 18, 19]);
      expect(modules.map((m) => [m.module, m.source.line])).to.deep.equal([['wrapped', 20]]);
    });
    it('notes a call of a function that reads a noted one, and none of a recursive function that forwards nothing', () => {
      expect(notes.map((d) => d.source?.line)).to.deep.equal([4, 8, 13, 17, 18, 19, 20]);
    });
    it('reads again a function that read a result of a cycle still being read, and notes its calls', () => {
      const pendingCtx = createContext(loaded, 'registration-scopes', 'test/fixtures/registration-scopes');
      extractConfigModules(pendingCtx, fileOf('src/pending-reader.ts'));
      expect(pendingCtx.diagnostics.filter((d) => d.code === 'CFG010').map((d) => d.source?.line)).to.deep.equal([4, 5, 5]);
      const pendingNotes = pendingCtx.diagnostics.filter((d) => d.code === 'CMP001' && d.message.startsWith('schema forwarding'));
      expect(pendingNotes.map((d) => d.source?.line)).to.deep.equal([4, 5, 9, 10, 15, 19]);
    });
  });

  describe('CFG010 through a shorthand property of an imported schema', () => {
    const ctx = createContext(loaded, 'registration-scopes', 'test/fixtures/registration-scopes');
    const modules = extractConfigModules(ctx, fileOf('src/shorthand-import.ts'));

    it('records the module of the imported schema at the call', () => {
      expect(ctx.diagnostics.filter((d) => d.code === 'CFG010')).to.deep.equal([]);
      expect(modules.map((m) => [m.module, m.source.line])).to.deep.equal([['imported', 5]]);
    });
  });

  describe('a controller override registered in bootstrap()', function () {
    this.timeout(120_000);

    it('publishes the subclass with its own and inherited routes in place of the base, as the runtime mounts it', async () => {
      const fragment = await analyzePackage({ tsconfig: 'test/fixtures/registration-scopes/tsconfig.json', packageRoot: 'test/fixtures/registration-scopes' });
      const manifest = mergeFragments(fragment, [], { app: { name: 'registration-scopes', version: '1.0.0', root: '.', outDir: 'lib' }, packages: [], generatedAt: '2026-01-01T00:00:00.000Z' });
      const published = publishedManifest(manifest).controllers.map((c) => [c.className, c.routes.map((r) => r.fullPath)]);
      expect(published).to.deep.equal([['AuditedItemsController', ['/items/list', '/items/audit']]]);
    });
  });
});
