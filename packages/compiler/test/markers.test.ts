import { expect } from 'chai';
import ts from 'typescript';
import { createMarkerReader, readPluginList } from '@spinajs/compiler-api';
import { createProgramFromTsconfig } from '../src/program.js';
import { isAsyncIterable, isAwaitable } from '../src/type-shapes.js';

describe('declaration markers', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/markers/tsconfig.json');
  const { checker } = loaded;
  const markers = createMarkerReader(loaded.checker, readPluginList('test/fixtures/markers'));
  const file = (name: string): ts.SourceFile => {
    const found = loaded.sourceFiles.find((f) => f.fileName.endsWith(`/src/${name}`));
    if (found === undefined) throw new Error(`no ${name}`);
    return found;
  };
  const declared = (name: string): ts.Declaration => {
    let out: ts.Declaration | undefined;
    const visit = (node: ts.Node): void => {
      if ((ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isVariableDeclaration(node)) && node.name?.getText() === name) out = node;
      ts.forEachChild(node, visit);
    };
    visit(file('index.ts'));
    visit(file('use.ts'));
    if (out === undefined) throw new Error(`no ${name}`);
    return out;
  };
  const typeOf = (name: string): ts.Type => checker.getTypeAtLocation(declared(name));
  const returnOf = (name: string): ts.Type => checker.getSignatureFromDeclaration(declared(name) as ts.FunctionDeclaration)!.getReturnType();

  it('reads the value of a role, and an empty value for a role written without one', () => {
    expect(markers.declaration(declared('Base'), 'query')).to.equal('select');
    expect(markers.declaration(declared('run'), 'run-as')).to.equal('');
    expect(markers.declaration(declared('IDel'), 'query')).to.equal('delete');
  });

  it('is undefined for another role, an unmarked declaration and no declaration', () => {
    expect(markers.declaration(declared('Base'), 'run-as')).to.equal(undefined);
    expect(markers.declaration(declared('other'), 'run-as')).to.equal(undefined);
    expect(markers.declaration(undefined, 'query')).to.equal(undefined);
  });

  it('follows an import alias to the declaration that carries the marker', () => {
    const use = declared('aliased') as ts.VariableDeclaration;
    expect(markers.symbol(checker.getSymbolAtLocation(use.initializer!), 'system-principal')).to.equal('');
  });

  it('reads a type marker from the class or interface itself, then from its bases', () => {
    expect(markers.type(typeOf('sub'), 'query')).to.equal('select');
    expect(markers.type(typeOf('more'), 'query')).to.equal('update');
    expect(markers.type(checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation((declared('Plain') as ts.ClassDeclaration).name!)!), 'query')).to.equal(undefined);
  });

  it('tells the declaration that carries a type marker and the type arguments the asked type gives it', () => {
    const marked = (name: string) => {
      const found = markers.markedType(typeOf(name), 'query');
      if (found === undefined) return undefined;
      const carrier = found.declaration as ts.ClassDeclaration | ts.InterfaceDeclaration;
      return [found.value, carrier.name?.text, found.declaration.getSourceFile().fileName.split('/').at(-1), found.typeArguments.map((t) => checker.typeToString(t))];
    };
    expect(marked('base')).to.deep.equal(['select', 'Base', 'index.ts', ['number']]);
    expect(marked('sub')).to.deep.equal(['select', 'Base', 'index.ts', ['number']]);
    expect(marked('sub2')).to.deep.equal(['select', 'Base', 'index.ts', ['boolean']]);
    expect(marked('fixed')).to.deep.equal(['select', 'Base', 'index.ts', ['string[]']]);
    expect(marked('fixed2')).to.deep.equal(['select', 'Base', 'index.ts', ['string[]']]);
    expect(marked('more')).to.deep.equal(['update', 'IUpd', 'index.ts', ['string']]);
    // A composed argument keeps the carrier's own text: `T[]` is not mapped to `number[]`.
    expect(marked('composed')).to.deep.equal(['select', 'Base', 'index.ts', ['T[]']]);
    expect(markers.markedType(typeOf('service'), 'query')).to.equal(undefined);
  });

  it('tells awaitable and async-iterable results from plain ones', () => {
    expect(isAwaitable(checker, returnOf('rows'))).to.equal(true);
    expect(isAsyncIterable(checker, returnOf('stream'))).to.equal(true);
    expect(isAsyncIterable(checker, returnOf('iterable'))).to.equal(true);
    expect(isAsyncIterable(checker, returnOf('feed'))).to.equal(true);
    expect(isAsyncIterable(checker, returnOf('rows'))).to.equal(false);
    expect(isAwaitable(checker, returnOf('plain'))).to.equal(false);
    expect(isAsyncIterable(checker, returnOf('plain'))).to.equal(false);
  });
});
