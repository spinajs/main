import 'mocha';
import { expect } from 'chai';
import { appBasicManifest } from '../support/fixture.js';
import { diagnosticsFor, parity, parityManifest, serverRefusal, show, subjectOf } from '../support/parity.js';
import { clearLoaded } from '../support/zod.js';

type Json = Record<string, unknown>;
type Random = () => number;

function mulberry32(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TYPES = ['string', 'number', 'integer', 'boolean', 'null', 'object', 'array'];
const NAMES = ['a', 'b', 'n'];
const REFS = {
  FuzzA: { type: 'number' },
  // Ajv compiles a schema that holds a reference apart: it converts its own variable.
  FuzzB: { type: 'number', anyOf: [{ $ref: 'test/FuzzA' }] },
  FuzzSelf: { type: 'object', properties: { a: { $ref: 'test/FuzzSelf' }, n: { type: 'number' }, b: { type: 'array', items: { $ref: 'test/FuzzSelf' } } } },
};
const VALUES: unknown[] = ['Infinity', '1e400', '5', '0', 'x', '', 5, 0, 1.5, null, true, false, 'true', 'null', { a: '5' }, { a: 5, n: 'x' }, ['5'], [5, 'x']];

const pick = <T>(rnd: Random, items: readonly T[]): T => items[Math.floor(rnd() * items.length)];

/** A schema of the shapes that carry a coercion from one keyword to another. */
function schema(rnd: Random, depth: number): Json {
  const sub = (): Json => schema(rnd, depth - 1);
  const leaf = (): Json => schema(rnd, 0);
  const fixed = (): Json => (rnd() < 0.5 ? { const: pick(rnd, VALUES) } : { enum: [pick(rnd, VALUES), pick(rnd, VALUES)] });
  const some = (chance: number, extra: () => Json): Json => (rnd() < chance ? extra() : {});
  if (depth <= 0) {
    if (rnd() < 0.15) return { $ref: `test/${pick(rnd, Object.keys(REFS))}` };
    if (rnd() < 0.2) return fixed();
    if (rnd() < 0.15) return pick(rnd, [{ minLength: 2 }, { maxLength: 1 }, { minimum: 1 }, { minItems: 2 }, { minProperties: 1 }]);
    const type = pick(rnd, TYPES);
    return { type, ...some(0.3, () => ({ string: { minLength: 1 }, number: { minimum: 1 }, object: { minProperties: 2 } })[type] ?? {}) };
  }
  switch (pick(rnd, ['leaf', 'beside', 'beside', 'not', 'if', 'union', 'union', 'allOf', 'object', 'object', 'array', 'array'])) {
    case 'beside':
      return { ...pick(rnd, [leaf, fixed, () => ({ allOf: [leaf()] })])(), ...(rnd() < 0.7 ? { $merge: { source: leaf(), with: {} } } : { $ref: `test/${pick(rnd, Object.keys(REFS))}` }) };
    case 'not':
      return { ...some(0.5, () => ({ type: pick(rnd, TYPES) })), not: sub() };
    case 'if':
      return { if: sub(), then: sub(), ...some(0.5, () => ({ else: sub() })) };
    case 'union':
      return { ...some(0.2, () => ({ type: pick(rnd, TYPES) })), [pick(rnd, ['anyOf', 'oneOf'])]: [sub(), sub()] };
    case 'allOf':
      return { ...some(0.2, () => ({ properties: { a: sub() } })), allOf: [sub(), sub()] };
    case 'object':
      return {
        type: 'object',
        properties: Object.fromEntries(NAMES.filter(() => rnd() < 0.7).map((name) => [name, sub()])),
        ...some(0.2, () => ({ additionalProperties: rnd() < 0.5 ? false : sub() })),
        ...some(0.2, () => ({ patternProperties: { '^[ab]': sub() } })),
        ...some(0.3, () => ({ required: [pick(rnd, NAMES)] })),
        ...some(0.2, () => ({ dependencies: { a: sub() } })),
        ...some(0.1, () => ({ $merge: { source: sub(), with: {} } })),
      };
    case 'array':
      return { type: 'array', ...(rnd() < 0.7 ? { items: sub() } : { items: [sub(), sub()], additionalItems: sub() }), ...some(0.2, () => ({ contains: sub() })), ...some(0.2, () => ({ uniqueItems: true })) };
    default:
      return leaf();
  }
}

function value(rnd: Random, depth: number): unknown {
  const r = rnd();
  if (depth <= 0 || r < 0.5) return pick(rnd, VALUES);
  if (r < 0.75) return Array.from({ length: Math.floor(rnd() * 4) }, () => value(rnd, depth - 1));
  return Object.fromEntries(NAMES.filter(() => rnd() < 0.7).map((name) => [name, value(rnd, depth - 1)]));
}

// A local loop can try other seeds: FUZZ_SEED=1 FUZZ_SCHEMAS=400.
const SEED = Number(process.env.FUZZ_SEED ?? 20261225);
const SCHEMAS = Number(process.env.FUZZ_SCHEMAS ?? 150);

describe('emitZod: coerced schemas against the server, on seeded random schemas', function () {
  this.timeout(180000);

  after(clearLoaded);

  it('is never stricter than the server, and looser only for a schema with a diagnostic', async () => {
    const rnd = mulberry32(SEED);
    const roots = Array.from({ length: SCHEMAS }, (_, i) => schema(rnd, 1 + (i % 3)));
    const manifest = parityManifest(await appBasicManifest(), { ...REFS, ...Object.fromEntries(roots.flatMap((v, i) => [[`Root${i}`, v], [`Nested${i}`, { type: 'object', properties: { v } }]])) });
    const subject = await subjectOf(manifest);
    const wrong: string[] = [];
    let silent = 0;
    for (const id of roots.flatMap((_, i) => [`test/Root${i}`, `test/Nested${i}`])) {
      if (serverRefusal(subject, id, { coerce: true }) !== undefined) continue;
      const inputs = Array.from({ length: 40 }, () => value(rnd, 2)).map((v) => (id.includes('Nested') ? { v } : v));
      const result = await parity(manifest, id, { coerce: true, variant: 'coerced' }, inputs);
      const said = diagnosticsFor(subject, id).length > 0;
      if (!said) silent++;
      wrong.push(...[...result.errors, ...result.zodStricter.map((d) => `stricter on ${show(d.input)}`), ...(said ? [] : result.zodLooser.map((d) => `looser on ${show(d.input)}`))].slice(0, 2).map((w) => `${id} ${JSON.stringify(manifest.schemas[id])} ${w}`));
    }
    expect(wrong).to.deep.equal([]);
    expect(silent, 'schemas compared both ways').to.be.greaterThan(SCHEMAS / 5);
  });
});
