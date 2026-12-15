import * as chai from 'chai';
import 'mocha';
import { Authorizer, DefaultConditionCompiler, PermissionRegistryImpl, definite } from '@spinajs/authz';
import type { Condition, Principal, PrincipalRef } from '@spinajs/authz';
import { mergeFragments } from '@spinajs/authz-ir';
import type { IRFragment, PolicyIR } from '@spinajs/authz-ir';
import { agentPrincipal, fakeModelInitContext, withCompanions } from '@spinajs/authz-testing';
import { describeAssertion, releaseSolver, verifyAssertion } from '@spinajs/authz-verify';
import type { Assertion, Formula, SatSolver, Term } from '@spinajs/authz-verify';

import { AbacModel, ConfigPolicyStore, abacToIR, loadPolicy } from '../src/index.js';
import type { Policy } from '../src/index.js';

const expect = chai.expect;

type Draft = Omit<Policy, 'source'>;
interface Solving {
  readonly k: number;
  readonly solver?: () => Promise<SatSolver | undefined>;
}

const NOW = new Date('2026-11-17T12:00:00.000Z');
const PERMISSIONS = ['doc:read', 'doc:update'];
const ASSERTIONS: readonly Assertion[] = [
  { kind: 'never', holder: 'public', permission: 'doc:read' },
  { kind: 'never', holder: 'public', permission: 'doc:update' },
  { kind: 'implies', a: 'doc:read', b: 'doc:update' },
  { kind: 'implies', a: 'doc:update', b: 'doc:read' },
  { kind: 'separated', a: 'doc:read', b: 'doc:update', on: 'same-resource' },
];

function registry(): PermissionRegistryImpl {
  const r = new PermissionRegistryImpl();
  r.register(
    PERMISSIONS.map((name) => ({ name, types: ['doc'] })),
    'test',
  );
  r.freeze();
  return r;
}

const parser = new DefaultConditionCompiler();

/** A `user` type that a relation names, so the universes hold users u1, u2 beside the principal, as an app with RBAC or ReBAC has. */
const USERS: IRFragment = { model: 'types', types: { user: { relations: {}, permissions: {} }, doc: { relations: { owner: { allowed: ['user'], source: { kind: 'tuples', store: 'test' } } }, permissions: {} } } };

function compile(policies: readonly Draft[], companions?: 'refuse'): PolicyIR {
  const loaded = policies.map((p, i) => loadPolicy({ ...p, source: 'config' }, i, { source: 'config' }, (c, where) => parser.parse(c, where)));
  const { ir, conflicts } = mergeFragments([abacToIR(loaded, registry()), USERS], companions === undefined ? {} : { principal: { companions } });
  if (conflicts.length > 0) throw new Error(`the policies do not merge: ${JSON.stringify(conflicts)}`);
  return ir;
}

async function engine(policies: readonly Draft[], companions?: 'refuse'): Promise<Authorizer> {
  const reg = registry();
  const model = new AbacModel({ stores: [new ConfigPolicyStore(policies.map((p) => ({ ...p, source: 'config' })))] });
  await model.init(fakeModelInitContext({ permissions: reg }));
  return new Authorizer({ domain: 'root', models: [model], registry: reg, conditions: new DefaultConditionCompiler(), clock: () => NOW, ...(companions === undefined ? {} : { config: { companions } }) });
}

const IDS = ['u1', 'u2', 'admin', 'nobody'];

/** The values a request is given for each `resource.*` field a policy of this file can read; `undefined` leaves the field out. */
const ROW: Readonly<Record<string, readonly unknown[]>> = {
  status: [undefined, 'open', 'frozen', 'other'],
  level: [undefined, -1, 0, 0.5, 1, 2],
  flag: [undefined, true, false],
  ownerId: [undefined, ...IDS],
  archivedAt: [undefined, '2026-01-01T00:00:00.000Z'],
};

interface Probe {
  readonly principal: Principal;
  readonly row: Readonly<Record<string, unknown>>;
}

