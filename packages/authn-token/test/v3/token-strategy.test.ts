import 'mocha';
import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration, InvalidConfiguration, bindConfigurationContainer } from '@spinajs/configuration';
import { AuthenticationStrategy, IdentityStore, SessionIssuer, TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, IdentityRef, StrategyOutcome, TokenValidation } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemorySessionIssuer, RecordingEventListener } from '@spinajs/authn-testing';
import { AuthnAudit } from '@spinajs/authn/audit';
import { sha256 } from '@spinajs/util/crypto';
import type { DateTime } from 'luxon';

import '../../src/generator.js';
import { DbTokenService, NoTokenProfilesPolicy } from '../../src/service/index.js';
import { TokenStrategy } from '../../src/strategy/TokenStrategy.js';
import { insertUserRow, useTokenApp } from './app.js';
import { AllowedProfiles, DAY, MINUTE, NOW, SECOND, addOwner, at, bearer, ctx, mint, tokenRow as row } from './fixtures.js';
import type { Minted } from './fixtures.js';
import { tokenServiceOver, tokenStrategyOver } from './services.js';

const throttleId = (token: string): string => `token:${sha256(`authn-token-throttle:${token}`).slice(0, 32)}`;

class SpyTokenService extends DbTokenService {
  public validated: string[] = [];
  public touched: Array<{ id: string; now: Date; ip?: string; written: boolean }> = [];
  public touchError: Error | null = null;
  /** Hands the strategy a record without lastUsedAt, as two requests racing past the same stale read would see. */
  public staleRecords = false;

  public async validate(raw: string, c: AuthnContext): Promise<TokenValidation> {
    this.validated.push(raw);
    const v = await super.validate(raw, c);
    if (this.staleRecords && v.ok) {
      const { lastUsedAt: _drop, ...token } = v.token;
      return { ...v, token } as TokenValidation;
    }
    return v;
  }

  public async touch(id: string, c: AuthnContext, intervalSeconds: number): Promise<boolean> {
    if (this.touchError) {
      throw this.touchError;
    }
    const written = await super.touch(id, c, intervalSeconds);
    this.touched.push({ id, now: c.now, ...(c.ip !== undefined ? { ip: c.ip } : {}), written });
    return written;
  }
}

