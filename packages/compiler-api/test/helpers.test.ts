import { expect } from 'chai';
import { baseChain, baseClassOf, classChain, declaringPackage, extendsFrameworkClass, isAwaitable, isDeclaredIn, literalValue, owningPackage, programDeclares, resolveAlias, ts, unwrapExpression } from '../src/index.js';
import { programOf } from './program.js';

describe('helpers moved from the compiler', () => {
  const { program, checker, sourceFiles } = programOf('test/fixtures/symbols/tsconfig.json');
  const use = sourceFiles.find((f) => f.fileName.endsWith('/src/use.ts'));
  const base = sourceFiles.find((f) => f.fileName.endsWith('/src/base.ts'));
  if (use === undefined || base === undefined) throw new Error('fixture changed');
  const variable = (name: string): ts.VariableDeclaration => {
    const found = use.statements.filter(ts.isVariableStatement).flatMap((s) => [...s.declarationList.declarations]).find((d) => d.name.getText() === name);
    if (found === undefined) throw new Error(`no ${name}`);
    return found;
  };
  const names = (types: ts.Type[]): string[] => types.map((t) => t.getSymbol()?.name ?? '?');

  it('names the package that declares a node', () => {
    expect(declaringPackage(use)).to.equal('symbols-fixture');
    expect(owningPackage(use.fileName)?.name).to.equal('symbols-fixture');
    expect(isDeclaredIn(use, 'symbols-fixture')).to.equal(true);
    expect(isDeclaredIn(use, '@spinajs/orm')).to.equal(false);
    expect(programDeclares(program, 'symbols-fixture')).to.equal(true);
    expect(programDeclares(program, '@spinajs/orm')).to.equal(false);
  });

  it('matches a base class by name and declaring package', () => {
    const leaf = checker.getTypeAtLocation(variable('made'));
    expect(extendsFrameworkClass(checker, leaf, 'Root', 'symbols-fixture')).to.equal(true);
    expect(extendsFrameworkClass(checker, leaf, 'Root', '@spinajs/orm')).to.equal(false);
    expect(baseClassOf(checker, leaf)?.getSymbol()?.name).to.equal('Middle');
  });

  it('evaluates a literal and tells an awaitable', () => {
    expect(literalValue(variable('tagged').initializer, { checker, info: () => undefined })).to.deep.equal({ name: 'a', tag: 'b' });
    expect(isAwaitable(checker, checker.getTypeAtLocation(variable('made')))).to.equal(false);
  });

  describe('literalValue of a constant without an initializer to read', () => {
    const constants = sourceFiles.find((f) => f.fileName.endsWith('/src/constants.ts'));
    const valuesOf = (name: string) => {
      const found = constants?.statements.filter(ts.isVariableStatement).flatMap((s) => [...s.declarationList.declarations]).find((d) => d.name.getText() === name);
      const notes: string[] = [];
      return { values: literalValue(found?.initializer, { checker, info: (code) => notes.push(code) }), notes };
    };

    it('is the string its type names: a declared const, a member of a constant object, a static readonly field', () => {
      expect(valuesOf('readable')).to.deep.equal({
        values: ['doc:read', 'doc:read', 'doc:read', 'note:read', 'note:edit', 'name:read', { 'note:read': 'note:edit' }],
        notes: [],
      });
    });

    it('stays unread for a let and for a member that may hold another string', () => {
      expect(valuesOf('unreadable')).to.deep.equal({ values: Array(6).fill(undefined), notes: Array(6).fill('CMP001') });
    });
  });

  it('resolves an import alias to the declared symbol and leaves any other symbol', () => {
    const made = variable('made').initializer;
    const callee = made && ts.isNewExpression(made) ? checker.getSymbolAtLocation(made.expression) : undefined;
    expect(callee?.name).to.equal('Renamed');
    const resolved = resolveAlias(checker, callee);
    expect(resolved?.name).to.equal('Leaf');
    expect(resolveAlias(checker, resolved)).to.equal(resolved);
    expect(resolveAlias(checker, undefined)).to.equal(undefined);
  });

  it('strips parentheses, as, satisfies and the non-null assertion', () => {
    const initializer = variable('wrapped').initializer;
    expect(initializer && unwrapExpression(initializer).getText()).to.equal('made');
  });

  it('lists declared base types nearest first, and the classes of a class chain', () => {
    expect(names(baseChain(checker, checker.getTypeAtLocation(variable('made'))))).to.deep.equal(['Middle', 'Root']);
    expect(names(baseChain(checker, checker.getTypeAtLocation(variable('tagged'))))).to.deep.equal(['Named']);
    expect(baseChain(checker, checker.getStringType())).to.deep.equal([]);
    const leaf = base.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'Leaf');
    expect(classChain(checker, leaf).map((c) => c.name?.text)).to.deep.equal(['Leaf', 'Middle', 'Root']);
  });

  it('follows the extends clause of a class, not the bases of an interface merged into it', () => {
    const mixed = base.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'Mixed');
    expect(mixed && names(baseChain(checker, checker.getTypeAtLocation(mixed)))).to.deep.equal(['Root']);
    expect(classChain(checker, mixed).map((c) => c.name?.text)).to.deep.equal(['Mixed', 'Root']);
  });
});