/** Every request in the dimensions the policies read: who asks, as whom, with whom, and what the row holds. */
function probes(policies: readonly Draft[]): Probe[] {
  const text = JSON.stringify(policies);
  const reads = (...needles: string[]): boolean => needles.some((n) => text.includes(n));
  const typed = reads('principal.type', 'principalTypes', 'actor.', 'actorTypes');
  const types = typed ? ['user', 'service', 'agent', 'other'] : ['user'];
  const ids = reads('principal.id') ? IDS : ['u1'];
  const depts = reads('principal.attributes.dept') ? [undefined, 'ops', 'fin', 'other'] : [undefined];
  const companions: PrincipalRef[][] = typed ? [[], [{ type: 'user', id: 'c1' }], [{ type: 'service', id: 'c2' }]] : [[]];
  const acting = reads('actor.', 'actorTypes') ? [false, true] : [false];
  let rows: Record<string, unknown>[] = [{}];
  for (const field of Object.keys(ROW).filter((f) => reads(`resource.${f}`))) rows = rows.flatMap((row) => ROW[field].map((v) => (v === undefined ? row : { ...row, [field]: v })));
  const out: Probe[] = [];
  for (const type of types) {
    for (const id of ids) {
      for (const dept of depts) {
        for (const beside of companions) {
          const plain: Principal = { type, id, authenticated: true, source: 'test', attributes: dept === undefined ? {} : { dept } };
          const principal = beside.length === 0 ? plain : withCompanions(plain, beside);
          for (const agent of acting) for (const row of rows) out.push({ principal: agent ? agentPrincipal('a1', principal) : principal, row });
        }
      }
    }
  }
  return out;
}

interface Answer {
  /** The request, for the failure message. */
  readonly request: string;
  readonly allowed: Readonly<Record<string, boolean>>;
}

/** What the ABAC engine answers for every request. */
async function ask(policies: readonly Draft[], companions?: 'refuse'): Promise<Answer[]> {
  const authorizer = await engine(policies, companions);
  const out: Answer[] = [];
  for (const { principal, row } of probes(policies)) {
    const allowed: Record<string, boolean> = {};
    for (const permission of PERMISSIONS) allowed[permission] = definite(await authorizer.check({ principal, permission, resource: { type: 'doc', id: 'd1' }, subject: row }));
    out.push({ request: JSON.stringify({ principal, row }), allowed });
  }
  return out;
}

/** The request breaks the assertion. */
function breaks(a: Assertion, allowed: Readonly<Record<string, boolean>>): boolean {
  if (a.kind === 'never') return allowed[a.permission];
  if (a.kind === 'implies') return allowed[a.a] && !allowed[a.b];
  if (a.kind === 'separated') return allowed[a.a] && allowed[a.b];
  throw new TypeError(`${describeAssertion(a)} has no reading as one request`);
}

/** The verdict of every assertion on the policies. Throws where one is `holds` and a request the ABAC engine answers breaks it. */
async function agree(policies: readonly Draft[], solving: Solving, companions?: 'refuse'): Promise<Record<string, string>> {
  const ir = compile(policies, companions);
  const answers = await ask(policies, companions);
  const verdicts: Record<string, string> = {};
  for (const assertion of ASSERTIONS) {
    const label = describeAssertion(assertion);
    const verdict = await verifyAssertion(ir, assertion, solving);
    verdicts[label] = verdict.result;
    const broken = answers.find((a) => breaks(assertion, a.allowed));
    if (verdict.result === 'holds' && broken !== undefined) {
      throw new Error(`${label}: the ${verdict.engine} engine answers holds, and the ABAC engine answers ${JSON.stringify(broken.allowed)} for ${broken.request}; policies ${JSON.stringify(policies)}`);
    }
  }
  return verdicts;
}

/**
 * A complete solver for the formulas of this file: every boolean, and for every number every value near a constant
 * the formulas name (integers one below the least to past the greatest by the count of numbers, so that many fresh
 * values exist; quarter steps for reals, so three values fit between two neighbouring constants).
 */
