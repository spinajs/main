import assert from 'node:assert/strict';
import 'mocha';
import { bites, planCases, runAuthnBehaviour, settleCase } from '../src/behaviour/index.js';
import type { HarnessContext } from '../src/behaviour/index.js';
import { FakeIdentityStore, MemoryLinkStore, MemoryPasswordCredentialStore, fakeSeedPort } from '../src/fakes/index.js';
import { UnsupportedConfig } from '../src/harness/index.js';
import type { Harness } from '../src/harness/index.js';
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

const logSinkExtras =
  (sink: () => ReferenceLogSink = () => new ReferenceLogSink()): ReferenceExtras =>
  (base, parts) => {
    const logs = sink();
    parts.listeners.push(logs);
    return { logs, service: withLoginHints(base.service!, logs) };
  };

const coreFactory =
  (extras = logSinkExtras()) =>
  (ctx: HarnessContext): Harness =>
    referenceHarness(ctx, extras);

runAuthnBehaviour(['A19'], linkStoreHarness, { title: 'kit fakes: MemoryLinkStore', facets: ['A19/store'], claim: ['A19/store'] });

runAuthnBehaviour(['A21'], coreFactory(), { title: 'reference: A21/log', facets: ['A21/log'], claim: ['A21/log'] });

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

describe('A12 identity layer refuses everything mutant', () => {
  const factory =
    (acceptsPlain: boolean) =>
    (ctx: HarnessContext): Harness => ({
      ...linkStoreHarness(ctx),
      identityMeta: { set: async (_id, key) => ({ ok: acceptsPlain && !key.includes(':pwd') && !/^(2fa|user:(2fa|pwd_reset|pwd|login|ban|invite)):/.test(key) }) },
    });

  it('A12 the identity layer accepts a plain key fails when every key is refused', () => bites('A12 the identity layer accepts a plain key', factory(true), factory(false)));
});
