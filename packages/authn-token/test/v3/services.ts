import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { IdentityStatusCheck } from '@spinajs/authn';
import { AuthnAudit } from '@spinajs/authn/audit';
import type { AuthnAuditor } from '@spinajs/authn/audit';
import { IdentityStore, TokenService } from '@spinajs/authn/contracts';
import { Hooks } from '@spinajs/hooks';
import { CacheService } from '@spinajs/cache';
import { MessageBus } from '@spinajs/message-bus';
import { TenantContext } from '@spinajs/principal';
import { kitHooks } from '@spinajs/authn-testing';

import { DbTokenService, TokenLimits, TokenOwnerResolver, TokenProfilePolicy, TokenValidator, UsersTableTokenOwnerResolver } from '../../src/service/index.js';
import { TokenStrategy } from '../../src/strategy/TokenStrategy.js';

const tenants = new AsyncLocalStorage<string>();

class TestTenantContext extends TenantContext {
  public current(): string | undefined {
    return tenants.getStore();
  }
}

/** Runs `fn` in the scope of a tenant, '*' across all of them, for a service of {@link tokenServiceOver}. */
export const inTenant = <T>(id: string, fn: () => Promise<T>): Promise<T> => tenants.run(id, fn);

export interface TokenServiceDoubles<T extends DbTokenService> {
  readonly identities: IdentityStore;
  /** Otherwise the registered TokenOwnerResolver. */
  readonly owners?: TokenOwnerResolver;
  /** Otherwise the registered TokenProfilePolicy. */
  readonly profiles?: TokenProfilePolicy;
  /** Otherwise an AuthnAudit over the registered listeners. */
  readonly auditor?: AuthnAuditor;
  /** Otherwise the registered MessageBus. */
  readonly bus?: MessageBus;
  /** Otherwise a runner without hooks. */
  readonly hooks?: Hooks;
  readonly type?: Class<T>;
}

/** Built by DI in a fresh child container, so the injected services are these doubles. */
export async function tokenServiceOver<T extends DbTokenService = DbTokenService>(doubles: TokenServiceDoubles<T>): Promise<T> {
  const { identities, owners, profiles, auditor, bus } = doubles;
  const type = doubles.type ?? (DbTokenService as unknown as Class<T>);
  const child = DI.child();
  child.register(() => identities).as(IdentityStore);
  child.register(TestTenantContext).as(TenantContext);
  if (owners) {
    child.register(() => owners).as(TokenOwnerResolver);
  }
  if (profiles) {
    child.register(() => profiles).as(TokenProfilePolicy);
  }
  if (auditor) {
    child.register(() => auditor).as(AuthnAudit);
  }
  if (bus) {
    child.register(() => bus).as(MessageBus);
  }
  child.register(CacheService).as(CacheService);
  const hooks = doubles.hooks ?? (await kitHooks([]));
  child.register(() => hooks).as(Hooks);
  child.register(type).as(type);
  return (await child.resolve(type)) as T;
}

/** Drops what the root container built for a TokenService, with the identity store it was built over. */
export function uncacheTokenServices(): void {
  const types: Class<unknown>[] = [CacheService, IdentityStore, IdentityStatusCheck, TokenService, DbTokenService, TokenLimits, TokenValidator, TokenOwnerResolver, UsersTableTokenOwnerResolver, TokenProfilePolicy];
  for (const type of types) {
    DI.uncache(type);
  }
}

/** A TokenStrategy built with `new` over this TokenService; its `resolve()` is left to the caller. */
export function tokenStrategyOver<T extends TokenStrategy = TokenStrategy>(tokens: TokenService, type: new () => T = TokenStrategy as unknown as new () => T): T {
  const strategy = new type();
  (strategy as unknown as { Tokens: TokenService }).Tokens = tokens;
  return strategy;
}
