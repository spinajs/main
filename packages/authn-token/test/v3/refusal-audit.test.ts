import 'mocha';
import { expect } from 'chai';
import '@spinajs/authn';
import { AuthnEventListener, AuthnService, IdentityStore, PrincipalFactory, SessionIssuer, TokenService } from '@spinajs/authn/contracts';
import type { AuthnEvent, IdentityRef } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import { sha256 } from '@spinajs/util/crypto';

import { connection, logged, useTokenApp } from './app.js';
import { HOUR, MINUTE, NOW, addOwner, at, bearer, ctx, mint } from './fixtures.js';
import type { Minted } from './fixtures.js';

const IP = '192.0.2.10';

// The real DefaultAuthnService over TokenStrategy and DbTokenService.
describe('audit event of a refused token', function () {
  this.timeout(15_000);

  const app = useTokenApp({ authn: { strategies: [{ name: 'token', service: 'TokenStrategy' }] } });

  let identities: FakeIdentityStore;
  let events: RecordingEventListener;
  let tokens: TokenService;
  let service: AuthnService;
  let owner: IdentityRef;

  beforeEach(async () => {
    const { container } = app();
    identities = new FakeIdentityStore();
    events = new RecordingEventListener();
    container.register(() => identities).as(IdentityStore);
    container.register(() => events).as(AuthnEventListener);
    container.register(() => new RecordingPrincipalFactory()).as(PrincipalFactory);
    container.register(() => new MemorySessionIssuer()).as(SessionIssuer);
    tokens = await container.resolve(TokenService);
    service = await container.resolve(AuthnService);
    owner = await addOwner(identities);
  });

  /** The events of one refused use, whose answer names nothing but `reason`. */
  async function refuse(plaintext: string, reason: string, now: Date = NOW): Promise<readonly AuthnEvent[]> {
    events.clear();
    expect(await service.authenticate(bearer(plaintext), ctx(now, { ip: IP }))).to.deep.equal({ status: 'failure', reason });

    // The query log of the ORM has the bindings of each statement in a field, by design.
    const ownEntries = logged().filter(({ Variables }) => !Variables.logger.startsWith('orm-driver'));
    const written = JSON.stringify([events.all(), ownEntries]);
    for (const secret of [plaintext, plaintext.slice(4), sha256(plaintext)]) {
      expect(written).to.not.contain(secret);
    }
    return events.all();
  }

  const event = (reason: string, now: Date, about: Partial<AuthnEvent> = {}): AuthnEvent => ({ type: 'token.use', outcome: 'failure', strategy: 'token', reason, at: now, ip: IP, ...about });
  const named = (t: Minted): Partial<AuthnEvent> => ({ identity: owner, data: { token: t.token.id, kind: t.token.kind } });

  it('names an expired token and its owner', async () => {
    const t = await mint(tokens, owner, { expiresAt: at(MINUTE) });
    expect(await refuse(t.plaintext, 'expired', at(MINUTE))).to.deep.equal([event('expired', at(MINUTE), named(t))]);
  });

  it('names a revoked token and its owner, also when it was accepted before', async () => {
    const t = await mint(tokens, owner);
    expect((await service.authenticate(bearer(t.plaintext), ctx())).status).to.equal('success');
    expect(await tokens.revoke(owner, t.token.id, ctx())).to.equal(true);
    expect(await refuse(t.plaintext, 'revoked')).to.deep.equal([event('revoked', NOW, named(t))]);
  });

  it('names the owner of a refused agent token, not the agent', async () => {
    const t = await mint(tokens, owner, { kind: 'agent', scope: { agent: true }, expiresAt: at(HOUR) });
    expect(await refuse(t.plaintext, 'expired', at(HOUR))).to.deep.equal([event('expired', at(HOUR), named(t))]);
  });

  it('names a token refused for its banned owner', async () => {
    const t = await mint(tokens, owner);
    identities.setStatus(owner, { banned: true });
    expect(await refuse(t.plaintext, 'invalid_credentials')).to.deep.equal([event('invalid_credentials', NOW, named(t))]);
  });

  it('names the token alone when its owner is gone', async () => {
    const t = await mint(tokens, owner);
    await connection().update().in('rbac_access_tokens').update({ user_id: 999_999 }).where({ Uuid: t.token.id });
    expect(await refuse(t.plaintext, 'invalid_credentials')).to.deep.equal([event('invalid_credentials', NOW, { data: { token: t.token.id, kind: 'pat' } })]);
  });

  it('names neither a token nor an owner for an unknown token', async () => {
    expect(await refuse(`spt_${'u'.repeat(43)}`, 'invalid_credentials')).to.deep.equal([event('invalid_credentials', NOW)]);
  });
});
