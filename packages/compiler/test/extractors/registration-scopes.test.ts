import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../../src/context.js';
import { extractConfigModules } from '../../src/extractors/config.js';
import { extractServices } from '../../src/extractors/services.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { analyzePackage } from '../../src/analyze-package.js';
import { mergeFragments, publishedManifest } from '@spinajs/manifest';
import { forwarderReads } from '../../src/extractors/schema-forwarders.js';
import { forwarderPrograms } from '../helpers/forwarder-programs.js';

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
    it('reads a cycle until its result stops growing: each level of the nested options is checked', () => {
      expect(lines.filter((l) => l === 100)).to.have.length(3);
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
    it('notes at each call of a function whose cycle-built paths were cut, and of one that reads its result', () => {
      const notes = ctx.diagnostics.filter((d) => d.code === 'CMP001' && d.message.startsWith('schema forwarding'));
      const cut = (callee: string): string => `schema forwarding through ${callee} is cut inside a cycle: deeper levels are not checked`;
      expect(notes.map((d) => [d.source?.line, d.message])).to.deep.equal([
        [53, cut('nestedB')],
        [58, cut('nestedA')],
        [100, cut('nestedA')],
      ]);
    });
    it('reports nothing else', () => {
      expect(lines).to.deep.equal([11, 77, 82, 86, 88, 89, 90, 91, 92, 95, 97, 99, 100, 100, 100, 118, 119, 120, 121, 133, 134, 138, 147, 155]);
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
    it('notes nothing where the cycle is read to its end', () => {
      expect(notes).to.deep.equal([]);
    });
    it('checks every schema a function passes on through a cycle still being read', () => {
      const pendingCtx = createContext(loaded, 'registration-scopes', 'test/fixtures/registration-scopes');
      extractConfigModules(pendingCtx, fileOf('src/pending-reader.ts'));
      expect(pendingCtx.diagnostics.filter((d) => d.code === 'CFG010').map((d) => d.source?.line)).to.deep.equal([4, 4, 5, 5]);
      expect(pendingCtx.diagnostics.filter((d) => d.code === 'CMP001')).to.deep.equal([]);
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

  describe('CFG010 through a cycle whose functions call each other twice', () => {
    const ctx = createContext(loaded, 'registration-scopes', 'test/fixtures/registration-scopes');
    const before = forwarderReads.count;
    extractConfigModules(ctx, fileOf('src/diamond.ts'));
    const reads = forwarderReads.count - before;

    it('checks the call at the end of the chain', () => {
      expect(ctx.diagnostics.filter((d) => d.code === 'CFG010').map((d) => d.source?.line)).to.deep.equal([78]);
    });
    it('reads each of the 15 functions a bounded number of times, not once per path through the cycle', () => {
      expect(reads).to.be.at.most(15 * 2);
    });
  });

  describe('CFG010 through cycles that build paths or rotate parameters', () => {
    const extract = (name: string): { lines: Array<number | undefined>; notes: Array<number | undefined>; modules: string[]; reads: number; ms: number } => {
      const ctx = createContext(loaded, 'registration-scopes', 'test/fixtures/registration-scopes');
      const before = forwarderReads.count;
      const started = performance.now();
      const modules = extractConfigModules(ctx, fileOf(name)).map((m) => `${m.module}@${m.source?.line}`);
      return {
        lines: ctx.diagnostics.filter((d) => d.code === 'CFG010').map((d) => d.source?.line),
        notes: ctx.diagnostics.filter((d) => d.code === 'CMP001' && d.message.startsWith('schema forwarding')).map((d) => d.source?.line),
        modules,
        reads: forwarderReads.count - before,
        ms: performance.now() - started,
      };
    };

    it('ends on forwarders that wrap and unwrap options around a cycle', () => {
      expect(extract('src/hang.ts').reads).to.be.at.most(300);
    });
    it('reads a cycle to its fixpoint: each of five rotated arguments is checked', () => {
      expect(extract('src/rotation.ts').lines).to.deep.equal([9, 9, 9, 9, 9]);
    });
    it('keeps the results of functions that do not read a restarting cycle head', () => {
      const { lines, reads } = extract('src/self-diamond.ts');
      expect(lines).to.deep.equal([68, 68]);
      expect(reads).to.be.at.most(50);
    });
    it('does not settle a result read from a cycle head that still waits on an outer one', () => {
      expect(extract('src/nested-cycles.ts').lines).to.deep.equal([4, 4, 4, 5, 5, 6, 6, 6, 7, 7, 7, 8, 8, 8]);
    });
    it('does not let a result wait on a frame that is done once another frame takes its place', () => {
      expect(extract('src/reused-frame.ts').lines).to.deep.equal([4, 4, 4, 5, 5, 6, 6, 6, 7, 7, 7, 8, 8, 9, 9, 9]);
    });
    it('keeps a path a cycle passes on without building it, and notes no cut where none was dropped', () => {
      const { lines, notes } = extract('src/kept-paths.ts');
      expect(lines).to.deep.equal([18, 19, 20]);
      expect(notes).to.deep.equal([]);
    });
    it('notes a call of a function that reads the result of one that cut a path', () => {
      const { lines, notes } = extract('src/cut-reader.ts');
      expect(lines).to.deep.equal([13, 13, 13, 13, 13, 14, 14, 14, 14, 14]);
      expect(notes).to.deep.equal([4, 7, 10, 13, 14]);
    });
    for (const [name, first] of [
      ['cut-empty', 3],
      ['cut-empty-reversed', 4],
    ] as const) {
      it(`does not cut a path a function writes into a cycle that registers a long path (${name})`, () => {
        const { lines, notes, modules } = extract(`src/${name}.ts`);
        expect(lines).to.deep.equal([13, 14, 15]);
        expect(modules).to.deep.equal(['cut-empty@16']);
        expect(notes).to.deep.equal([first, 7, 10, 13, 14, 15, 16]);
      });
    }
    it('notes a call of a function whose read of a cut cycle came back empty', () => {
      const { lines, notes } = extract('src/relay-cut.ts');
      expect(lines).to.deep.equal([18, 19]);
      expect(notes).to.deep.equal([3, 6, 10, 13, 16, 17, 18, 19]);
    });
    it('keeps the 256 shortest paths a walker over many properties builds, and one long step a function writes into its cycle', () => {
      const { lines, notes, reads, ms } = extract('src/walker.ts');
      expect(lines).to.deep.equal([11, 11, 12, 12, 12, 12, 12, 17, 17]);
      expect(notes).to.deep.equal([6, 7, 8, 9, 11, 12, 15, 17]);
      expect(reads).to.be.at.most(15);
      expect(ms).to.be.below(2000);
    });
  });

  describe('CFG010 over random cycles of forwarders with member paths', function () {
    this.timeout(120_000);
    const dir = mkdtempSync(join(tmpdir(), 'spinajs-forwarders-'));
    after(() => rmSync(dir, { recursive: true, force: true }));

    it('runs through the first 50 programs of seed 7 within a read budget', () => {
      const programs = forwarderPrograms(50, 7, true);
      for (const { name, text } of programs) writeFileSync(join(dir, name), text);
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2021', module: 'node16', moduleResolution: 'node16', strict: true, noEmit: true, skipLibCheck: true, types: [] }, include: ['*.ts'] }));
      const program = createProgramFromTsconfig(join(dir, 'tsconfig.json'));
      const before = forwarderReads.count;
      for (const { name } of programs) {
        const ctx = createContext(program, 'random', dir);
        extractConfigModules(ctx, program.sourceFiles.find((f) => f.fileName.endsWith(`/${name}`))!);
      }
      // 2216 measured: a cycle keeps paths up to MAX_STEPS past its own and its registration's lengths together.
      expect(forwarderReads.count - before).to.be.at.most(2300);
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