const bruteForce: SatSolver = {
  solve(defs, formulas) {
    const flags = new Set<string>();
    const reals = new Map<string, boolean>();
    const constants = new Set<number>([0]);
    const term = (t: Term): void => {
      if (typeof t === 'number') constants.add(t);
      else reals.set(t.num, t.real === true);
    };
    const scan = (f: Formula): void => {
      if (typeof f === 'boolean') return;
      if ('var' in f) {
        if (!defs.has(f.var)) flags.add(f.var);
      } else if ('not' in f) scan(f.not);
      else if ('and' in f) f.and.forEach(scan);
      else if ('or' in f) f.or.forEach(scan);
      else {
        term(f.a);
        term(f.b);
      }
    };
    [...defs.values(), ...formulas].forEach(scan);
    const names = [...reals.keys()];
    const booleans = [...flags];
    if (names.length > 5 || booleans.length > 14) throw new Error(`the brute-force solver is for small formulas: ${names.length} numbers, ${booleans.length} booleans`);
    const low = Math.min(...constants) - 1;
    const high = Math.max(...constants) + names.length + 1;
    const steps = (step: number): number[] => Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step);
    const domains = names.map((name) => steps(reals.get(name) === true ? 0.25 : 1));
    const values = new Map<string, number>();
    const holds = new Set<string>();
    const number = (t: Term): number => (typeof t === 'number' ? t : (values.get(t.num) ?? 0));
    const truth = (f: Formula): boolean => {
      if (typeof f === 'boolean') return f;
      if ('var' in f) return defs.has(f.var) ? truth(defs.get(f.var)!) : holds.has(f.var);
      if ('not' in f) return !truth(f.not);
      if ('and' in f) return f.and.every(truth);
      if ('or' in f) return f.or.some(truth);
      return f.cmp === 'eq' ? number(f.a) === number(f.b) : f.cmp === 'lt' ? number(f.a) < number(f.b) : number(f.a) <= number(f.b);
    };
    const booleansFrom = (i: number): boolean => {
      if (i === booleans.length) return formulas.every(truth);
      holds.delete(booleans[i]);
      if (booleansFrom(i + 1)) return true;
      holds.add(booleans[i]);
      if (booleansFrom(i + 1)) return true;
      holds.delete(booleans[i]);
      return false;
    };
    const numbersFrom = (i: number): boolean => {
      if (i === names.length) return booleansFrom(0);
      for (const v of domains[i]) {
        values.set(names[i], v);
        if (numbersFrom(i + 1)) return true;
      }
      return false;
    };
    return Promise.resolve(numbersFrom(0) ? { holds: new Set(holds), values: new Map(values) } : undefined);
  },
};

interface Case {
  readonly name: string;
  readonly policies: readonly Draft[];
  /** The verdicts this case is about, by assertion label; the others are only held to the gate. */
  readonly verdicts: Readonly<Record<string, 'holds' | 'violated' | 'unknown'>>;
  readonly companions?: 'refuse';
}

const permit = (id: string, permission: string, extra: Partial<Draft> = {}): Draft => ({ id, effect: 'permit', permissions: [permission], ...extra });
const CLOSED = 'never(public, doc:update)';

/** The counterexamples of the three checks of this plan, each with the request that breaks it named in the title. */
const CASES: readonly Case[] = [
  {
    name: 'third check: a deny over archived rows does not close the permission for a row that is not archived',
    policies: [permit('all', 'doc:update'), { id: 'archived', effect: 'deny', permissions: ['doc:update'], when: { attr: 'resource.archivedAt', null: false } }],
    verdicts: { [CLOSED]: 'unknown' },
  },
  {
    name: 'third check: a permit for rows without a date is open for such a row',
    policies: [permit('unarchived', 'doc:update', { when: { attr: 'resource.archivedAt', null: true } })],
    verdicts: { [CLOSED]: 'unknown' },
  },
  {
    name: 'third check: a user with a service companion gets what users get and what services get',
    policies: [permit('approvers', 'doc:read', { principalTypes: ['user'] }), permit('payers', 'doc:update', { principalTypes: ['service'] })],
    verdicts: { 'separated(doc:read, doc:update)': 'violated' },
  },
  {
    name: 'companions refused: approvers and payers are proved separated, since no principal reaches a policy with a companion',
    companions: 'refuse',
    policies: [permit('approvers', 'doc:read', { principalTypes: ['user'] }), permit('payers', 'doc:update', { principalTypes: ['service'] })],
    verdicts: { 'separated(doc:read, doc:update)': 'holds' },
  },
  {
    name: 'companions refused: a policy for everyone but services is open for a user',
    companions: 'refuse',
    policies: [permit('humans', 'doc:update', { when: { not: { attr: 'principal.type', in: ['service'] } } })],
    verdicts: { [CLOSED]: 'violated' },
  },
  {
    name: 'third check: a policy for the id u2 is open for user:u2, although the universe has a u2 of its own',
    policies: [permit('vip', 'doc:update', { when: { attr: 'principal.id', eq: 'u2' } })],
    verdicts: { [CLOSED]: 'violated' },
  },
  {
    name: 'third check: the owner check is open for the owner',
    policies: [permit('owner', 'doc:update', { when: { attr: 'resource.ownerId', eq: { ref: 'principal.id' } } })],
    verdicts: { [CLOSED]: 'violated' },
  },
  {
    name: 'third check: a permission that needs a status of any value is refused a row without one',
    policies: [permit('readers', 'doc:read'), permit('either', 'doc:update', { when: { any: [{ attr: 'resource.status', eq: 'open' }, { attr: 'resource.status', ne: 'open' }] } })],
    verdicts: { 'implies(doc:read, doc:update)': 'unknown', [CLOSED]: 'violated' },
  },
  {
    name: 'a permission that needs a dept of any value is refused a principal without one',
    policies: [permit('readers', 'doc:read'), permit('any-dept', 'doc:update', { when: { any: [{ attr: 'principal.attributes.dept', eq: 'ops' }, { attr: 'principal.attributes.dept', ne: 'ops' }] } })],
    verdicts: { 'implies(doc:read, doc:update)': 'unknown' },
  },
  {
    name: 'second check: a policy for everyone but services is open for a user',
    policies: [permit('humans', 'doc:update', { when: { not: { attr: 'principal.type', in: ['service'] } } })],
    verdicts: { [CLOSED]: 'violated' },
  },
  {
    name: 'second check: a policy for the id admin is open for user:admin',
    policies: [permit('admin', 'doc:update', { when: { attr: 'principal.id', eq: 'admin' } })],
    verdicts: { [CLOSED]: 'violated' },
  },
  {
    name: 'second check: a policy for agents acting for users is open for an agent that acts for a user',
    policies: [permit('delegated', 'doc:update', { principalTypes: ['user'], actorTypes: ['agent'] })],
    verdicts: { [CLOSED]: 'violated' },
  },
  {
    name: 'an agent policy without principal types is open for an agent acting for anyone',
    policies: [permit('agents', 'doc:update', { actorTypes: ['agent'] })],
    verdicts: { [CLOSED]: 'violated' },
  },
  {
    name: 'a deny for agents leaves the permission open for a principal acting itself',
    policies: [permit('all', 'doc:update'), { id: 'no-agents', effect: 'deny', permissions: ['doc:update'], actorTypes: ['agent'] }],
    verdicts: { [CLOSED]: 'violated' },
  },
  {
    name: 'two permissions whose conditions exclude each other are proved separated',
    policies: [permit('drafts', 'doc:read', { when: { attr: 'resource.status', eq: 'open' } }), permit('archive', 'doc:update', { when: { attr: 'resource.status', eq: 'frozen' } })],
    verdicts: { 'separated(doc:read, doc:update)': 'holds', [CLOSED]: 'violated' },
  },
];