describe('TokenStrategy', function () {
  this.timeout(15000);

  let identities: FakeIdentityStore;
  let profiles: AllowedProfiles;
  let tokens: SpyTokenService;
  let events: RecordingEventListener;
  let strategy: TokenStrategy;

  const app = useTokenApp();
  const setToken = (key: string, value: unknown) => app().config.set(['authn', 'token', key], value);

  beforeEach(async () => {
    identities = new FakeIdentityStore();
    profiles = new AllowedProfiles();
    events = new RecordingEventListener();
    tokens = await tokenServiceOver({ identities, profiles, auditor: AuthnAudit.over([events]), type: SpyTokenService });
    strategy = tokenStrategyOver(tokens);
    await strategy.resolve();
  });

  const owner = (): Promise<IdentityRef> => addOwner(identities);
  const pat = (o: IdentityRef, over?: Record<string, unknown>): Promise<Minted> => mint(tokens, o, over);

  const millis = (d: DateTime | undefined | null): number | null => (d ? d.toMillis() : null);

  describe('shape and boot', () => {
    it('is a non-interactive bearer strategy named token', () => {
      expect(strategy).to.be.instanceOf(AuthenticationStrategy);
      expect(strategy.name).to.equal('token');
      expect(strategy.kinds).to.deep.equal(['bearer']);
      expect(strategy.interactive).to.equal(false);
    });

    it('reads as resolved after its boot check', () => {
      expect(strategy.Resolved).to.equal(true);
    });

    describe('through DI', () => {
      it('is registered as an AuthenticationStrategy under the name TokenStrategy', () => {
        expect(DI.getRegisteredTypes(AuthenticationStrategy)).to.include(TokenStrategy);
        expect(TokenStrategy.name).to.equal('TokenStrategy');
      });

      it('resolves with the registered TokenService', async () => {
        DI.register(FakeIdentityStore).as(IdentityStore);
        const resolved = await DI.resolve(TokenStrategy);
        expect(resolved).to.be.instanceOf(TokenStrategy);

        const store = DI.resolve(IdentityStore) as FakeIdentityStore;
        const a = store.add({ login: 'wired-strategy' });
        await insertUserRow(a.id);
        const service = await DI.resolve(TokenService);
        const t = await service.create(a, { name: 'wired', kind: 'pat', expiresAt: at(DAY) }, ctx());
        expect((await resolved.verify(bearer((t as Minted).plaintext), ctx())).ok).to.equal(true);
        expect(store.calls.status).to.deep.equal([a]);
      });

      it('fails at boot when no IdentityStore is registered', async () => {
        const err = await Promise.resolve()
          .then(() => DI.resolve(TokenStrategy))
          .catch((e: unknown) => e);
        expect(err).to.be.instanceOf(Error);
        expect((err as Error).message).to.match(/IdentityStore/);
      });
    });
  });

  describe('credentials outside the token format', () => {
    const rows: Array<[string, unknown]> = [
      ['a password credential', { kind: 'password', login: 'spt_login', password: 'spt_password' }],
      ['a bearer without a token', { kind: 'bearer' }],
      ['a bearer with a numeric token', { kind: 'bearer', token: 7 }],
      ['a bearer with an object token', { kind: 'bearer', token: { startsWith: () => true } }],
      ['a value without the prefix', { kind: 'bearer', token: `abc_${'a'.repeat(43)}` }],
      ['the prefix in another case', { kind: 'bearer', token: `SPT_${'a'.repeat(43)}` }],
      ['a JWT', { kind: 'bearer', token: 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1In0.c2lnbmF0dXJl' }],
      ['null', null],
      ['undefined', undefined],
      ['a value above 1024 characters', { kind: 'bearer', token: `spt_${'a'.repeat(1021)}` }],
      [
        'a throwing token getter',
        Object.defineProperty({ kind: 'bearer' }, 'token', {
          get() {
            throw new Error('hostile getter');
          },
        }),
      ],
      [
        'a throwing proxy',
        new Proxy(
          {},
          {
            get() {
              throw new Error('hostile proxy');
            },
          },
        ),
      ],
    ];

    for (const [label, c] of rows) {
      it(`${label}: not accepted, no keys, unsupported_credentials, no lookup`, async () => {
        const creds = c as Credentials;
        expect(strategy.accepts(creds)).to.equal(false);
        expect(strategy.throttleKeys(creds)).to.deep.equal([]);
        expect(await strategy.verify(creds, ctx())).to.deep.equal({ ok: false, reason: 'unsupported_credentials' });
        expect(tokens.validated).to.deep.equal([]);
      });
    }

    it('reads the token once per call, so a getter cannot swap the value after the format check', async () => {
      const values = [`spt_${'b'.repeat(43)}`, 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1In0.c2lnbmF0dXJl'];
      let reads = 0;
      const shifting = Object.defineProperty({ kind: 'bearer' }, 'token', { get: () => values[Math.min(reads++, 1)] }) as Credentials;
      expect(await strategy.verify(shifting, ctx())).to.deep.equal({ ok: false, reason: 'invalid_credentials' });
      expect(reads).to.equal(1);
      expect(tokens.validated).to.deep.equal([values[0]]);
    });

    it('reads the prefix from the config at call time', async () => {
      const token = `key_${'a'.repeat(43)}`;
      expect(strategy.accepts(bearer(token))).to.equal(false);
      setToken('prefix', 'key_');
      expect(strategy.accepts(bearer(token))).to.equal(true);
    });

    it('lets a refused authn.token configuration through instead of declining the credential', async () => {
      const refused = new InvalidConfiguration('authn.token refused', [], [{ path: 'authn.token.prefix', schema: 'authn', message: 'refused' }]);
      class RefusingConfiguration extends FrameworkConfiguration {
        public async resolve(): Promise<void> {}

        public get<T>(): T {
          throw refused;
        }
      }
      const child = DI.RootContainer.child();
      try {
        child.register(RefusingConfiguration).as(Configuration);
        await child.resolve(Configuration);
        const s = bindConfigurationContainer(tokenStrategyOver(tokens), child);
        const c = bearer(`spt_${'a'.repeat(43)}`);

        expect(() => s.accepts(c)).to.throw(InvalidConfiguration);
        expect(() => s.throttleKeys(c)).to.throw(InvalidConfiguration);
        expect(await s.verify(c, ctx()).catch((e: unknown) => e)).to.equal(refused);

        // Credentials of another kind never read authn.token, so a password login is not affected.
        for (const other of [{ kind: 'password', login: 'spt_login', password: 'spt_password' }, null, { kind: 'bearer' }] as unknown as Credentials[]) {
          const label = JSON.stringify(other);
          expect(s.accepts(other), label).to.equal(false);
          expect(s.throttleKeys(other), label).to.deep.equal([]);
          expect(await s.verify(other, ctx()), label).to.deep.equal({ ok: false, reason: 'unsupported_credentials' });
        }
        expect(tokens.validated).to.deep.equal([]);
      } finally {
        await child.dispose();
      }
    });
  });

  describe('throttle keys', () => {
    it('answers an account key from a domain-separated hash of the token', () => {
      const token = `spt_${'k'.repeat(43)}`;
      const id = throttleId(token);
      expect(id).to.match(/^token:[0-9a-f]{32}$/);

      expect(strategy.throttleKeys(bearer(token))).to.deep.equal([{ kind: 'account', value: id }]);
    });

    it('is stable across calls, differs per token and carries neither the plaintext nor its SHA-256', async () => {
      const a = await owner();
      const t = await pat(a);
      const other = await pat(a);

      const keys = strategy.throttleKeys(bearer(t.plaintext));
      expect(strategy.throttleKeys(bearer(t.plaintext))).to.deep.equal(keys);
      expect(strategy.throttleKeys(bearer(other.plaintext))).to.not.deep.equal(keys);

      for (const key of keys) {
        expect(key.value).to.not.contain(t.plaintext);
        expect(key.value).to.not.contain(t.plaintext.slice(4));
        expect(key.value).to.not.contain(sha256(t.plaintext));
        expect(key.value).to.not.contain(sha256(t.plaintext).slice(0, 32));
      }
      expect(tokens.validated).to.deep.equal([]);
    });
  });

  describe('verify', () => {
    it('answers the owner, method token and the ceiling of a personal token', async () => {
      const a = await owner();
      const t = await pat(a, { roles: ['user'], scope: { permissions: ['file:read'], resources: [{ type: 'file', id: '7' }] } });

      const outcome = await strategy.verify(bearer(t.plaintext), ctx());
      expect(outcome).to.deep.equal({
        ok: true,
        identity: a,
        method: 'token',
        ceiling: { roles: ['user'], permissions: ['file:read'], resources: [{ type: 'file', id: '7' }] },
      });
      expect(tokens.validated).to.deep.equal([t.plaintext]);
    });

    it('omits the ceiling of an unrestricted token', async () => {
      const a = await owner();
      const t = await pat(a, { kind: 'service' });
      expect(await strategy.verify(bearer(t.plaintext), ctx())).to.deep.equal({ ok: true, identity: a, method: 'token' });
    });

    it('carries a pinned profile as attributes.profile', async () => {
      const a = await owner();
      profiles.allowed = ['editor'];
      const t = await pat(a, { roles: ['editor'], profile: 'editor' });

      expect(await strategy.verify(bearer(t.plaintext), ctx())).to.deep.equal({
        ok: true,
        identity: a,
        method: 'token',
        ceiling: { roles: ['editor'] },
        attributes: { profile: 'editor' },
      });
    });

    it('copies the delegation and ceiling of an agent token', async () => {
      const a = await owner();
      const g = await pat(a, { name: 'agent', kind: 'agent', scope: { agent: true, permissions: ['file:read'] }, expiresAt: at(MINUTE * 60) });

      expect(await strategy.verify(bearer(g.plaintext), ctx())).to.deep.equal({
        ok: true,
        identity: { type: 'agent', id: g.token.id },
        method: 'token',
        ceiling: { permissions: ['file:read'], reason: 'out_of_scope' },
        delegation: { onBehalfOf: a, mode: 'inherit' },
      });
    });

    it('never carries the token record, the plaintext or the hash', async () => {
      const a = await owner();
      profiles.allowed = ['editor'];
      const t = await pat(a, { roles: ['editor'], profile: 'editor', scope: { permissions: ['file:read'] } });

      const outcome = await strategy.verify(bearer(t.plaintext), ctx(NOW, { ip: '192.0.2.1' }));
      expect(Object.keys(outcome).sort()).to.deep.equal(['attributes', 'ceiling', 'identity', 'method', 'ok']);
      const json = JSON.stringify(outcome);
      for (const secret of [t.plaintext, sha256(t.plaintext), t.token.id, t.token.name]) {
        expect(json).to.not.contain(secret);
      }
    });

    describe('failures keep the validation reason and what it names for the audit, and nothing else', () => {
      const failed = async (outcome: Promise<StrategyOutcome>, reason: string, label: string, t?: Minted) => {
        const audit = t && { identity: t.token.owner, data: { token: t.token.id, kind: t.token.kind } };
        expect({ ...(await outcome) }, label).to.deep.equal({ ok: false, reason, ...(audit ? { audit } : {}) });
      };

      it('unknown, revoked, expired and banned-owner tokens', async () => {
        const a = await owner();
        const unknown = `spt_${'u'.repeat(43)}`;
        await failed(strategy.verify(bearer(unknown), ctx()), 'invalid_credentials', 'unknown');

        const revoked = await pat(a);
        expect(await tokens.revoke(a, revoked.token.id, ctx())).to.equal(true);
        await failed(strategy.verify(bearer(revoked.plaintext), ctx()), 'revoked', 'revoked', revoked);

        const expired = await pat(a, { expiresAt: at(MINUTE) });
        await failed(strategy.verify(bearer(expired.plaintext), ctx(at(MINUTE))), 'expired', 'expired', expired);

        const banned = await pat(a);
        identities.setStatus(a, { banned: true });
        await failed(strategy.verify(bearer(banned.plaintext), ctx()), 'invalid_credentials', 'banned owner', banned);

        expect(tokens.validated).to.deep.equal([unknown, revoked.plaintext, expired.plaintext, banned.plaintext]);
        expect(tokens.touched).to.deep.equal([]);
        for (const t of [revoked, expired, banned]) {
          expect(millis((await row(t.token.id)).LastUsedAt), t.token.name).to.equal(null);
        }
      });
    });

    it('lets an infrastructure error through', async () => {
      tokens.validate = async () => {
        throw new Error('db down');
      };
      const err = await strategy.verify(bearer(`spt_${'d'.repeat(43)}`), ctx()).catch((e: unknown) => e);
      expect(err).to.be.instanceOf(Error);
      expect((err as Error).message).to.equal('db down');
    });
  });

  describe('last-used stamp', () => {
    it('stamps the first use, skips a use inside the interval and stamps again after it', async () => {
      const a = await owner();
      const t = await pat(a);
      const c = bearer(t.plaintext);

      expect((await strategy.verify(c, ctx(NOW, { ip: '192.0.2.1' }))).ok).to.equal(true);
      let stored = await row(t.token.id);
      expect(millis(stored.LastUsedAt)).to.equal(NOW.getTime());
      expect(stored.LastUsedIp).to.equal('192.0.2.1');

      expect((await strategy.verify(c, ctx(at(60 * SECOND), { ip: '192.0.2.2' }))).ok).to.equal(true);
      stored = await row(t.token.id);
      expect(millis(stored.LastUsedAt), 'exactly the interval later').to.equal(NOW.getTime());
      expect(stored.LastUsedIp).to.equal('192.0.2.1');

      expect((await strategy.verify(c, ctx(at(60 * SECOND + 1), { ip: '192.0.2.3' }))).ok).to.equal(true);
      stored = await row(t.token.id);
      expect(millis(stored.LastUsedAt)).to.equal(at(60 * SECOND + 1).getTime());
      expect(stored.LastUsedIp).to.equal('192.0.2.3');

      expect(tokens.touched.map((x) => x.written)).to.deep.equal([true, true]);
    });

    it('reads lastUsedUpdateInterval at call time', async () => {
      const a = await owner();
      const t = await pat(a);
      const c = bearer(t.plaintext);
      await strategy.verify(c, ctx());

      setToken('lastUsedUpdateInterval', 5);
      await strategy.verify(c, ctx(at(6 * SECOND)));
      expect(millis((await row(t.token.id)).LastUsedAt)).to.equal(at(6 * SECOND).getTime());
    });

    it('stores a null ip when the context has none and cuts a long one to 64 characters', async () => {
      const a = await owner();
      const t = await pat(a);
      await strategy.verify(bearer(t.plaintext), ctx());
      expect((await row(t.token.id)).LastUsedIp).to.equal(null);

      const long = `2001:db8::${'f'.repeat(80)}`;
      await strategy.verify(bearer(t.plaintext), ctx(at(DAY / 2), { ip: long }));
      expect((await row(t.token.id)).LastUsedIp).to.equal(long.slice(0, 64));
    });

    it('writes at most once per interval when requests race past the same stale record', async () => {
      const a = await owner();
      const t = await pat(a);
      tokens.staleRecords = true;

      await strategy.verify(bearer(t.plaintext), ctx(NOW, { ip: '192.0.2.1' }));
      await strategy.verify(bearer(t.plaintext), ctx(at(SECOND), { ip: '192.0.2.2' }));

      const stored = await row(t.token.id);
      expect(millis(stored.LastUsedAt)).to.equal(NOW.getTime());
      expect(stored.LastUsedIp).to.equal('192.0.2.1');
      expect(tokens.touched.map((x) => x.written)).to.deep.equal([true, false]);
    });

    it('answers ok when the stamp throws', async () => {
      const a = await owner();
      const t = await pat(a, { roles: ['user'] });
      tokens.touchError = new Error('stamp failed');

      expect(await strategy.verify(bearer(t.plaintext), ctx())).to.deep.equal({ ok: true, identity: a, method: 'token', ceiling: { roles: ['user'] } });
      expect(millis((await row(t.token.id)).LastUsedAt)).to.equal(null);
    });
  });

  describe('side effects', () => {
    let sessions: MemorySessionIssuer;

    beforeEach(() => {
      DI.register(MemorySessionIssuer).as(SessionIssuer);
    });

    it('verify publishes no event and issues no session', async () => {
      const sink = events;
      sessions = DI.resolve(SessionIssuer) as MemorySessionIssuer;
      const a = await owner();
      const t = await pat(a);
      sink.clear();

      await strategy.verify(bearer(t.plaintext), ctx());
      await strategy.verify(bearer(`spt_${'u'.repeat(43)}`), ctx());
      await strategy.verify(bearer('eyJ.eyJ.sig'), ctx());

      expect(sink.all()).to.deep.equal([]);
      expect(await sessions.storage.storedKeys()).to.deep.equal([]);
    });
  });
});

describe('DbTokenService.touch', function () {
  this.timeout(15000);

  let tokens: DbTokenService;

  useTokenApp();

  it('writes LastUsedAt and LastUsedIp only when the stored stamp is absent or older than the interval', async () => {
    const identities = new FakeIdentityStore();
    tokens = await tokenServiceOver({ identities, profiles: new NoTokenProfilesPolicy(), auditor: AuthnAudit.over([]) });
    const t = await mint(tokens, await addOwner(identities));

    expect(await tokens.touch(t.token.id, ctx(NOW, { ip: '192.0.2.1' }), 60)).to.equal(true);
    expect(await tokens.touch(t.token.id, ctx(at(SECOND), { ip: '192.0.2.2' }), 60)).to.equal(false);
    expect(await tokens.touch(t.token.id, ctx(at(60 * SECOND)), 60)).to.equal(false);

    let stored = await row(t.token.id);
    expect(stored.LastUsedAt?.toMillis()).to.equal(NOW.getTime());
    expect(stored.LastUsedIp).to.equal('192.0.2.1');

    expect(await tokens.touch(t.token.id, ctx(at(61 * SECOND)), 60)).to.equal(true);
    stored = await row(t.token.id);
    expect(stored.LastUsedAt?.toMillis()).to.equal(at(61 * SECOND).getTime());
    expect(stored.LastUsedIp).to.equal(null);

    expect(await tokens.touch(randomUUID(), ctx(), 60), 'unknown id').to.equal(false);
  });

  it('refuses an invalid ctx.now or interval', async () => {
    const identities = new FakeIdentityStore();
    tokens = await tokenServiceOver({ identities, profiles: new NoTokenProfilesPolicy() });
    for (const [now, interval] of [
      [new Date(Number.NaN), 60],
      [NOW, -1],
      [NOW, Number.NaN],
      [NOW, '60'],
    ] as const) {
      const err = await tokens.touch(randomUUID(), { now: now as Date, purpose: 'request' }, interval as number).catch((e: unknown) => e);
      expect(err, `${String(now)} / ${String(interval)}`).to.be.instanceOf(Error);
    }
  });
});
