import assert from 'node:assert/strict';
import 'mocha';
import { runLinkStoreConformance, runSecretStoreConformance, runSessionIssuerConformance, runThrottleConformance, sessionKitHarness } from '../src/conformance/index.js';
import { AUTHN_RULES } from '../src/behaviour/index.js';
import type { Facet, RuleId } from '../src/behaviour/index.js';
import { runSuite } from './reference/conformance-support.js';
import type { CaseOutcome } from './reference/conformance-support.js';
import { FakeClock, FakeIdentityStore, MemoryLinkStore, MemoryPasswordCredentialStore, MemorySecretStore, MemorySessionIssuer, fakeSeedPort } from '../src/fakes/index.js';
import { UnsupportedConfig } from '../src/harness/index.js';
import type { ConfigOverrides } from '../src/harness/index.js';
import { fakeStoreHarness, throttleHarness } from './reference/harness.js';

const UNTRANSCRIBED = ' [pending: not transcribed yet (PENDING_TRANSCRIPTION)]';

/** Titles the wrapper registers: each case of the facets, or one pending case for a rule still waiting for transcription. */
const titlesOf = (ids: RuleId[], facets: Facet[]) =>
  ids.flatMap((id) => {
    const cases = AUTHN_RULES.get(id)!.cases;
    return cases.length === 0 ? [`${id}${UNTRANSCRIBED}`] : cases.filter((c) => facets.includes(c.facet)).map((c) => c.name);
  });

const notGreen = (r: readonly CaseOutcome[]) => r.filter((c) => c.status === 'failed' || (c.status === 'pending' && !c.title.endsWith(UNTRANSCRIBED))).map((c) => `${c.title}: ${String(c.error)}`);

describe('store conformance wrappers', function () {
  this.timeout(300_000);

  it('runSessionIssuerConformance runs the claimed A07, A08, A09 and A34 store facets green on MemorySessionIssuer', async () => {
    const r = await runSuite((bdd) => runSessionIssuerConformance((ctx) => fakeStoreHarness(ctx), { bdd }));
    assert.deepStrictEqual(notGreen(r), []);
    assert.deepStrictEqual(
      r.map((c) => c.title),
      titlesOf(['A07', 'A08', 'A09', 'A34'], ['A07/store', 'A08/store', 'A09/store', 'A34/store']),
    );
  });

  it('runSessionIssuerConformance claims its facets: a missing port fails', async () => {
    const r = await runSuite((bdd) => runSessionIssuerConformance(() => ({}), { bdd }));
    const transcribed = r.filter((c) => !c.title.endsWith(UNTRANSCRIBED));
    assert.ok(transcribed.length > 0 && transcribed.every((c) => c.status === 'failed'));
  });

  describe('sessionKitHarness', () => {
    const asked: Record<string, unknown>[] = [];
    const harness = sessionKitHarness('ShopSessionStore', async (session) => {
      asked.push(session);
      const issuer = new MemorySessionIssuer();
      return { issuer, storage: issuer.storage, dispose: async () => undefined };
    });
    const build = async (config: ConfigOverrides) => harness({ rule: 'A08', facet: 'A08/store', caseName: 'a case', clock: new FakeClock(), config });

    it('asks for the store with the settings of the case over the shipped defaults', async () => {
      await build({ authn: { session: { expiration: { ttl: 5 } } } });
      assert.deepStrictEqual(asked.at(-1), { service: 'ShopSessionStore', expiration: { service: 'SlidingCappedExpiration', ttl: 5, maxLifetime: 480 }, pendingTtlSeconds: 300 });
    });

    it('refuses a setting outside authn.session', async () => {
      await assert.rejects(build({ authn: { linking: { jit: true } } }), (error) => error instanceof UnsupportedConfig && error.keys.join() === 'authn.linking');
    });
  });

  it('runThrottleConformance runs the claimed A05 and A06 store facets green on the reference throttle', async () => {
    const r = await runSuite((bdd) => runThrottleConformance((ctx) => throttleHarness(ctx), { bdd }));
    assert.deepStrictEqual(notGreen(r), []);
    assert.deepStrictEqual(
      r.map((c) => c.title),
      titlesOf(['A05', 'A06'], ['A05/store', 'A06/store']),
    );
  });

  it('runSecretStoreConformance and runLinkStoreConformance run green on MemorySecretStore and MemoryLinkStore', async () => {
    const seed = () => fakeSeedPort(new FakeIdentityStore(), new MemoryPasswordCredentialStore());
    const secrets = await runSuite((bdd) =>
      runSecretStoreConformance(
        () => {
          const store = new MemorySecretStore();
          return { seed: seed(), secrets: store, secretStorage: { rows: async () => store.rows() } };
        },
        { bdd },
      ),
    );
    const links = await runSuite((bdd) => runLinkStoreConformance(() => ({ seed: seed(), links: new MemoryLinkStore() }), { bdd }));
    assert.deepStrictEqual(notGreen([...secrets, ...links]), []);
    assert.deepStrictEqual(
      secrets.map((c) => c.title),
      titlesOf(['A11'], ['A11/store']),
    );
    assert.deepStrictEqual(
      links.map((c) => c.title),
      titlesOf(['A19'], ['A19/store']),
    );
  });

  it('the secret store and link store wrappers claim their facets: an empty harness fails', async () => {
    const r = [...(await runSuite((bdd) => runSecretStoreConformance(() => ({}), { bdd }))), ...(await runSuite((bdd) => runLinkStoreConformance(() => ({}), { bdd })))];
    assert.ok(r.length > 0 && r.every((c) => c.status === 'failed'));
  });
});
