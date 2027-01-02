import 'mocha';
import { expect } from 'chai';
import type { AuthnContext, IdentityRef, TokenCreateOptions, TokenValidation } from '@spinajs/authn/contracts';
import { FakeIdentityStore } from '@spinajs/authn-testing';
import { AuthnAudit } from '@spinajs/authn/audit';

import '../../src/generator.js';
import { DbTokenService } from '../../src/service/index.js';
import { TokenStrategy } from '../../src/strategy/TokenStrategy.js';
import { connection, useTokenApp } from './app.js';
import { AllowedProfiles, DAY, MINUTE, addOwner, at, bearer, ctx, mint } from './fixtures.js';
import type { Minted } from './fixtures.js';
import { tokenServiceOver, tokenStrategyOver } from './services.js';

const TABLE = 'rbac_access_tokens';
type Valid = Extract<TokenValidation, { ok: true }>;

describe('agent tokens (A15)', function () {
  this.timeout(15000);

  let identities: FakeIdentityStore;
  let profiles: AllowedProfiles;
  let tokens: DbTokenService;
  let strategy: TokenStrategy;

  const app = useTokenApp();
  const setToken = (key: string, value: unknown) => app().config.set(['authn', 'token', key], value);

  beforeEach(async () => {
    identities = new FakeIdentityStore();
    profiles = new AllowedProfiles();
    tokens = await tokenServiceOver({ identities, profiles, auditor: AuthnAudit.over([]) });
    strategy = tokenStrategyOver(tokens);
    await strategy.resolve();
  });

  const owner = (): Promise<IdentityRef> => addOwner(identities);
  const pat = (o: IdentityRef, over?: Record<string, unknown>): Promise<Minted> => mint(tokens, o, over);
  const agentOptions = (expiresAt: Date, scope: Record<string, unknown> = {}) => ({ name: 'agent', kind: 'agent', scope: { agent: true, ...scope }, expiresAt }) as unknown as TokenCreateOptions;
  const agent = (o: IdentityRef, scope?: Record<string, unknown>, expiresAt: Date = at(60 * MINUTE)): Promise<Minted> => mint(tokens, o, { ...agentOptions(expiresAt, scope) });

  async function valid(plaintext: string, c: AuthnContext = ctx()): Promise<Valid> {
    const v = await tokens.validate(plaintext, c);
    if (!v.ok) {
      throw new Error(`not valid: ${JSON.stringify(v)}`);
    }
    return v;
  }

  /** Hand-edits a stored row, as an operator with database access could. */
  async function edit(id: string, values: Record<string, unknown>): Promise<void> {
    await connection().update().in(TABLE).update(values).where({ Uuid: id });
  }

  async function failsClosed(plaintext: string, label: string): Promise<void> {
    expect(await tokens.validate(plaintext, ctx()), label).to.deep.include({ ok: false, reason: 'invalid_credentials' });
    expect(await strategy.verify(bearer(plaintext), ctx()), label).to.deep.include({ ok: false, reason: 'invalid_credentials' });
  }

  describe('a stored row must agree with its kind', () => {
    it('fails closed on an agent row whose Scope lacks agent: true', async () => {
      const a = await owner();
      for (const [label, scope] of [
        ['agent key missing', JSON.stringify({ permissions: ['file:read'] })],
        ['agent: false', JSON.stringify({ agent: false })],
        ['agent: "true"', JSON.stringify({ agent: 'true' })],
        ['agent: 1', JSON.stringify({ agent: 1 })],
        ['no Scope', null],
      ] as const) {
        const g = await agent(a, { permissions: ['file:read'] });
        await edit(g.token.id, { Scope: scope });
        await failsClosed(g.plaintext, label);
      }
    });

    it('fails closed on a pat or service row whose Scope says agent', async () => {
      const a = await owner();
      for (const kind of ['pat', 'service']) {
        for (const agentValue of [true, 'true', 1]) {
          const t = await pat(a, { kind, scope: { permissions: ['file:read'] } });
          await edit(t.token.id, { Scope: JSON.stringify({ agent: agentValue, permissions: ['file:read'] }) });
          await failsClosed(t.plaintext, `${kind} with agent ${JSON.stringify(agentValue)}`);
        }
      }
    });

    it('fails closed on an agent row carrying Roles or a Profile', async () => {
      const a = await owner();
      profiles.allowed = ['editor'];

      const withRoles = await agent(a);
      await edit(withRoles.token.id, { Roles: 'admin' });
      await failsClosed(withRoles.plaintext, 'Roles');

      const withProfile = await agent(a);
      await edit(withProfile.token.id, { Profile: 'editor' });
      await failsClosed(withProfile.plaintext, 'Profile');
    });

    it('fails closed on a Scope that is not a well-formed TokenScope, whatever the kind', async () => {
      const a = await owner();
      for (const [label, scope] of [
        ['permissions as a string', { permissions: 'file:read' }],
        ['an empty permission', { permissions: [''] }],
        ['a resource without type', { resources: [{ id: '7' }] }],
        ['resources as an object', { resources: { type: 'file' } }],
        ['a misspelt key', { permission: ['file:read'] }],
        ['a roles key', { roles: ['viewer'] }],
        ['a resource with an extra key', { resources: [{ type: 'file', id: '7', under: 'p1' }] }],
      ] as const) {
        const g = await agent(a, { permissions: ['file:read'] });
        await edit(g.token.id, { Scope: JSON.stringify({ agent: true, ...scope }) });
        await failsClosed(g.plaintext, `agent, ${label}`);

        const t = await pat(a, { scope: { permissions: ['file:read'] } });
        await edit(t.token.id, { Scope: JSON.stringify(scope) });
        await failsClosed(t.plaintext, `pat, ${label}`);
      }
      for (const scope of ['"file:read"', '[]', '7']) {
        const t = await pat(a, { scope: { permissions: ['file:read'] } });
        await edit(t.token.id, { Scope: scope });
        await failsClosed(t.plaintext, `pat, Scope ${scope}`);
      }
    });

    it('still validates pat and service rows with a stored {} or {"agent":false} scope, without a ceiling', async () => {
      const a = await owner();
      for (const kind of ['pat', 'service']) {
        for (const scope of ['{}', '{"agent":false}']) {
          const t = await pat(a, { kind });
          await edit(t.token.id, { Scope: scope });
          const v = await valid(t.plaintext);
          expect(v.ceiling, `${kind} ${scope}`).to.equal(undefined);
          expect((await tokens.list(a)).find((r) => r.id === t.token.id)?.kind).to.equal(kind);
        }
      }
    });
  });

  describe('validation', () => {
    it('copies the stored permissions and resources exactly: [] stays [], absent stays absent', async () => {
      const a = await owner();
      const file = { type: 'file', id: '7' };
      for (const [scope, ceiling] of [
        [{}, { reason: 'out_of_scope' }],
        [{ permissions: [] }, { permissions: [], reason: 'out_of_scope' }],
        [{ resources: [] }, { resources: [], reason: 'out_of_scope' }],
        [
          { permissions: [], resources: [] },
          { permissions: [], resources: [], reason: 'out_of_scope' },
        ],
        [{ permissions: ['file:*', 'project:read'] }, { permissions: ['file:*', 'project:read'], reason: 'out_of_scope' }],
        [{ resources: [file, { type: 'dir' }] }, { resources: [file, { type: 'dir' }], reason: 'out_of_scope' }],
      ] as const) {
        const g = await agent(a, scope);
        expect((await valid(g.plaintext)).ceiling, JSON.stringify(scope)).to.deep.equal(ceiling);
      }
    });

    it('asks the identity store about the owner, never about the agent', async () => {
      const a = await owner();
      const g = await agent(a);
      identities.calls.status.length = 0;
      await valid(g.plaintext);
      expect(identities.calls.status).to.deep.equal([a]);
    });
  });

  describe('lifetime', () => {
    it('never lets an agent token outlive the PAT cap', async () => {
      const a = await owner();
      setToken('maxTtlDays', 1);
      setToken('agentMaxTtlMinutes', 3 * 1440);
      await agent(a, {}, at(DAY));
      expect(await tokens.create(a, agentOptions(at(DAY + 1)), ctx())).to.deep.equal({ ok: false, reason: 'invalid_expiry' });
      expect(await tokens.create(a, agentOptions(at(3 * DAY)), ctx())).to.deep.equal({ ok: false, reason: 'invalid_expiry' });
    });
  });

  describe('TokenStrategy', () => {
    it('keeps an empty permission list in the outcome', async () => {
      const a = await owner();
      const g = await agent(a, { permissions: [] });
      const outcome = await strategy.verify(bearer(g.plaintext), ctx());
      expect(outcome.ok && outcome.ceiling).to.deep.equal({ permissions: [], reason: 'out_of_scope' });
    });
  });
});
