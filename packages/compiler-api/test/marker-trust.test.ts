import { expect } from 'chai';
import { createMarkerReader, markerValues, packageList, ts, type PackageList } from '../src/index.js';
import { programOf } from './program.js';

describe('the marker reader', () => {
  const { checker, sourceFiles } = programOf('test/fixtures/trust/tsconfig.json');
  const classes = sourceFiles.flatMap((f) => f.statements.filter(ts.isClassDeclaration));
  const builder = classes.find((c) => c.name?.text === 'Builder');
  const sub = classes.find((c) => c.name?.text === 'NumberBuilder');
  const scoped = builder?.members.find(ts.isMethodDeclaration);
  if (builder === undefined || sub === undefined || scoped === undefined) throw new Error('fixture changed');
  const kind = (node: ts.Node): string => (ts.isClassDeclaration(node) ? 'class' : 'member');

  it('ignores a marker of a package the list does not match and reports each declaration it skipped', () => {
    const ignored: string[] = [];
    const reader = createMarkerReader(checker, packageList(['@spinajs/*']), (node, owner) => ignored.push(`${owner}:${kind(node)}`));
    expect(reader.declaration(builder, 'query')).to.equal(undefined);
    expect(reader.symbol(checker.getSymbolAtLocation(scoped.name), 'authz-scope')).to.equal(undefined);
    expect(reader.type(checker.getTypeAtLocation(sub), 'query')).to.equal(undefined);
    expect(ignored).to.deep.equal(['my-app:class', 'my-app:member', 'my-app:class']);
  });

  it('honours it when the list names the package', () => {
    const reader = createMarkerReader(checker, packageList(['@spinajs/*', 'my-app']));
    expect(reader.declaration(builder, 'query')).to.equal('select');
    expect(reader.symbol(checker.getSymbolAtLocation(scoped.name), 'authz-scope')).to.equal('accessible');
    const marked = reader.markedType(checker.getTypeAtLocation(sub), 'query');
    expect(marked?.value).to.equal('select');
    expect(marked?.declaration).to.equal(builder);
    expect(marked?.typeArguments.map((t) => checker.typeToString(t))).to.deep.equal(['number']);
    expect(reader.checker).to.equal(checker);
  });

  it('does not ask the list about a declaration that has no marker of the role', () => {
    const refusing: PackageList = {
      patterns: [],
      matches: () => {
        throw new Error('asked');
      },
    };
    const reader = createMarkerReader(checker, refusing);
    expect(reader.declaration(builder, 'run-as')).to.equal(undefined);
    expect(reader.declaration(sub, 'query')).to.equal(undefined);
    expect(reader.declaration(undefined, 'query')).to.equal(undefined);
    expect(reader.symbol(undefined, 'query')).to.equal(undefined);
  });

  it('splits a comma list and gives none for an empty or absent value', () => {
    expect(markerValues('0,2')).to.deep.equal(['0', '2']);
    expect(markerValues('select')).to.deep.equal(['select']);
    expect(markerValues('')).to.deep.equal([]);
    expect(markerValues(undefined)).to.deep.equal([]);
  });
});
