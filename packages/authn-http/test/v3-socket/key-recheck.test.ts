import 'mocha';
import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { StrategyRegistry } from '@spinajs/authn';
import { AuthenticationStrategy, AuthnService, AuthnThrottle, CredentialExtractor, KeyRegistry, NonceStore, SecretStore } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, KeyRegistration } from '@spinajs/authn/contracts';
import { MemoryNonceStore } from '@spinajs/authn/nonces';
import { HttpSignatureStrategy, JwsAssertionStrategy, KeyStore, MemoryKeyStore, StrictJwsVerifier, assertionIssuer, keysOptionsOf, signChallenge } from '@spinajs/authn-keys';
import { MemorySecretStore, generateKeyPair, signCompactJws, signHttpRequest } from '@spinajs/authn-testing';
import type { KitKeyPair } from '@spinajs/authn-testing';
import { SocketHub, SocketServer } from '@spinajs/http-socket';
import { SocketClient } from '@spinajs/http-socket-client';
import type { SocketClientOptions } from '@spinajs/http-socket-client';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { appOrigin, bind, config, identities, seedUser, startApp, stopApp, switchHooksOn, throttle, useFakes } from '../v3-app/app.js';
import { startSockets, stopSockets } from './support.js';

const REVALIDATE_MS = 300;
/** Whole seconds, as the claims are: a credential of this lifetime is past its expiry well within STAYS_MS. */
const LIFETIME_S = 2;
const STAYS_MS = 3000;
const AUDIENCE = 'https://api.kit.test';
const TYP = 'spinajs-client+jwt';

const REVOKED = [{ code: 'unauthenticated', message: 'the server disconnected the client: unauthenticated', retryable: false }];

let keys: TestApp;
let registry: KeyRegistry;

/** The key services beside the HTTP application, which has no keys of its own. */
async function startKeys(): Promise<void> {
  const nonces = new MemoryNonceStore();
  keys = await createTestApp({
    scope: 'child',
    bootstrap: false,
    config: { authn: { keys: { assertion: { audience: AUDIENCE, skewSeconds: 0 }, httpSignature: { skewSeconds: 0 } } } },
    register: (container) => {
      container.register(MemoryKeyStore).as(KeyStore);
      container.register(MemorySecretStore).as(SecretStore);
      container.register(() => throttle).as(AuthnThrottle);
      container.register(() => nonces).as(NonceStore);
    },
  });
  registry = await keys.container.resolve(KeyRegistry);
  const deps = { registry, nonces, options: keysOptionsOf(keys.config.get('authn.keys')) };
  const assertions = new JwsAssertionStrategy({ ...deps, verifier: new StrictJwsVerifier() });
  const signatures = new HttpSignatureStrategy(deps);
  bind(AuthenticationStrategy, 'RecheckAssertionStrategy', () => assertions);
  bind(AuthenticationStrategy, 'RecheckSignatureStrategy', () => signatures);
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`${what}: not within ${timeoutMs} ms`);
    await delay(10);
  }
}

/** The services that keep `authn.strategies` or an origin they read once. */
function forgetAuthn(): void {
  for (const base of [AuthnService.name, CredentialExtractor.name]) {
    for (const type of DI.getRegisteredTypes(base) ?? []) DI.uncache(type);
    DI.uncache(base);
  }
  DI.uncache(StrategyRegistry);
}

interface Machine {
  readonly owner: IdentityRef;
  readonly key: KitKeyPair;
  readonly kid: string;
}

const ctx = (): AuthnContext => ({ now: new Date(), purpose: 'request' });

async function register(key: KitKeyPair, reg: KeyRegistration): Promise<Machine> {
  const r = await registry.register(reg, ctx());
  if (!r.ok) throw new Error(`the key was refused: ${r.code}`);
  return { owner: reg.owner, key, kid: r.key.kid };
}

function machine(o: { expiresAt?: Date } = {}): Promise<Machine> {
  const key = generateKeyPair('EdDSA');
  return register(key, { owner: { type: 'service', id: `runner-${randomUUID()}` }, actor: { type: 'user', id: 'admin' }, jwk: key.publicJwk, ...o });
}

/** AuthnService asks the IdentityStore for the status of users only; a service is ended by revoking its key. */
async function userMachine(): Promise<Machine> {
  const key = generateKeyPair('EdDSA');
  const owner = { type: 'user' as const, id: (await seedUser()).ref.id };
  const c = await registry.challenge({ purpose: 'register', owner }, ctx());
  if (!c.ok) throw new Error('the challenge was refused');
  return register(key, { owner, jwk: key.publicJwk, proof: { challengeId: c.challenge.id, signature: signChallenge(c.challenge, 'register', AUDIENCE, key.privateKey, key.alg) } });
}

const revoke = (m: Machine) => registry.revoke(m.owner, m.kid, ctx());
const nowS = () => Math.floor(Date.now() / 1000);

const assertionOf = (m: Machine): string => signCompactJws({ alg: 'EdDSA', kid: m.kid, typ: TYP }, { iss: assertionIssuer(m.owner), aud: AUDIENCE, iat: nowS(), exp: nowS() + LIFETIME_S, jti: randomUUID() }, m.key);

const signatureOf = (m: Machine): Record<string, string> =>
  signHttpRequest({ method: 'GET', targetUri: `${AUDIENCE}${config().get<string>('http.socket.path')}/?EIO=4&transport=websocket` }, m.key, m.kid, { created: nowS(), expires: nowS() + LIFETIME_S, nonce: randomUUID() }).headers;

const withAssertion = (jws: string): Partial<SocketClientOptions> => ({ auth: () => ({ token: jws }) });
const withSignature = (headers: Record<string, string>): Partial<SocketClientOptions> => ({ io: { extraHeaders: headers } });