/** Deterministic PRNG (mulberry32), so a failure reproduces. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(next: () => number, xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];

/** One comparison: the grammar the encoder accepts (rolls 0 to 7 and 10) and the constructs it refuses (8 and 9; 9 is decided under `'refuse'`). */
function leaf(next: () => number): Condition {
  switch (Math.floor(next() * 11)) {
    case 0:
      return { attr: 'resource.status', [pick(next, ['eq', 'ne'])]: pick(next, ['open', 'frozen']) };
    case 1:
      return { attr: 'resource.status', [pick(next, ['in', 'nin'])]: pick(next, [['open'], ['open', 'frozen']]) };
    case 2:
      return { attr: 'resource.level', [pick(next, ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'])]: pick(next, [0, 1]) };
    case 3:
      return { attr: 'resource.flag', [pick(next, ['eq', 'ne'])]: pick(next, [true, false]) };
    case 4:
      return { attr: 'resource.ownerId', [pick(next, ['eq', 'ne'])]: { ref: 'principal.id' } };
    case 5:
      return { attr: 'principal.id', [pick(next, ['eq', 'ne'])]: pick(next, ['u1', 'u2', 'admin']) };
    case 6:
      return { attr: 'principal.id', in: pick(next, [['u2'], ['admin', 'u1']]) };
    case 7:
      return { attr: 'principal.attributes.dept', [pick(next, ['eq', 'ne'])]: pick(next, ['ops', 'fin']) };
    case 8:
      return { attr: 'resource.archivedAt', null: pick(next, [true, false]) };
    case 9:
      return { attr: 'principal.type', [pick(next, ['in', 'nin'])]: [pick(next, ['user', 'service'])] };
    default:
      return { attr: 'actor.type', eq: 'agent' };
  }
}

function condition(next: () => number, depth = 0): Condition {
  const roll = depth >= 2 ? 9 : Math.floor(next() * 10);
  if (roll === 0) return { all: [condition(next, depth + 1), condition(next, depth + 1)] };
  if (roll === 1) return { any: [condition(next, depth + 1), condition(next, depth + 1)] };
  if (roll === 2) return { not: condition(next, depth + 1) };
  if (roll === 3) {
    // True for every value and unknown when the attribute is missing: the shape the absence rule exists for.
    const c = leaf(next);
    return { any: [c, { not: c }] };
  }
  return leaf(next);
}

function policy(next: () => number, id: string): Draft {
  const target = Math.floor(next() * 8);
  return {
    id,
    effect: next() < 0.7 ? 'permit' : 'deny',
    permissions: [pick(next, ['doc:read', 'doc:update', 'doc:*'])],
    ...(target === 0 ? { principalTypes: [pick(next, ['user', 'service'])] } : {}),
    ...(target === 1 ? { actorTypes: ['agent'] } : {}),
    ...(next() < 0.8 ? { when: condition(next) } : {}),
  };
}

/** A policy set is skipped when it reads so much that its requests pass this count. */
const MAX_REQUESTS = 3000;

/** Runs `sets` drawn policy sets through the gate; how many verdicts were of each kind. */
async function drawn(seed: number, sets: number, solving: Solving, companions?: 'refuse'): Promise<Record<string, number>> {
  const next = random(seed);
  const tally: Record<string, number> = { holds: 0, violated: 0, unknown: 0 };
  let kept = 0;
  for (let draw = 0; kept < sets; draw++) {
    if (draw > sets * 20) throw new Error(`seed ${seed} draws too few policy sets under ${MAX_REQUESTS} requests`);
    const policies = [policy(next, 'p1'), ...(next() < 0.6 ? [policy(next, 'p2')] : [])];
    if (probes(policies).length > MAX_REQUESTS) continue;
    kept++;
    for (const result of Object.values(await agree(policies, solving, companions))) tally[result]++;
  }
  return tally;
}

async function fixed(c: Case, solving: Solving): Promise<void> {
  const verdicts = await agree(c.policies, solving, c.companions);
  for (const [label, want] of Object.entries(c.verdicts)) expect([label, verdicts[label]]).to.deep.equal([label, want]);
}

const carries = (p: Principal): boolean => (p.companions?.length ?? 0) > 0 || (p.onBehalfOf !== undefined && carries(p.onBehalfOf));

describe('authz-verify against the ABAC engine', function () {
  this.timeout(600_000);

  describe('with a brute-force solver', () => {
    const solving: Solving = { k: 2, solver: () => Promise.resolve(bruteForce) };

    for (const c of CASES) it(c.name, () => fixed(c, solving));

    it('answers holds for no drawn policy set that a request of the engine breaks', async () => {
      const tally = await drawn(20261117, 40, solving);
      expect(tally.holds, 'the draw proves nothing').to.be.greaterThan(0);
      expect(tally.violated, 'the draw finds no violation').to.be.greaterThan(0);
    });

    it('under refuse the engine denies every request whose principal carries a companion', async () => {
      const policies = [permit('readers', 'doc:read'), permit('typed', 'doc:read', { principalTypes: ['user'] })];
      const authorizer = await engine(policies, 'refuse');
      const refused: Array<string | undefined> = [];
      for (const { principal, row } of probes(policies)) {
        if (!carries(principal)) continue;
        refused.push((await authorizer.check({ principal, permission: 'doc:read', resource: { type: 'doc', id: 'd1' }, subject: row })).reason?.code);
      }
      expect(refused.length).to.be.greaterThan(0);
      expect(new Set(refused)).to.deep.equal(new Set(['companions_refused']));
    });

    it('under refuse, answers holds for no drawn policy set that a request of the engine breaks', async () => {
      const tally = await drawn(20261119, 20, solving, 'refuse');
      expect(tally.holds, 'the draw proves nothing').to.be.greaterThan(0);
    });
  });

  describe('with z3-solver', function () {
    const solving: Solving = { k: 2 };

    before(async function () {
      const probe = await verifyAssertion(compile([permit('probe', 'doc:update', { when: { attr: 'resource.status', eq: 'open' } })]), ASSERTIONS[1], solving);
      if (probe.code !== 'AZV090') return;
      if (process.env.CI !== undefined) throw new Error('z3-solver is not installed in CI: the gate would run with the brute-force solver only');
      console.log('    z3-solver is not installed: the z3 run of the gate is skipped');
      this.skip();
    });
    after(() => releaseSolver());

    for (const c of CASES) it(c.name, () => fixed(c, solving));

    it('answers holds for no drawn policy set that a request of the engine breaks', async () => {
      await drawn(20261118, 15, solving);
    });

    it('under refuse, answers holds for no drawn policy set that a request of the engine breaks', async () => {
      await drawn(20261120, 10, solving, 'refuse');
    });
  });
});
