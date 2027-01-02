import { AsyncLocalStorage } from 'node:async_hooks';
import { Autoinject, Container, DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { TenantContext, UNATTENDED, principalKey } from '@spinajs/principal';
import { isPlainObject } from '@spinajs/util';

import { AUDIT_WIDTHS } from './contracts.js';

const TRACE_ID = /^[0-9a-f]{32}$/;

const DECISION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// @spinajs/idempotency's idempotencyKey(): the scoped SHA-256 hex, never the client's own text.
const SCOPED_KEY = /^[0-9a-f]{64}$/;

export abstract class AuditContext {
  abstract actor(): string;
  abstract onBehalfOf(): string | undefined;
  abstract traceId(): string | undefined;
  abstract origin(): string | undefined;
  tenant(): string | undefined {
    return undefined;
  }
  decisionId(): string | undefined {
    return undefined;
  }
  idempotencyKey(): string | undefined {
    return undefined;
  }
}

type Ref = Record<string, unknown> & { readonly type: string; readonly id: string | number };

const isRef = (v: unknown): v is Ref => isPlainObject(v) && typeof v.type === 'string' && (typeof v.id === 'string' || typeof v.id === 'number');
const keyOf = (ref: Ref): string => principalKey({ type: ref.type, id: String(ref.id) }).slice(0, AUDIT_WIDTHS.actor);

// Resolved on every call, never cached: see packages/log/src/context.ts.
const store = (): Record<string, unknown> | undefined => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).getStore();

function effectivePrincipal(): Ref | undefined {
  const s = store();
  const authz: unknown = s?.Principal;
  if (isRef(authz)) return authz;
  const authn: unknown = s?.AuthnPrincipal;
  return isRef(authn) ? authn : undefined;
}

/**
 * The request store http, authn and authz share: authz's `Principal` (runAs included), else authn's `AuthnPrincipal`; http's `traceId`;
 * the client address; authz's `AuthzDecision`; the scoped `IdempotencyKey`. The tenant is that of the registered `TenantContext`.
 */
export class AmbientAuditContext extends AuditContext {
  @Autoinject(Container)
  protected Container: IContainer;

  actor(): string {
    const principal = effectivePrincipal();
    return principal === undefined ? principalKey(UNATTENDED) : keyOf(principal);
  }

  onBehalfOf(): string | undefined {
    const principal = effectivePrincipal();
    const impersonation: unknown = principal?.authn;
    const impersonator: unknown = isPlainObject(impersonation) ? impersonation.impersonator : undefined;
    if (isRef(impersonator)) return keyOf(impersonator);
    const delegator: unknown = principal?.onBehalfOf;
    if (isRef(delegator)) return keyOf(delegator);
    // Under runAs the effective principal is the elevated one; authn's is still the signed-in person.
    const authn: unknown = store()?.AuthnPrincipal;
    return principal !== undefined && isRef(authn) && keyOf(authn) !== keyOf(principal) ? keyOf(authn) : undefined;
  }

  traceId(): string | undefined {
    const id = store()?.traceId;
    return typeof id === 'string' && TRACE_ID.test(id) ? id : undefined;
  }

  origin(): string | undefined {
    const s = store();
    const address = typeof s?.ClientIp === 'string' && s.ClientIp !== '' ? s.ClientIp : s?.realIp;
    return typeof address === 'string' && address !== '' ? address.slice(0, AUDIT_WIDTHS.origin) : undefined;
  }

  /** The tenant id, '*' across all tenants, nothing outside a scope. Asked at each call: tenancy may be loaded later. */
  override tenant(): string | undefined {
    return this.Container.resolveOptional(TenantContext)?.current();
  }

  /** The allowing decision of the entry point's `@Access` (authz-http, http-socket); none under runAs, which drops it. */
  override decisionId(): string | undefined {
    const decision: unknown = store()?.AuthzDecision;
    const id: unknown = isPlainObject(decision) ? decision.id : undefined;
    return typeof id === 'string' && DECISION_ID.test(id) ? id : undefined;
  }

  /** The scoped key an `@Idempotent` route or an idempotent socket command left on the store. */
  override idempotencyKey(): string | undefined {
    const key: unknown = store()?.IdempotencyKey;
    return typeof key === 'string' && SCOPED_KEY.test(key) ? key : undefined;
  }
}

/** The `AuditContext` registered in the lineage of `container`, else the ambient one. */
export function auditContext(container: IContainer = DI.RootContainer): AuditContext {
  return container.resolve(container.hasRegistered(AuditContext) ? AuditContext : AmbientAuditContext);
}
