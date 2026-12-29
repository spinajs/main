import 'mocha';
import { expect } from 'chai';
import { buildClientModel, emitZod } from '../../src/index.js';
import { appBasicManifest } from '../support/fixture.js';
import { parityManifest, serverRefusal, serverVerdict, subjectOf } from '../support/parity.js';
import { manifestWith } from '../support/zod.js';

const object = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: 'object', properties, additionalProperties: false, ...extra });

interface Row {
  title: string;
  schema: unknown;
  /** `ZOD004` pointers; none when the coercion order cannot change a verdict. */
  pointers: string[];
}

const ROWS: Record<string, Row> = {
  IfCoerces: { title: 'an if that coerces: then and else read the value it left', schema: object({ v: { if: { type: 'number' }, then: { minimum: 3 } } }), pointers: ['/properties/v/if'] },
  IfCoercesElse: { title: 'an else reads what the if coerced', schema: { if: { type: 'string' }, else: { minimum: 3 } }, pointers: ['/if'] },
  IfThenAnyOf: { title: 'an if after an anyOf that coerces', schema: { anyOf: [{ type: 'integer' }, { type: 'object' }], if: { minimum: 1 }, then: { minimum: 2 } }, pointers: ['/anyOf'] },
  IfNoBranch: { title: 'an if with no branch, which is not told apart', schema: object({ v: { if: { type: 'number' } } }), pointers: ['/properties/v/if'] },
  IfNoType: { title: 'an if that does not coerce', schema: object({ v: { if: { minimum: 5 }, then: { multipleOf: 2 } } }), pointers: [] },
  IfCovered: { title: 'an if of the type the node already coerced to, which is not told apart', schema: object({ v: { type: 'number', if: { type: 'number' }, then: { minimum: 3 } } }), pointers: ['/properties/v/if'] },
  IfObject: { title: 'an if of a type Ajv never coerces to', schema: object({ v: { if: { type: 'object' }, then: { minProperties: 1 } } }), pointers: [] },
  AnyOfCoerces: { title: 'an anyOf member that coerces, next to a keyword that reads the result', schema: object({ v: { minimum: 1, anyOf: [{ type: 'integer' }, { type: 'object' }] } }), pointers: ['/properties/v/anyOf'] },
  OneOfCoerces: { title: 'a oneOf with members that coerce, next to a keyword that reads the result', schema: object({ v: { maxLength: 3, oneOf: [{ type: 'boolean' }, { type: 'null' }] } }), pointers: ['/properties/v/oneOf'] },
  NotCoerces: { title: 'a not that coerces', schema: object({ v: { minLength: 1, not: { type: 'number' } } }), pointers: ['/properties/v/not'] },
  AnyOfAlone: { title: 'an anyOf with no sibling keyword to read the result', schema: object({ v: { anyOf: [{ type: 'integer' }, { type: 'string' }] } }), pointers: [] },
  AnyOfCovered: { title: 'an anyOf of the types the node coerced to first, which is not told apart', schema: object({ v: { type: 'number', minimum: 1, anyOf: [{ type: 'integer' }, { type: 'number' }] } }), pointers: ['/properties/v/anyOf'] },
  OneOfRoot: { title: 'a oneOf that is a root, or a property elsewhere, where a later member makes an infinity', schema: { oneOf: [{ type: 'string' }, { type: 'number' }] }, pointers: ['/oneOf'] },
  AnyOfObjects: { title: 'an anyOf of two objects: the second reads the properties the first coerced', schema: object({ v: { anyOf: [{ type: 'object', properties: { n: { type: 'number' } } }, { type: 'object', properties: { n: { type: 'string' } } }] } }), pointers: ['/properties/v/anyOf'] },
  AnyOfPlainObjects: { title: 'an anyOf of objects that coerce nothing', schema: object({ v: { anyOf: [{ type: 'object', required: ['a'] }, { type: 'object', required: ['b'] }] } }), pointers: [] },
  AllOfInTurn: { title: 'allOf members that coerce are checked in turn', schema: object({ v: { allOf: [{ type: 'number' }, { type: 'string' }] } }), pointers: [] },
  AllOfTyped: { title: 'an allOf member that coerces before the type of the node does', schema: object({ v: { type: 'string', allOf: [{ type: 'number' }] } }), pointers: ['/properties/v/allOf'] },
  AllOfNullable: { title: 'an intersection of intersections, or null', schema: object({ v: { anyOf: [{ allOf: [{ allOf: [{ type: 'object', properties: { a: { type: 'number' } } }, { type: 'object' }] }, { type: 'object' }] }, { type: 'null' }] } }), pointers: [] },
  Dependencies: { title: 'a dependency that coerces a property', schema: { type: 'object', dependencies: { a: { properties: { n: { type: 'number' } } } } }, pointers: ['/dependencies'] },
  DependencyNames: { title: 'dependencies that only name properties', schema: { type: 'object', properties: { a: { type: 'number' } }, dependencies: { a: ['b'] } }, pointers: [] },
  NotRequired: { title: 'a not that coerces nothing, next to properties that do', schema: { type: 'object', properties: { a: { type: 'number' } }, not: { required: ['a', 'b'] } }, pointers: [] },
  OneOfListUnique: { title: 'a oneOf with a list of unique text', schema: object({ v: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, uniqueItems: true }] } }), pointers: [] },
  ContainsCoerces: { title: 'a contains that coerces', schema: object({ v: { type: 'array', contains: { type: 'number' } } }), pointers: ['/properties/v/contains'] },
  ContainsReads: { title: 'a contains reads items a union coerced', schema: object({ v: { type: 'array', items: { anyOf: [{ type: 'number' }, { type: 'boolean' }] }, contains: { const: 5 } } }), pointers: ['/properties/v/contains'] },
  UniquePlain: { title: 'uniqueItems over items of one type', schema: object({ v: { type: 'array', items: { type: 'number' }, uniqueItems: true } }), pointers: [] },
  DataAfter: {
    title: 'a $data keyword that reads a sibling coerced after it',
    schema: object({ max: { type: 'number', minimum: { $data: '1/min' } }, min: { type: 'number' } }),
    pointers: [],
  },
  DataDeep: {
    title: 'a $data keyword that reads a property below a sibling coerced after it',
    schema: object({ name: { type: 'string', maxLength: { $data: '1/limits/name' } }, limits: { type: 'object', properties: { name: { type: 'integer' } } } }),
    pointers: [],
  },
  DataDeepBefore: {
    title: 'a $data keyword that reads a property below a sibling coerced before it',
    schema: object({ limits: { type: 'object', properties: { name: { type: 'integer' } } }, name: { type: 'string', maxLength: { $data: '1/limits/name' } } }),
    pointers: ['/properties/name/maxLength'],
  },
  DataBefore: { title: 'a $data keyword that reads a sibling coerced before it', schema: object({ min: { type: 'number' }, max: { type: 'number', minimum: { $data: '1/min' } } }), pointers: [] },
  DataPlain: { title: 'a $data keyword that reads a sibling nothing coerces', schema: object({ max: { type: 'number', minimum: { $data: '1/min' } }, min: { type: 'object' } }), pointers: [] },
  PatternReads: { title: 'a pattern reads a property as Ajv coerced it', schema: { type: 'object', properties: { a: { type: 'number' } }, patternProperties: { '^a$': { minimum: 3 } } }, pointers: ['/patternProperties'] },
  PatternReadsMany: { title: 'the same for each pattern that matches a coerced property', schema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'object' } }, patternProperties: { '^a': { minimum: 3 }, '^z': { type: 'string' }, '^b': { type: 'object' } } }, pointers: ['/patternProperties'] },
  PatternReadsDeep: { title: 'a pattern reads a property whose allOf coerces below its top', schema: { type: 'object', properties: { b: { allOf: [{ type: 'number' }] } }, patternProperties: { '^b': { type: 'number', minimum: 3 } } }, pointers: ['/patternProperties'] },
  PatternMisses: { title: 'the same when the pattern matches no coerced property: the two are not told apart', schema: { type: 'object', properties: { a: { type: 'number' } }, patternProperties: { '^x': { minimum: 3 } } }, pointers: ['/patternProperties'] },
  PatternPlain: { title: 'a pattern that matches a property Ajv does not coerce', schema: { type: 'object', properties: { a: {}, b: { type: 'object' } }, patternProperties: { '^[ab]$': { type: 'object' } } }, pointers: [] },
  PatternOnly: { title: 'a pattern that converts, for another one may match the same key', schema: { type: 'object', patternProperties: { '^x': { type: 'number' } } }, pointers: ['/patternProperties'] },
};

