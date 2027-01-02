import assert from 'node:assert/strict';
import 'mocha';
import { runLinkStoreConformance, runSecretStoreConformance, runSessionIssuerConformance, runThrottleConformance } from '../src/conformance/index.js';
import { AUTHN_RULES } from '../src/behaviour/index.js';
import type { Facet, RuleId } from '../src/behaviour/index.js';
import { runSuite } from './reference/conformance-support.js';
import type { CaseOutcome } from './reference/conformance-support.js';
import { FakeIdentityStore, MemoryLinkStore, MemoryPasswordCredentialStore, MemorySecretStore, fakeSeedPort } from '../src/fakes/index.js';
import { fakeStoreHarness, throttleHarness } from './reference/harness.js';

/** The titles a wrapper registers for the facets. */
const titlesOf = (ids: RuleId[], facets: Facet[]) =>
  ids.flatMap((id) =>
    AUTHN_RULES.get(id)!
      .cases.filter((c) => facets.includes(c.facet))
      .map((c) => c.name),
  );

const notGreen = (r: readonly CaseOutcome[]) => r.filter((c) => c.status !== 'passed').map((c) => `${c.title}: ${String(c.error)}`);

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
    assert.ok(r.length > 0 && r.every((c) => c.status === 'failed'));
  });

  it('runThrottleConformance runs the claimed A05 and A06 store facets green on FakeBackoffThrottle', async () => {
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
