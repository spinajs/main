import 'mocha';
import { expect } from 'chai';
import { TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, PrincipalRef, TokenCreateResult, TokenRecord, TokenRotateResult, TokenUpdateResult, TokenValidation } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';

import { TenantDataPart, runInTenant, sweepTenantPart } from '../src/index.js';
import { TenantTokensPart } from '../src/tokens.js';

const context = (id: string, state: 'active' | 'deleting') => ({ tenant: { id, slug: `${id}-co`, name: id, state, domains: [], settings: {} }, keep: [] });
const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (err: unknown) => err,
  );

interface Issued {
  readonly tenant?: string;
  revoked: boolean;
}

const issued = new Map<string, Issued>();
const revokeCalls: { tenant: string; ctx: AuthnContext; actor?: PrincipalRef }[] = [];
const issue = (id: string, tenant?: string) => issued.set(id, { ...(tenant !== undefined ? { tenant } : {}), revoked: false });
const live = (id: string) => issued.get(id)?.revoked === false;

/** DbTokenService's revokeTenant over the in-memory tokens above. */
class TenantTokens extends TokenService {
  public create(): Promise<TokenCreateResult> {
    return Promise.reject(new NotSupported('not used'));
  }

  public list(): Promise<readonly TokenRecord[]> {
    return Promise.reject(new NotSupported('not used'));
  }

  public revoke(): Promise<boolean> {
    return Promise.reject(new NotSupported('not used'));
  }

  public rotate(): Promise<TokenRotateResult> {
    return Promise.reject(new NotSupported('not used'));
  }

  public update(): Promise<TokenUpdateResult> {
    return Promise.reject(new NotSupported('not used'));
  }

  public revokeAllFor(): Promise<number> {
    return Promise.reject(new NotSupported('not used'));
  }

  public revokeByPlaintext(): Promise<boolean> {
    return Promise.reject(new NotSupported('not used'));
  }

  public validate(): Promise<TokenValidation> {
    return Promise.reject(new NotSupported('not used'));
  }

  public touch(): Promise<boolean> {
    return Promise.reject(new NotSupported('not used'));
  }

  public revokeById(): Promise<boolean> {
    return Promise.reject(new NotSupported('not used'));
  }

  public deleteExpired(): Promise<number> {
    return Promise.reject(new NotSupported('not used'));
  }

  public revokeTenant(tenant: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<number> {
    revokeCalls.push({ tenant, ctx, ...(opts?.actor ? { actor: opts.actor } : {}) });
    let count = 0;
    for (const token of issued.values()) {
      if (!token.revoked && token.tenant === tenant) {
        token.revoked = true;
        count++;
      }
    }
    return Promise.resolve(count);
  }
}

/** A token service that binds no token to a tenant. */
class UnboundTokens extends TenantTokens {
  public override revokeTenant(): Promise<number> {
    return Promise.reject(new NotSupported('no tenants here'));
  }
}

function useTokens(service: typeof TenantTokens): void {
  DI.unregister(TokenService);
  DI.uncache(TokenService);
  DI.register(service).as(TokenService);
}

describe('the tokens part of a deletion', () => {
  beforeEach(() => {
    issued.clear();
    revokeCalls.length = 0;
    useTokens(TenantTokens);
  });

  after(() => {
    DI.unregister(TokenService);
    DI.uncache(TokenService);
  });

  it('registers on import, right after the sessions part, and names its import', async () => {
    const parts: unknown = await DI.resolve(Array.ofType(TenantDataPart));
    const part = Array.isArray(parts) ? parts.find((p: unknown) => p instanceof TenantTokensPart) : undefined;
    expect(part).to.include({ name: 'tokens', order: 15, module: '@spinajs/tenancy/tokens' });
    expect(Object.prototype.hasOwnProperty.call(TenantTokensPart.prototype, 'sweep')).to.eq(true);
  });

  it("revokes the deleted tenant's tokens, and no token of another tenant, of none or across all", async () => {
    issue('acme-1', 'acme');
    issue('acme-2', 'acme');
    issue('globex', 'globex');
    issue('unbound');
    issue('across', '*');

    const before = Date.now();
    await runInTenant('acme', () => new TenantTokensPart().purge(context('acme', 'deleting')));
    const after = Date.now();

    expect(['acme-1', 'acme-2'].filter(live)).to.deep.equal([]);
    expect(['globex', 'unbound', 'across'].filter(live)).to.deep.equal(['globex', 'unbound', 'across']);
    expect(revokeCalls).to.have.length(1);
    expect(revokeCalls[0]).to.deep.include({ tenant: 'acme', actor: { type: 'system', id: 'tenancy' } });
    expect(revokeCalls[0].ctx).to.include({ purpose: 'request' });
    expect(revokeCalls[0].ctx.now.getTime()).to.be.within(before, after);
  });

  it('the final pass revokes a token issued after the part ran, and then finds none', async () => {
    const part = new TenantTokensPart();
    const deleting = context('acme', 'deleting');
    await runInTenant('acme', () => part.purge(deleting));
    // a token created by a request admitted before the suspension
    issue('late', 'acme');
    expect(await runInTenant('acme', () => part.sweep(deleting))).to.eq(1);
    expect(live('late')).to.eq(false);
    issue('later', 'acme');
    expect(await runInTenant('acme', () => sweepTenantPart(part, deleting))).to.eq(0);
    expect(live('later')).to.eq(false);
  });

  it('refuses a tenant that is not deleting, or another scope', async () => {
    issue('acme-1', 'acme');
    for (const [scope, ctx] of [
      ['acme', context('acme', 'active')],
      ['globex', context('acme', 'deleting')],
    ] as const) {
      const refused = await failureOf(runInTenant(scope, () => new TenantTokensPart().purge(ctx)));
      expect(refused).to.be.instanceOf(InvalidOperation);
    }
    expect(live('acme-1')).to.eq(true);
    expect(revokeCalls).to.have.length(0);
  });

  it('stops the deletion at this part when the token service cannot revoke the tokens of a tenant', async () => {
    useTokens(UnboundTokens);
    const deleting = context('acme', 'deleting');
    const refused = await failureOf(runInTenant('acme', () => new TenantTokensPart().purge(deleting)));
    expect(refused).to.be.instanceOf(NotSupported);
    expect(await failureOf(runInTenant('acme', () => sweepTenantPart(new TenantTokensPart(), deleting)))).to.be.instanceOf(NotSupported);
  });
});
