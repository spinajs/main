import assert from 'node:assert/strict';
import 'mocha';
import { AuthnEventListener } from '@spinajs/authn/contracts';
import type { AuthnEvent } from '@spinajs/authn/contracts';
import { planCases, runAuthnBehaviour, settleCase } from '../src/behaviour/index.js';
import type { Facet, HarnessContext, HarnessFactory, RuleId } from '../src/behaviour/index.js';
import { FakeIdentityStore, FakeImpersonationGuard, MemoryLinkStore, MemoryPasswordCredentialStore, fakeSeedPort } from '../src/fakes/index.js';
import { UnsupportedConfig } from '../src/harness/index.js';
import type { EventsPort, Harness } from '../src/harness/index.js';
import { referenceAccountLinks } from './reference/account-links.js';
import { referenceHarness } from './reference/harness.js';
import type { ReferenceExtras } from './reference/harness.js';
import { referenceHttpHarness } from './reference/http-app.js';
import { ReferenceLogSink, withLoginHints } from './reference/log-sink.js';

/** A19/store over MemoryLinkStore, the reference semantics of the link store facet (design §2.13). */
function linkStoreHarness(ctx: HarnessContext): Harness {
  if (Object.keys(ctx.config).length > 0) {
    throw new UnsupportedConfig(Object.keys(ctx.config));
  }
  return { seed: fakeSeedPort(new FakeIdentityStore(), new MemoryPasswordCredentialStore()), links: new MemoryLinkStore() };
}

/** The reference does not apply freshAuth; the account link port reads it from the case config instead. */
function withoutFreshAuth(ctx: HarnessContext): HarnessContext {
  const { freshAuth: _freshAuth, ...authn } = ctx.config.authn ?? {};
  return { ...ctx, config: { ...ctx.config, authn } };
}

const logSinkExtras =
  (sink: () => ReferenceLogSink = () => new ReferenceLogSink()): ((ctx: HarnessContext) => ReferenceExtras) =>
  (ctx) =>
  (base, parts) => {
    const logs = sink();
    parts.listeners.push(logs);
    return { logs, accountLinks: referenceAccountLinks(parts, ctx.config.authn?.freshAuth?.maxAgeSeconds), service: withLoginHints(base.service!, logs) };
  };

const coreFactory =
  (extras = logSinkExtras()) =>
  (ctx: HarnessContext): Harness =>
    referenceHarness(withoutFreshAuth(ctx), extras(ctx));

const CORE_FACETS: Facet[] = ['A19/core', 'A21/core', 'A21/log', 'A23/core'];

runAuthnBehaviour(['A19'], linkStoreHarness, { title: 'kit fakes: MemoryLinkStore', facets: ['A19/store'], claim: ['A19/store'] });

runAuthnBehaviour(['A19', 'A21', 'A23'], coreFactory(), { title: 'reference: A19, A21 and A23 core facets, A21/log', facets: CORE_FACETS, claim: CORE_FACETS });

runAuthnBehaviour(['A23'], (ctx) => referenceHttpHarness(ctx), { title: 'reference http app: A23/http', facets: ['A23/http'], claim: ['A23/http'] });

describe('A21 SR-19 log mutant', () => {
  const NAME = 'A21 SR-19 failed logins log no login string';
  const plan = () => planCases(['A21'], { facets: ['A21/log'] }).filter((p) => p.kase.name === NAME);

  it('passes with the keyed-hash log sink', async () => {
    assert.strictEqual(plan().length, 1);
    const r = await settleCase(plan()[0], coreFactory());
    assert.strictEqual(r.status, 'passed', String(r.error));
  });

  it('fails when the log sink writes the login string as it is', async () => {
    const r = await settleCase(plan()[0], coreFactory(logSinkExtras(() => new ReferenceLogSink({ rawLogins: true }))));
    assert.strictEqual(r.status, 'failed');
    assert.ok(String(r.error).includes('holds a login string'), String(r.error));
  });
});

/** The mutant of the SR-19 events check: a failed login's events carry the login of the attempt in `data`. */
class LoginEchoSink extends AuthnEventListener implements EventsPort {
  private readonly seen: AuthnEvent[] = [];

  constructor(private readonly hints: ReferenceLogSink) {
    super();
  }

  async on(e: AuthnEvent): Promise<void> {
    this.seen.push(e.outcome === 'failure' && this.hints.hint !== null ? { ...e, data: { ...e.data, login: this.hints.hint } } : e);
  }

  all(): readonly AuthnEvent[] {
    return [...this.seen];
  }

  clear(): void {
    this.seen.length = 0;
  }
}

describe('A21 SR-19 events mutant', () => {
  const NAME = 'A21 SR-19 failed-login events carry no login string';
  const echoing =
    (ctx: HarnessContext): ReferenceExtras =>
    (base, parts) => {
      const extras = logSinkExtras()(ctx)(base, parts);
      const events = new LoginEchoSink(extras.logs as ReferenceLogSink);
      parts.listeners.push(events);
      return { ...extras, events };
    };

  it('fails when a failed login publishes its login string', () => assertBites('A21', 'A21/core', NAME, coreFactory(), coreFactory(echoing)));
});

const named = (rule: RuleId, facet: Facet, name: string) => {
  const found = planCases([rule], { facets: [facet] }).filter((p) => p.kase.name === name);
  assert.strictEqual(found.length, 1, `one case named ${name}`);
  return found[0];
};

