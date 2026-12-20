import * as chai from 'chai';
import 'mocha';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AuthnEventListener } from '../../src/contracts/audit.js';
import type { AuthnEvent } from '../../src/contracts/audit.js';
import type { IdentityRef } from '../../src/contracts/credentials.js';
import { PROVIDER_TOKEN_EVENT_TYPES, ProviderTokenStore } from '../../src/contracts/provider-token.js';
import type { ProviderTokenRecord, ProviderTokenWrite } from '../../src/contracts/provider-token.js';
import * as contracts from '../../src/contracts/index.js';
import { AuthnAudit } from '../../src/audit/authn-audit.js';
import { removeProviderTokens } from '../../src/provider-tokens/remove.js';
import * as root from '../../src/index.js';

const expect = chai.expect;
const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ALICE: IdentityRef = { type: 'user', id: 'alice' };
const CTX = { now: new Date('2026-12-19T10:00:00Z'), ip: '203.0.113.5', userAgent: 'ua' };

class ListStore extends ProviderTokenStore {
  rows: ProviderTokenRecord[] = [];
  async save(r: ProviderTokenWrite): Promise<ProviderTokenRecord> {
    const row = { ...r, revokedAt: null, revokedReason: null, updatedAt: CTX.now, version: 1 };
    this.rows.push(row);
    return row;
  }
  async saveIf(): Promise<ProviderTokenRecord | null> {
    return null;
  }
  async get(): Promise<ProviderTokenRecord | null> {
    return this.rows[0] ?? null;
  }
  async remove(identity: IdentityRef, provider?: string): Promise<number> {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => r.identity.id !== identity.id || (provider !== undefined && r.provider !== provider));
    return before - this.rows.length;
  }
  async markRevoked(): Promise<boolean> {
    return false;
  }
  async dropAccessToken(): Promise<boolean> {
    return false;
  }
}

class Recorder extends AuthnEventListener {
  readonly events: AuthnEvent[] = [];
  async on(e: AuthnEvent): Promise<void> {
    this.events.push(e);
  }
}

describe('provider token contract', () => {
  it('is exported from the contracts and the package root', () => {
    expect(contracts.ProviderTokenStore).to.eq(ProviderTokenStore);
    expect(root.ProviderTokenStore).to.eq(ProviderTokenStore);
    expect(root.removeProviderTokens).to.eq(removeProviderTokens);
  });

  it('@spinajs/authn/provider-tokens exports removeProviderTokens and registers nothing in DI (built package)', function () {
    this.timeout(30000);
    const body = `
      const { DI } = await import('@spinajs/di');
      const registered = () => [...DI.RootContainer.Registry.snapshotState().registry.keys()];
      const before = registered();
      const sub = await import('@spinajs/authn/provider-tokens');
      console.log(JSON.stringify({ keys: Object.keys(sub), added: registered().filter((k) => !before.includes(k)) }));
    `;
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { cwd: PKG_ROOT, encoding: 'utf8', env });
    expect(r.status, r.stderr).to.eq(0);
    expect(JSON.parse(r.stdout.trim().split(/\r?\n/).pop()!)).to.deep.eq({ keys: ['removeProviderTokens'], added: [] });
  });

  it('lists the seven provider-token event types', () => {
    expect([...PROVIDER_TOKEN_EVENT_TYPES]).to.deep.eq(['provider-token.store', 'provider-token.use', 'provider-token.refresh', 'provider-token.revoke', 'provider-token.remove', 'provider-token.consent', 'provider-token.obo']);
  });

  it('removeProviderTokens removes and audits once, without tokens in the event', async () => {
    const store = new ListStore();
    await store.save({ identity: ALICE, provider: 'corp', subject: 's', accessToken: 'AT-secret', accessTokenExpiresAt: null, refreshToken: 'RT-secret', scopes: ['Files.Read'] });
    const recorder = new Recorder();
    const n = await removeProviderTokens({ store, audit: AuthnAudit.over([recorder]) }, CTX, { identity: ALICE, provider: 'corp', reason: 'users.ban', actor: { type: 'user', id: 'admin' } });
    expect(n).to.eq(1);
    expect(recorder.events).to.have.length(1);
    const e = recorder.events[0];
    expect(e).to.include({ type: 'provider-token.remove', outcome: 'success', reason: 'users.ban' });
    expect(e.identity).to.deep.eq(ALICE);
    expect(e.actor).to.deep.eq({ type: 'user', id: 'admin' });
    expect(e.data).to.deep.eq({ provider: 'corp', removed: 1 });
    expect(JSON.stringify(e)).not.to.match(/AT-secret|RT-secret/);
  });

  it('removeProviderTokens audits nothing when nothing was stored', async () => {
    const recorder = new Recorder();
    expect(await removeProviderTokens({ store: new ListStore(), audit: AuthnAudit.over([recorder]) }, CTX, { identity: ALICE, reason: 'users.delete' })).to.eq(0);
    expect(recorder.events).to.have.length(0);
  });
});
