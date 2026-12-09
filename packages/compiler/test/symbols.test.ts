import { expect } from 'chai';
import ts from 'typescript';
import { classesIn, decoratedClasses } from '../src/context.js';
import { calleeName, findDecorator, literalValue, propertyInitializer, propertyNameText } from '../src/decorators.js';
import { servicesByToken } from '../src/doctor/rules/providers.js';
import { objectLiteralOf, readsConstantsOnly } from '../src/extractors/object-literals.js';
import { createProgramFromTsconfig } from '../src/program.js';
import { baseChain, classChain, ownMethodOf, resolveAlias, unwrapExpression } from '../src/symbols.js';
import { isReference, NULLISH } from '../src/type-shapes.js';
import { fixture, service } from './doctor/fixture.js';

const loaded = createProgramFromTsconfig('test/fixtures/helpers/tsconfig.json');
const { checker } = loaded;
const use = loaded.sourceFiles.find((f) => f.fileName.endsWith('/helpers/use.ts'));
if (use === undefined) throw new Error('no helpers/use.ts');
const base = loaded.sourceFiles.find((f) => f.fileName.endsWith('/helpers/base.ts'));
if (base === undefined) throw new Error('no helpers/base.ts');

// An arrow function: a function declaration is hoisted and would not see `use` narrowed (TS18048).
const declarationOf = (name: string): ts.VariableDeclaration => {
  const found = use.statements.filter(ts.isVariableStatement).flatMap((s) => [...s.declarationList.declarations]).find((d) => d.name.getText() === name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found;
};

function initializerOf(name: string): ts.Expression {
  const found = declarationOf(name).initializer;
  if (found === undefined) throw new Error(`${name} has no initializer`);
  return found;
}

const typeOf = (name: string): ts.Type => checker.getTypeAtLocation(declarationOf(name));

describe('shared compiler helpers', () => {
  it('resolves an import alias to the declared symbol and leaves any other symbol', () => {
    const made = initializerOf('made');
    const callee = ts.isNewExpression(made) ? checker.getSymbolAtLocation(made.expression) : undefined;
    expect(callee?.name).to.equal('Renamed');
    const resolved = resolveAlias(checker, callee);
    expect(resolved?.name).to.equal('Leaf');
    expect(resolved && resolveAlias(checker, resolved)).to.equal(resolved);
    expect(resolveAlias(checker, undefined)).to.equal(undefined);
  });

  it('strips parentheses, as, satisfies, the non-null assertion and <T>', () => {
    expect(unwrapExpression(initializerOf('wrapped')).getText()).to.equal('made');
    expect(unwrapExpression(initializerOf('asserted')).getText()).to.equal("['a']");
    expect(unwrapExpression(initializerOf('made')).getText()).to.equal('new Renamed()');
  });

  it('names a callee by its identifier or its member name only', () => {
    const f = ts.factory;
    expect(calleeName(f.createIdentifier('Get'))).to.equal('Get');
    expect(calleeName(f.createPropertyAccessExpression(f.createIdentifier('DI'), 'register'))).to.equal('register');
    expect(calleeName(f.createStringLiteral('Get'))).to.equal(undefined);
  });

  it('reads property names and initializers whatever the key is written as', () => {
    const options = initializerOf('options');
    const names = ts.isObjectLiteralExpression(options) ? options.properties.map((p) => (p.name === undefined ? '' : propertyNameText(p.name))) : [];
    expect(names).to.deep.equal(['plain', 'quoted', '3']);
    expect(propertyInitializer(options, 'quoted')?.getText()).to.equal('2');
    expect(propertyInitializer(options, '3')?.getText()).to.equal("'three'");
    expect(propertyInitializer(options, 'missing')).to.equal(undefined);
    expect(propertyInitializer(initializerOf('made'), 'plain')).to.equal(undefined);
    expect(propertyInitializer(undefined, 'plain')).to.equal(undefined);
  });

  it('tells a type reference and the nullish members of a union', () => {
    expect(isReference(typeOf('list'))).to.equal(true);
    expect(isReference(typeOf('options'))).to.equal(false);
    const maybe = typeOf('maybe');
    expect(maybe.isUnion() ? maybe.types.filter((t) => (t.flags & NULLISH) !== 0).length : 0).to.equal(2);
  });

  it('indexes services by every token they are registered as, in manifest order', () => {
    const a = service({ className: 'A', registeredAs: ['T', 'A'] });
    const b = service({ className: 'B', registeredAs: ['T'] });
    const byToken = servicesByToken(fixture({ services: [a, b] }));
    expect([...byToken.keys()]).to.deep.equal(['T', 'A']);
    expect(byToken.get('T')).to.deep.equal([a, b]);
  });

  it('reads a literal through every value-preserving wrapper', () => {
    const notes: string[] = [];
    expect(literalValue(initializerOf('asserted'), { checker, info: (code) => notes.push(code) })).to.deep.equal(['a']);
    expect(notes).to.deep.equal([]);
  });

  it('reads an options object and a constant through every value-preserving wrapper', () => {
    const quiet = { checker, info: (): void => undefined };
    expect(objectLiteralOf(initializerOf('typedOptions'), quiet)?.getText()).to.equal('{ plain: 1 }');
    expect(readsConstantsOnly(initializerOf('behindBang'), quiet)).to.equal(false);
  });

  it('lists declared base types nearest first, without the type itself', () => {
    const names = (types: ts.Type[]): string[] => types.map((t) => t.getSymbol()?.name ?? '?');
    expect(names(baseChain(checker, typeOf('made')))).to.deep.equal(['Middle', 'Root']);
    expect(names(baseChain(checker, typeOf('tagged')))).to.deep.equal(['Named']);
    expect(baseChain(checker, checker.getStringType())).to.deep.equal([]);
  });

  it('lists a class and the classes it extends', () => {
    const leaf = base.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'Leaf');
    expect(classChain(checker, leaf).map((c) => c.name?.text)).to.deep.equal(['Leaf', 'Middle', 'Root']);
    expect(classChain(checker, undefined)).to.deep.equal([]);
  });

  it('follows the extends clause of a class, not the bases of an interface merged into it', () => {
    const mixed = loaded.sourceFiles
      .find((f) => f.fileName.endsWith('/helpers/mixed.ts'))
      ?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'Mixed');
    expect(classChain(checker, mixed).map((c) => c.name?.text)).to.deep.equal(['Mixed', 'Root']);
  });

  it('gives a class without an extends clause no base, whatever an interface merged into it extends', () => {
    const plain = loaded.sourceFiles
      .find((f) => f.fileName.endsWith('/helpers/plain.ts'))
      ?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'Plain');
    expect(classChain(checker, plain).map((c) => c.name?.text)).to.deep.equal(['Plain']);
  });

  it('takes an implements clause for no base', () => {
    const implemented = loaded.sourceFiles
      .find((f) => f.fileName.endsWith('/helpers/implemented.ts'))
      ?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === 'Implemented');
    expect(classChain(checker, implemented).map((c) => c.name?.text)).to.deep.equal(['Implemented']);
  });

  it('visits every named class of a file, nested ones too, in source order', () => {
    expect(classesIn(base, (node) => node.name.text !== 'Middle').map((c) => c.name.text)).to.deep.equal(['Root', 'Leaf', 'Nested']);
  });

  it('visits a class that is the default export', () => {
    const defaulted = loaded.sourceFiles.find((f) => f.fileName.endsWith('/helpers/defaulted.ts'));
    expect(defaulted && classesIn(defaulted, () => true).map((c) => c.name.text)).to.deep.equal(['Defaulted']);
  });

  it('finds a method a class declares itself, not one it inherits or a property', () => {
    const named = (name: string): ts.ClassDeclaration => {
      const found = base.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name);
      if (found === undefined) throw new Error(`no class ${name}`);
      return found;
    };
    expect(ownMethodOf(named('Root'), 'describe')?.name.getText()).to.equal('describe');
    expect(ownMethodOf(named('Leaf'), 'describe')).to.equal(undefined);
    expect(ownMethodOf(named('Middle'), 'value')).to.equal(undefined);
  });

  it('lists the top-level classes a decorator marks, abstract ones only on request', () => {
    const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('/helpers/decorated.ts'));
    if (file === undefined) throw new Error('no helpers/decorated.ts');
    const names = (found: ReturnType<typeof decoratedClasses>): string[] => found.map((f) => `${f.node.name.text}:${f.decorator.name}`);
    expect(names(decoratedClasses(file, (node) => findDecorator(node, 'Schedule')))).to.deep.equal(['First:Schedule']);
    expect(names(decoratedClasses(file, (node) => findDecorator(node, 'Schedule'), true))).to.deep.equal(['First:Schedule', 'AbstractOne:Schedule']);
    expect(names(decoratedClasses(file, (node) => findDecorator(node, 'Job') ?? findDecorator(node, 'Event')))).to.deep.equal(['Both:Job']);
  });
});
