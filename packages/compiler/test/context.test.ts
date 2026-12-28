import { expect } from 'chai';
import ts from 'typescript';
import { createContext } from '../src/context.js';
import { createProgramFromTsconfig } from '../src/program.js';
import { fixtureProgram } from './helpers/fixture-programs.js';

const loaded = fixtureProgram('unit');
const ctx = createContext(loaded, 'unit', 'test/fixtures/unit');
const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('context.ts'))!;
const cls = (name: string) => file.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name)!;
const method = (c: ts.ClassDeclaration, name: string) => c.members.find((m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && (m.name as ts.Identifier).text === name)!;
const returnOf = (m: ts.MethodDeclaration) => ctx.checker.getReturnTypeOfSignature(ctx.checker.getSignatureFromDeclaration(m)!);

describe('ExtractorContext', () => {
  it('sourceRef is package-relative with forward slashes and 1-based line', () => {
    expect(ctx.sourceRef(cls('Base'))).to.deep.equal({ file: 'context.ts', line: 1, col: 1, package: 'unit' });
  });
  // The unit fixture has no package.json of its own: its classes belong to the nearest named one above it.
  const OWN = '@spinajs/compiler';

  it('isSubclassOf walks the whole chain of base classes, without the class itself', () => {
    expect(ctx.isSubclassOf(cls('Leaf'), 'Base', OWN)).to.be.true;
    expect(ctx.isSubclassOf(cls('Base'), 'Leaf', OWN)).to.be.false;
    expect(ctx.isSubclassOf(cls('Base'), 'Base', OWN)).to.be.false;
  });
  it('isSubclassOf matches the base by the package that declares it', () => {
    expect(ctx.isSubclassOf(cls('Leaf'), 'Base', '@spinajs/http')).to.be.false;
  });
  it('isSubclassOf does not throw on a base that is a non-class object type', () => {
    const casted = loaded.sourceFiles.find((f) => f.fileName.endsWith('casted-base.ts'))!;
    const weird = casted.statements.find((st): st is ts.ClassDeclaration => ts.isClassDeclaration(st))!;
    expect(ctx.isSubclassOf(weird, 'Base', OWN)).to.be.false;
  });
  it('typeRef unwraps Promise and Ok', () => {
    const svc = cls('Svc');
    expect(ctx.typeRef(returnOf(method(svc, 'one')), svc).text).to.equal('Dto');
    expect(ctx.typeRef(returnOf(method(svc, 'two')), svc).text).to.equal('Dto[]');
    expect(ctx.typeRef(returnOf(method(svc, 'three')), svc).text).to.equal('void');
  });
  it('does not unwrap a class that only shares the name of an http response', () => {
    const lookalike = cls('Lookalike');
    expect(ctx.typeRef(returnOf(method(lookalike, 'made')), lookalike).text).to.equal('Created<Dto>');
  });
  it('diagnostics carry severity and source', () => {
    ctx.warn('X001', 'hello', cls('Base'));
    expect(ctx.diagnostics.at(-1)).to.deep.equal({ code: 'X001', severity: 'warning', message: 'hello', source: { file: 'context.ts', line: 1, col: 1, package: 'unit' } });
  });

  describe('schema derivation', () => {
    const inner = createContext(loaded, 'unit', 'test/fixtures/unit/inner');
    const innerFile = loaded.sourceFiles.find((f) => f.fileName.endsWith('foreign-use.ts'))!;
    const variable = (name: string) => {
      for (const st of innerFile.statements) {
        if (!ts.isVariableStatement(st)) continue;
        const decl = st.declarationList.declarations.find((d) => (d.name as ts.Identifier).text === name);
        if (decl) return decl;
      }
      throw new Error(name);
    };
    const typeOf = (name: string) => inner.checker.getTypeAtLocation(variable(name));

    it('locates diagnostics of a type declared outside the package at the use site and names the type', () => {
      inner.typeRef(typeOf('used'), variable('used'));
      const diagnostic = inner.diagnostics.find((d) => d.code === 'SCH001')!;
      expect(diagnostic.source).to.deep.equal({ file: 'foreign-use.ts', line: 3, col: 14, package: 'unit' });
      expect(diagnostic.message).to.include('Foreign');
    });
    it('warns SCH005 when one hint names two different schemas, and stays silent for identical ones', () => {
      inner.typeRef(typeOf('other'), variable('other'), 'Hinted');
      inner.typeRef(typeOf('other'), variable('other'), 'Hinted');
      expect(inner.diagnostics.filter((d) => d.code === 'SCH005')).to.deep.equal([]);
      inner.typeRef(typeOf('another'), variable('another'), 'Hinted');
      const collisions = inner.diagnostics.filter((d) => d.code === 'SCH005');
      expect(collisions).to.have.length(1);
      expect(collisions[0].message).to.include('spinajs/unit/Hinted');
    });
  });
});

describe('ExtractorContext.isSubclassOf across install layouts', () => {
  const layouts = createProgramFromTsconfig('test/fixtures/subclass-layouts/tsconfig.json');
  const at = createContext(layouts, 'layouts', 'test/fixtures/subclass-layouts');
  const source = layouts.sourceFiles.find((f) => f.fileName.endsWith('classes.ts'))!;
  const of = (name: string) => source.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name)!;
  const NAMES = ['Direct', 'ViaBarrel', 'ViaRenamedBarrel', 'ViaDuplicate', 'ViaVendored', 'ViaShim', 'ViaFork', 'Unrelated'];

  it('matches the framework class through a barrel and in a second install, and names the class it does not match', () => {
    const matched = NAMES.map((n) => [n, at.isSubclassOf(of(n), 'BaseController', '@spinajs/http')]);
    // asked twice, as the controller extractor does: one diagnostic per class
    for (const n of NAMES) at.isSubclassOf(of(n), 'BaseController', '@spinajs/http');

    expect(matched).to.deep.equal([
      ['Direct', true],
      ['ViaBarrel', true],
      ['ViaRenamedBarrel', true],
      ['ViaDuplicate', true],
      ['ViaVendored', false],
      ['ViaShim', false],
      ['ViaFork', false],
      ['Unrelated', false],
    ]);
    const lines = at.diagnostics.filter((d) => d.code === 'CMP011').map((d) => `${d.severity} ${d.message}`);
    expect(lines).to.have.length(3);
    expect(lines[0]).to.equal('info ViaVendored extends a class named BaseController declared in @spinajs/compiler, not the one of @spinajs/http: it is not treated as one');
    // The shim's owner is a file of the fixture: no package.json above it names a package other than the compiler's own.
    expect(lines[1]).to.match(/^info ViaShim extends a class named BaseController declared in \S+, not the one of @spinajs\/http: it is not treated as one$/);
    expect(lines[2]).to.equal('info ViaFork extends a class named BaseController declared in @acme/http-patched, not the one of @spinajs/http: it is not treated as one');
  });
});