interface Session {
  readonly client: SocketClient;
  readonly states: string[];
  readonly refused: unknown[];
}

const clients: SocketClient[] = [];

function connect(o: Partial<SocketClientOptions>): Session {
  const client = new SocketClient({ url: appOrigin(), path: config().get<string>('http.socket.path'), reconnect: { minMs: 0, maxMs: 10 }, ...o, io: { transports: ['websocket'], ...o.io } });
  clients.push(client);
  const s: Session = { client, states: [], refused: [] };
  client.on('state', (state) => void s.states.push(state));
  client.on('auth_required', (error) => void s.refused.push(error));
  return s;
}

const online = (s: Session) => until(() => s.client.state === 'online', 'online');
const connectionOf = (s: Session) => [...DI.resolve(SocketHub).Connections.values()].find((c) => c.clientId === s.client.clientId);

async function opened(o: Partial<SocketClientOptions>): Promise<Session> {
  const s = connect(o);
  await online(s);
  return s;
}

/** Waits for one passed re-check, so a close that follows has another cause than the used-up credential. */
async function rechecked(s: Session): Promise<void> {
  const at = connectionOf(s)!.auth.checkedAt;
  await until(() => (connectionOf(s)?.auth.checkedAt ?? 0) > at, 'a passed re-check');
}

async function closed(s: Session): Promise<void> {
  await until(() => s.refused.length > 0, 'closed by the server');
  expect(s.refused).to.deep.equal(REVOKED);
}

describe('@spinajs/http-socket re-checks of single-use key credentials', function () {
  this.timeout(60000);

  let undo: () => void;

  before(async () => {
    useFakes();
    await startApp();
    await switchHooksOn();

    await startKeys();
    const cfg = config();
    const strategies = cfg.get('authn.strategies');
    const publicOrigin = cfg.get('authn.http.publicOrigin');
    cfg.set('authn.strategies', [
      { name: 'keys-jws', service: 'RecheckAssertionStrategy' },
      { name: 'keys-httpsig', service: 'RecheckSignatureStrategy' },
    ]);
    cfg.set('authn.http.publicOrigin', AUDIENCE);
    forgetAuthn();
    undo = () => {
      cfg.set('authn.strategies', strategies);
      cfg.set('authn.http.publicOrigin', publicOrigin);
      forgetAuthn();
    };

    await startSockets(REVALIDATE_MS);
  });

  after(async () => {
    await stopSockets();
    undo();
    await keys.dispose();
    await stopApp();
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
  });

  const kinds: { name: string; credential: (m: Machine) => Partial<SocketClientOptions> }[] = [
    { name: 'a signed assertion', credential: (m) => withAssertion(assertionOf(m)) },
    { name: 'an HTTP signature', credential: (m) => withSignature(signatureOf(m)) },
  ];

  for (const { name, credential } of kinds) {
    describe(name, () => {
      it('keeps the socket through several re-checks, also past its own expiry', async () => {
        const m = await machine();
        const s = await opened(credential(m));
        const first = connectionOf(s)!.auth.checkedAt;

        await delay(STAYS_MS);

        expect([s.states, s.refused]).to.deep.equal([['connecting', 'online'], []]);
        expect(connectionOf(s)!.auth.checkedAt).to.be.greaterThan(first + LIFETIME_S * 1000);
      });

      it('is still refused in a second handshake while the first socket is open', async () => {
        const m = await machine();
        const o = credential(m);
        const first = await opened(o);
        const second = connect(o);

        await until(() => second.refused.length > 0, 'the replay refused');

        expect(second.states).to.not.include('online');
        expect(first.client.state).to.equal('online');
      });

      it('closes the socket once the key is revoked', async () => {
        const m = await machine();
        const s = await opened(credential(m));
        await rechecked(s);
        expect(await revoke(m)).to.equal(true);
        await closed(s);
      });

      it('closes the socket once the key expires', async () => {
        const m = await machine({ expiresAt: new Date(Date.now() + 1500) });
        const s = await opened(credential(m));
        await rechecked(s);
        await closed(s);
      });

      it('closes the socket once the user is disabled or deleted', async () => {
        const disabled = await userMachine();
        const deleted = await userMachine();
        const a = await opened(credential(disabled));
        const b = await opened(credential(deleted));
        await rechecked(a);
        await rechecked(b);
        identities.setStatus(disabled.owner, { active: false });
        identities.remove(deleted.owner);
        await closed(a);
        await closed(b);
      });
    });
  }

  it('connection state recovery claims the fresh assertion, and later checks judge that one', async () => {
    const m = await machine();
    const sent: string[] = [];
    const s = await opened({
      auth: () => {
        sent.push(assertionOf(m));
        return { token: sent[sent.length - 1] };
      },
    });

    // recovery replays from the last packet the client got, so it needs one
    const before = connectionOf(s)!;
    let pinged = false;
    s.client.on('recheck.ping', () => void (pinged = true));
    before.emit('recheck.ping', {});
    await until(() => pinged, 'the ping');

    DI.get(SocketServer)!.Io!.of('/').sockets.get(before.id)!.conn.close();
    await until(() => connectionOf(s) !== undefined && connectionOf(s) !== before, 'the recovery');
    expect([connectionOf(s)!.recovered, sent.length]).to.deep.equal([true, 2]);

    // sent well before it expires, so only its claimed jti can refuse it
    const replay = connect(withAssertion(sent[1]));
    await until(() => replay.refused.length > 0, 'the replay refused');

    await delay(STAYS_MS);
    expect([s.client.state, s.refused]).to.deep.equal(['online', []]);

    expect(await revoke(m)).to.equal(true);
    await closed(s);
  });
});