async function assertBites(rule: RuleId, facet: Facet, name: string, good: HarnessFactory, bad: HarnessFactory): Promise<void> {
  const ok = await settleCase(named(rule, facet, name), good);
  assert.strictEqual(ok.status, 'passed', `unmutated: ${String(ok.error)}`);
  const failed = await settleCase(named(rule, facet, name), bad);
  assert.strictEqual(failed.status, 'failed', 'mutated');
}

describe('A19 no-op account link port mutant', () => {
  const noop =
    (ctx: HarnessContext): ReferenceExtras =>
    (base, parts) => ({
      ...logSinkExtras()(ctx)(base, parts),
      accountLinks: {
        link: async (_s, external) => ({ ok: true, link: { id: 'kit-noop', identity: { type: 'user', id: 'nobody' }, provider: external.provider, subject: external.subject, linkedAt: new Date() } }),
        unlink: async () => ({ ok: true }),
      },
    });
  const bad = (ctx: HarnessContext) => coreFactory(noop)(ctx);

  for (const name of ["A19 linking needs the identity's own fresh session: fresh", 'A19 unlinking the last usable credential is refused: password and one link']) {
    it(`${name} fails`, () => assertBites('A19', 'A19/core', name, coreFactory(), bad));
  }
});

describe('A19 link store mutant', () => {
  const NAME = 'A19 the same subject at another provider is another link';

  class ListsEveryLink extends MemoryLinkStore {
    async list() {
      return this.links;
    }
  }

  it('fails when list answers the links of every identity', () => assertBites('A19', 'A19/store', NAME, linkStoreHarness, (ctx) => ({ ...linkStoreHarness(ctx), links: new ListsEveryLink() })));
});

describe('A19 jit mutant', () => {
  const NAME = 'A19 an unknown external subject gets an identity and a link with jit on';

  it('fails when authn.linking.jit is not applied', () => assertBites('A19', 'A19/core', NAME, coreFactory(), (ctx) => coreFactory()({ ...ctx, config: {} })));
});

describe('A23 session attribute mutants', () => {
  const NAME = 'A23 sessions do not keep strategy attributes';
  const MANY = Array.from({ length: 200 }, (_, i) => i);
  const LONG = 'x'.repeat(20_000);

  const keeping =
    (value: unknown) =>
    (ctx: HarnessContext): ReferenceExtras =>
    (base, parts) => {
      const restore = parts.sessions.restore.bind(parts.sessions);
      parts.sessions.restore = async (raw) => {
        const s = await restore(raw);
        return s && Object.assign(Object.create(s) as typeof s, { data: new Map([...s.data, ['kit', value]]) });
      };
      return logSinkExtras()(ctx)(base, parts);
    };

  // Values that a shortened print of the data would hide.
  for (const [label, value] of [
    ['after many array entries', [...MANY, 'kit-p']],
    ['after many map entries', new Map<number, unknown>([...MANY.map((i) => [i, i] as const), [-1, 'kit-p']])],
    ['after many set entries', new Set([...MANY, 'kit-p'])],
    ['at the end of a long string', `${LONG}kit-p`],
    ['deep in an object', { a: { b: { c: { d: { e: 'kit-p' } } } } }],
  ] as const) {
    it(`fails when a session keeps the value ${label}`, () => assertBites('A23', 'A23/core', NAME, coreFactory(), coreFactory(keeping(value))));
  }
});

describe('A20 SR-06 expiry mutant', () => {
  const NAME = 'A20 SR-06 impersonation expires after maxMinutes';

  /** A stub ImpersonationPort over the reference parts; `stripOnly` expires by dropping the marker and keeping the target. */
  const factory =
    (stripOnly: boolean) =>
    (ctx: HarnessContext): Harness => {
      const maxMinutes = ctx.config.authn?.impersonation?.maxMinutes ?? 60;
      const { impersonation: _impersonation, ...authn } = ctx.config.authn ?? {};
      return referenceHarness(withoutFreshAuth({ ...ctx, config: { ...ctx.config, authn } }), (_b, parts) => {
        const started = new Map<string, number>();
        const guard = new FakeImpersonationGuard();
        return {
          guard,
          impersonation: {
            async start(session, target, c) {
              const from = await parts.sessions.restore(session.id);
              if (!from) return { ok: false };
              await parts.sessions.revoke(session);
              const next = await parts.sessions.issue(target, { ...from.facts, impersonator: { type: from.identity.type, id: from.identity.id } });
              started.set(next.id, c.now.getTime());
              return { ok: true, session: next };
            },
            async stop() {
              return null;
            },
            async principalOf(session, c) {
              const row = await parts.sessions.restore(session.id);
              if (!row) return null;
              if (c.now.getTime() - (started.get(session.id) ?? 0) > maxMinutes * 60_000) {
                await parts.events.on({ type: 'impersonation.expire', at: c.now, outcome: 'success', identity: row.identity });
                return stripOnly ? parts.principals.principalOf(row.identity, { ...row.facts, impersonator: undefined }, {}) : null;
              }
              return parts.principals.principalOf(row.identity, row.facts, {});
            },
          },
        };
      });
    };

  it('fails when expiry only drops the impersonator marker', () => assertBites('A20', 'A20/core', NAME, factory(false), factory(true)));
});