describe('emitZod: ZOD004, a coercion a later keyword reads', function () {
  this.timeout(60000);

  const found = async (manifest = parityManifest) => {
    const base = await appBasicManifest();
    const named = Object.fromEntries(Object.entries(ROWS).map(([name, row]) => [name, row.schema]));
    return emitZod(buildClientModel(manifest(base, named)), { replies: true }).diagnostics.filter((d) => d.code === 'ZOD004');
  };

  it('names the node whose later keyword reads a value Ajv coerced, and none other', async () => {
    const diagnostics = await found();
    for (const [name, row] of Object.entries(ROWS)) {
      expect(diagnostics.filter((d) => d.schema === `test/${name}`).map((d) => d.pointer), row.title).to.deep.equal(row.pointers);
    }
  });

  it('says nothing for a schema no argument coerces', async () => {
    expect(await found(manifestWith)).to.deep.equal([]);
  });

  it('reports a propertyNames that coerces, which the server throws on', async () => {
    const manifest = parityManifest(await appBasicManifest(), { Names: { type: 'object', properties: { v: { type: 'object', propertyNames: { type: 'number' } } } } });
    const diagnostics = emitZod(buildClientModel(manifest), {}).diagnostics.filter((d) => d.schema === 'test/Names');
    expect(diagnostics.map((d) => `${d.code} ${d.pointer}`)).to.deep.equal(['ZOD001 /properties/v/propertyNames']);
    const subject = await subjectOf(manifest);
    expect(() => serverVerdict(subject, 'test/Names', { coerce: true }, { v: { 5: 1 } })).to.throw('Assignment to constant variable');
    expect(serverVerdict(subject, 'test/Names', { coerce: true }, { v: { a: 1 } })).to.equal(false);
    expect(serverRefusal(subject, 'test/Names', { coerce: false })).to.equal(undefined);
  });
});
