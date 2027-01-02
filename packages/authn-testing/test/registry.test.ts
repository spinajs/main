import assert from 'node:assert/strict';
import 'mocha';
import { AUTHN_RULES, FACET_KINDS, RULE_IDS } from '../src/behaviour/index.js';
import type { RuleId } from '../src/behaviour/index.js';

const FACET_MAP = ['A01/core', 'A02/core', 'A02/external', 'A02/local', 'A02/http', 'A05/store', 'A05/core', 'A05/http', 'A06/store', 'A06/core', 'A07/store', 'A07/http', 'A08/store', 'A08/http', 'A09/core', 'A09/store', 'A09/http', 'A10/step', 'A10/totp', 'A10/core', 'A10/flow', 'A10/http', 'A11/store', 'A11/http', 'A13/core', 'A13/http', 'A13/oidc', 'A14/token', 'A14/http', 'A15/token', 'A15/core', 'A17/keys', 'A17/jws', 'A17/core', 'A17/http', 'A19/store', 'A19/core', 'A20/core', 'A20/http', 'A21/core', 'A21/log', 'A22/http', 'A23/core', 'A23/http', 'A30/http', 'A32/core', 'A34/store', 'A34/http'];

// The titles of the cases that stop a known attack, and their facets.
const SR_TITLES: readonly [string, string][] = [
  ['SR-03 spoofed X-Forwarded-For is ignored', 'A05/http'],
  ['SR-03 credential stuffing from one IP backs off', 'A06/store'],
  ['SR-04 unknown login costs a hash', 'A02/local'],
  ['SR-05 parallel burst verifies only free attempts', 'A05/store'],
  ['SR-05 attacker cannot lock the owner out', 'A06/store'],
  ['SR-06 banning the impersonator ends the impersonation', 'A20/core'],
  ['SR-06 impersonation expires after maxMinutes', 'A20/core'],
  ['SR-07 pending session cannot impersonate', 'A09/http'],
  ['SR-07 pending whoami shows only MfaRequired', 'A09/http'],
  ['SR-08 minting a token needs fresh auth', 'A13/http'],
  ['SR-09 TOTP secret encrypted at rest', 'A10/totp'],
  ['SR-11 a login publishes its success and session.issue events', 'A21/core'],
  ['SR-12 cross-origin cookie POST refused', 'A22/http'],
  ['SR-15', 'A10/totp'],
  ['SR-18', 'A07/store'],
  ['SR-19 failed-login events carry no login string', 'A21/core'],
  ['SR-19 failed logins log no login string', 'A21/log'],
  ['SR-20', 'A13/core'],
];

const allCases = () => [...AUTHN_RULES.values()].flatMap((r) => r.cases.map((c) => ({ rule: r.id, c })));

describe('behaviour registry', () => {
  it('the registry holds the rules of RULE_IDS in order', () => {
    assert.deepStrictEqual([...AUTHN_RULES.keys()], [...RULE_IDS]);
  });

  it('each rule has cases under its own id', () => {
    for (const [id, rule] of AUTHN_RULES) {
      assert.strictEqual(rule.id, id);
      assert.ok(rule.cases.length > 0, id);
    }
  });

  it('no case of the large tables goes missing', () => {
    const pinned = { A02: 14, A05: 10, A06: 25, A07: 12, A09: 16, A22: 30 };
    const counts = Object.fromEntries(Object.keys(pinned).map((id) => [id, AUTHN_RULES.get(id as RuleId)!.cases.length]));
    assert.deepStrictEqual(counts, pinned);
  });

  it('case names are unique and start with the rule id', () => {
    const names = allCases().map(({ c }) => c.name);
    assert.strictEqual(new Set(names).size, names.length, 'duplicate case names');
    for (const { rule, c } of allCases()) {
      assert.ok(c.name.startsWith(`${rule} `), c.name);
    }
  });

  it('facets belong to their rule, use a facet kind and appear in the facet map', () => {
    for (const { rule, c } of allCases()) {
      const [id, kind] = c.facet.split('/');
      assert.strictEqual(id, rule, c.name);
      assert.ok((FACET_KINDS as readonly string[]).includes(kind), `${c.name}: ${c.facet}`);
      assert.ok(FACET_MAP.includes(c.facet), `${c.name}: ${c.facet} is not in the facet map`);
    }
  });

  it('every facet of the facet map occurs in its rule', () => {
    const used = new Set(allCases().map(({ c }) => c.facet));
    for (const f of FACET_MAP) {
      assert.ok(used.has(f as never), `no case for ${f}`);
    }
  });

  it('no case lists a need twice', () => {
    for (const { c } of allCases()) {
      assert.strictEqual(new Set(c.needs).size, c.needs.length, `${c.name}: duplicate needs`);
    }
  });

  it('every in-kit SR title occurs exactly once, on its facet', () => {
    for (const [title, facet] of SR_TITLES) {
      const hits = allCases().filter(({ c }) => c.name.includes(` ${title}`));
      assert.strictEqual(hits.length, 1, `${title}: ${hits.map((x) => x.c.name).join(' | ')}`);
      assert.strictEqual(hits[0].c.facet, facet, title);
    }
  });
});
