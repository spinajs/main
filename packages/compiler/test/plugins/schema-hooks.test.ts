import { expect } from 'chai';
import { join } from 'node:path';
import { isReference, ts, type SchemaHooks } from '@spinajs/compiler-api';
import { createContext, type ExtractorContext } from '../../src/context.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { FIXTURES } from './support.js';

describe('schema hooks of compiler plugins', () => {
  const root = join(FIXTURES, 'schema-app');
  const loaded = createProgramFromTsconfig(join(root, 'tsconfig.json'));
  const variables = loaded.sourceFiles.flatMap((f) => f.statements.filter(ts.isVariableStatement)).flatMap((s) => [...s.declarationList.declarations]);
  const named = (name: string): ts.VariableDeclaration => {
    const found = variables.find((d) => d.name.getText() === name);
    if (found === undefined) throw new Error(`no ${name}`);
    return found;
  };
  const context = (hooks: SchemaHooks[]): ExtractorContext => createContext(loaded, 'schema-app', root, { schemaHooks: hooks });
  const refOf = (ctx: ExtractorContext, name: string) => ctx.typeRef(ctx.checker.getTypeAtLocation(named(name)), named(name));
  const isNamed = (type: ts.Type, name: string): boolean => type.getSymbol()?.name === name;

  it('without hooks derives what it always derived', () => {
    const ctx = context([]);
    expect(ctx.schema(refOf(ctx, 'envelope').schema ?? '')).to.have.nested.property('properties.internalId');
    expect(ctx.schema(refOf(ctx, 'price').schema ?? '')).to.have.property('type', 'object');
    expect(refOf(ctx, 'boxed').text).to.equal('Wrapped<Envelope>');
  });

  it('leaves out a member a plugin excludes', () => {
    const ctx = context([{ excludeMember: (declaration) => ts.isPropertyDeclaration(declaration) && declaration.name.getText() === 'internalId' }]);
    const schema = ctx.schema(refOf(ctx, 'envelope').schema ?? '');
    expect(Object.keys(schema?.properties ?? {})).to.deep.equal(['payload']);
  });

  it('asks a plugin handler for its own type, before the structural handlers and never for a primitive', () => {
    const asked: string[] = [];
    const money: SchemaHooks = {
      handlers: [
        (derive, type) => {
          asked.push(derive.checker.typeToString(type));
          return isNamed(type, 'Money') ? { type: 'string', format: 'money' } : undefined;
        },
      ],
    };
    const ctx = context([money]);
    const price = refOf(ctx, 'price');
    expect(ctx.schema(price.schema ?? '')).to.deep.equal({ $id: price.schema, type: 'string', format: 'money' });
    refOf(ctx, 'prices');
    refOf(ctx, 'label');
    expect(asked).to.include('Money').and.to.include('Money[]');
    // `label` is the literal type "text", which the leaf handlers answer.
    expect(asked).to.not.include('"text"');
  });

  it('unwraps a type a plugin calls a wrapper, in the text and in the schema', () => {
    const wrapper: SchemaHooks = {
      wrapper: (type, checker) => (isNamed(type, 'Wrapped') && isReference(type) ? { name: 'Wrapped', payload: checker.getTypeArguments(type)[0] } : undefined),
    };
    const ctx = context([wrapper]);
    const boxed = refOf(ctx, 'boxed');
    expect(boxed.text).to.equal('Envelope');
    expect(boxed.schema).to.equal('spinajs/schema-app/Envelope');
    expect(ctx.plainTypeRef(ctx.checker.getTypeAtLocation(named('boxed'))).text).to.equal('Envelope');
  });

  it('unwraps a plugin wrapper inside a nullable Promise', () => {
    const wrapper: SchemaHooks = {
      wrapper: (type, checker) => (isNamed(type, 'Wrapped') && isReference(type) ? { name: 'Wrapped', payload: checker.getTypeArguments(type)[0] } : undefined),
    };
    const ctx = context([wrapper]);
    expect(ctx.plainTypeRef(ctx.checker.getTypeAtLocation(named('maybeBoxed'))).text).to.equal('Envelope | null');
  });

  it('keeps a wrapper without a payload as bare text, with no schema', () => {
    const ctx = context([{ wrapper: (type) => (isNamed(type, 'Wrapped') ? { name: 'Wrapped' } : undefined) }]);
    const boxed = refOf(ctx, 'boxed');
    expect(boxed.text).to.equal('Wrapped');
    expect(boxed.schema).to.equal(undefined);
  });
});
