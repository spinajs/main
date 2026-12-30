import 'mocha';
import { expect } from 'chai';
import type { Manifest } from '@spinajs/manifest';
import { buildClientModel, emitZod } from '../../src/index.js';
import { appBasicManifest } from '../support/fixture.js';
import { serverAccepts, validatorFor } from '../support/server.js';
import { clearLoaded, loadZod, manifestWith, route, type SafeParse } from '../support/zod.js';

const cap = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

const DEEP = { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] };

// The data of a validation root has no parent to assign into, so a coerced infinity there is not left in the data.
const ROOTS: Record<string, unknown> = {
  allOf: { allOf: [{ type: 'string', not: { type: 'number' } }] },
  anyOf: { anyOf: [{ type: 'string', not: { type: 'number' } }, { type: 'null' }] },
  oneOf: { oneOf: [{ type: 'string', not: { type: 'number' } }, { type: 'null' }] },
  not: { not: { type: 'number' } },
  notString: { type: 'string', not: { type: 'number' } },
  cond: { if: { type: 'number' }, then: { minimum: -1000 } },
  thread: { anyOf: [{ type: 'number' }, { type: 'string' }] },
  deep: { not: DEEP },
  deepOneOf: { oneOf: [DEEP, { type: 'string' }] },
  ref: { $ref: 'test/NumI' },
  enumMerge: { enum: ['5', 'a'], $merge: { source: { type: 'number' }, with: {} } },
  constMerge: { const: 5, $merge: { source: { type: 'number' }, with: {} } },
  allOfMerge: { allOf: [{ type: 'number' }], $merge: { source: { const: 5 }, with: {} } },
  mergeOneOf: { $merge: { source: { oneOf: [{ type: 'string' }, { type: 'number' }] }, with: {} } },
  patchOneOf: { $patch: { source: { oneOf: [{ type: 'string' }, { type: 'number' }] }, with: [] } },
  listText: { anyOf: [{ type: 'array', items: { type: 'number' } }, { type: 'string' }] },
  untypedAfter: { anyOf: [{ type: 'number' }, { minLength: 2 }] },
  refMember: { allOf: [{ $ref: 'test/NumI' }] },
};

const VALUES: unknown[] = [
  '', '0', 0, '5', 5, null, 'null', false, 'false', true, 'true', [null], ['0'], ['5'], [], 'a', {}, 'Infinity', '-Infinity', '1e400', ['Infinity'], ' 1e400 ', { n: 'Infinity' }, { n: '1e400', x: 1 },
  { n: 5 }, { x: 'Infinity' }, ['x', 'Infinity'],
];

// Unchecked with a ZOD004, where a schema reads what another one converted. A oneOf at a root may also stand in a property, where an
// infinity is refused: here it is exact, and says so all the same.
const POINTERS: Record<string, string> = { allOf: '/allOf/0/not', anyOf: '/anyOf', oneOf: '/oneOf', not: '/not', notString: '/not', cond: '/if', deep: '/not', mergeOneOf: '/$merge/oneOf', patchOneOf: '/$patch/oneOf', listText: '/anyOf', untypedAfter: '/anyOf' };

describe('emitZod: coerced infinities at the root of a validation', function () {
  this.timeout(60000);

  let manifest: Manifest;

  before(async () => {
    const extra = { 'test/NumI': { type: 'number', minimum: -5 }, ...Object.fromEntries(Object.entries(ROOTS).map(([name, schema]) => [`test/Root${cap(name)}`, schema])) };
    const args = Object.keys(ROOTS).map((name, i) => ({
      index: i,
      name,
      kind: 'FromQuery',
      runtimeType: { text: `Root${cap(name)}`, ref: { package: 'global', file: '', export: 'Object' }, schema: `test/Root${cap(name)}` },
      required: true,
      wire: { in: 'query' as const, name, shape: 'json' as const },
    }));
    manifest = manifestWith(await appBasicManifest(), {}, extra, [route('roots', 'get', args)]);
  });

  after(clearLoaded);

  for (const mini of [false, true]) {
    describe(mini ? 'zod/mini' : 'zod', () => {
      let roots: Record<string, SafeParse>;
      let pointers: (name: string) => string[];

      before(async () => {
        const { contents, diagnostics } = emitZod(buildClientModel(manifest), { mini });
        pointers = (name) => diagnostics.filter((d) => d.schema === `test/Root${cap(name)}` && d.code === 'ZOD004').map((d) => d.pointer);
        const module = await loadZod(contents);
        roots = (module.routeSchemas as Record<string, Record<string, Record<string, SafeParse>>>).items.roots;
      });

      for (const name of Object.keys(ROOTS)) {
        it(`answers as the server for the root ${name}: ${JSON.stringify(ROOTS[name])}`, () => {
          const server = validatorFor(manifest);
          const unchecked = POINTERS[name];
          expect(pointers(name)).to.include.members(unchecked ? [unchecked] : []);
          for (const v of VALUES) {
            const verdict = serverAccepts(server, `test/Root${cap(name)}`, { coerce: true }, v);
            const accepts = roots[name].safeParse(v).success;
            expect(unchecked ? accepts || !verdict : accepts === verdict, `${name} on ${JSON.stringify(v)}`).to.equal(true);
          }
        });
      }
    });
  }
});
