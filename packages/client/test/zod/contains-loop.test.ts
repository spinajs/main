import 'mocha';
import { expect } from 'chai';
import { buildClientModel, emitZod } from '../../src/index.js';
import { appBasicManifest } from '../support/fixture.js';
import { parity, parityManifest, show } from '../support/parity.js';
import { clearLoaded } from '../support/zod.js';

const C = { type: 'array', contains: { const: 1 } };
const NAMED = { CRef: C, CWrap: { allOf: [{ $ref: 'test/CRef' }] }, Loose: { type: 'array', items: C }, FuzzA: { type: 'number' } };

// How the schema of an item or a key reaches the contains.
const PATHS: Record<string, object> = {
  direct: C,
  inlinedRef: { $ref: 'test/CRef' },
  allOf: { allOf: [{ type: 'array' }, C] },
  anyOf: { anyOf: [{ type: 'null' }, C] },
  oneOf: { oneOf: [C, { type: 'string' }] },
  not: { not: C },
  ifTest: { if: C, then: { type: 'array' }, else: { type: 'null' } },
  thenBranch: { if: { type: 'array' }, then: C },
  notAnyOf: { not: { anyOf: [C] } },
  merged: { $merge: { source: C, with: { maxItems: 3 } } },
};

const ARRAYS = [[[1], []], [[], [1]], [[]], [], [[1], [], []], [[1], ['x']], [['x'], []], [[], ['x']], [['x']], 'x', null];
const OBJECTS = [{ b: [1], n: [] }, { n: [], b: [1] }, { n: [] }, {}, { b: [1], n: ['x'] }, { a: 'x', b: [1], n: [] }, { b: ['x'], n: [] }, 'x'];
const LOOPS: Record<string, (item: object) => { schema: object; at: string; inputs: unknown[] }> = {
  items: (item) => ({ schema: { type: 'array', items: item }, at: '/items', inputs: ARRAYS }),
  rest: (item) => ({ schema: { type: 'array', items: [{ type: 'null' }], additionalItems: item }, at: '/additionalItems', inputs: [[null, [1], []], [null, [], [1]], [null, []], [null]] }),
  keys: (item) => ({ schema: { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: item }, at: '/additionalProperties', inputs: OBJECTS }),
  pattern: (item) => ({ schema: { type: 'object', patternProperties: { '^[bn]$': item } }, at: '/patternProperties/^[bn]$', inputs: OBJECTS }),
};

// Each reads a schema that accepts more than the server, here through a reference Ajv compiles: it must not turn that into a refusal.
const loose = { $ref: 'test/LooseWrap' };
const READERS: Record<string, object> = {
  not: { not: loose },
  notAllOf: { not: { allOf: [loose, {}] } },
  oneOf: { oneOf: [loose, { type: 'array', items: { type: 'null' } }] },
  if: { if: loose, then: { maxItems: 1 }, else: { type: 'null' } },
  contains: { type: 'array', contains: { not: loose } },
};

describe('emitZod: contains in a schema checked once per item or key', function () {
  this.timeout(60000);

  after(clearLoaded);

  const flavors = [
    { label: 'coerced', options: { coerce: true, variant: 'coerced' } },
    { label: 'coerced, mini', options: { coerce: true, variant: 'coerced', mini: true } },
    { label: 'request', options: { coerce: false, variant: 'request' } },
  ] as const;

  const named = Object.fromEntries(Object.entries(LOOPS).flatMap(([loop, make]) => Object.entries(PATHS).map(([path, item]) => [`${loop}Over${path}`, make(item)])));
  const manifestOf = async (schemas: Record<string, unknown>) => parityManifest(await appBasicManifest(), { ...NAMED, LooseWrap: { allOf: [{ $ref: 'test/Loose' }] }, ...schemas });

  for (const { label, options } of flavors) {
    it(`accepts any value there and says ZOD003 (${label})`, async () => {
      const manifest = await manifestOf(Object.fromEntries(Object.entries(named).map(([name, row]) => [name, row.schema])));
      const diagnostics = emitZod(buildClientModel(manifest), {}).diagnostics;
      for (const [name, row] of Object.entries(named)) {
        expect(diagnostics.filter((d) => d.schema === `test/${name}` && d.code === 'ZOD003').map((d) => d.pointer), name).to.deep.equal([row.at]);
        const result = await parity(manifest, `test/${name}`, options, row.inputs);
        expect(result.errors, `${name}: zod threw`).to.deep.equal([]);
        expect(result.zodStricter.map((d) => show(d.input)), `${name}: zod is stricter`).to.deep.equal([]);
      }
    });

    it(`leaves a keyword unchecked that reads such a schema through a compiled reference (${label})`, async () => {
      const manifest = await manifestOf(READERS);
      const diagnostics = emitZod(buildClientModel(manifest), {}).diagnostics;
      for (const name of Object.keys(READERS)) {
        expect(diagnostics.some((d) => d.schema === `test/${name}` && d.code === 'ZOD003'), `${name} says ZOD003`).to.equal(true);
        const result = await parity(manifest, `test/${name}`, options, [...ARRAYS, ...ARRAYS.map((v) => [v]), [[[1], []]], [null, null]]);
        expect(result.errors, `${name}: zod threw`).to.deep.equal([]);
        expect(result.zodStricter.map((d) => show(d.input)), `${name}: zod is stricter`).to.deep.equal([]);
      }
    });

    it(`answers as the server where Ajv compiles the item schema apart, and outside a loop (${label})`, async () => {
      const exact = { compiled: { type: 'array', items: { $ref: 'test/CWrap' } }, property: { type: 'object', properties: { b: C } }, tuple: { type: 'array', items: [C, C] } };
      const manifest = await manifestOf(exact);
      const diagnostics = emitZod(buildClientModel(manifest), {}).diagnostics;
      for (const name of Object.keys(exact)) {
        expect(diagnostics.filter((d) => d.schema === `test/${name}`), name).to.deep.equal([]);
        const result = await parity(manifest, `test/${name}`, options, [...ARRAYS, ...OBJECTS]);
        expect([...result.errors, ...result.zodStricter, ...result.zodLooser], name).to.deep.equal([]);
      }
    });
  }
});
