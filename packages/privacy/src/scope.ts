import { DI, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import type { ModelBaseClass } from '@spinajs/orm';

import { PrivacyConfigError } from './errors.js';
import type { TenantNotVisited } from './listener.js';

export interface TenantFailure {
  readonly tenant: string;
  readonly error: unknown;
}

export interface TenantVisit {
  readonly failed: readonly TenantFailure[];
  /** Tenants in a state the per-tenant route does not visit (provisioning, deleting). */
  readonly notVisited: readonly TenantNotVisited[];
}

/** Tells privacy which models are tenant models and which tenant scope the caller is in. `@spinajs/privacy/tenancy` registers the real one. */
export abstract class PersonalDataScope {
  public abstract isTenantModel(model: ModelBaseClass): boolean;
  /** undefined outside a tenant scope */
  public abstract currentTenant(): string | undefined;
  /** true under runAcrossTenants / --all-tenants */
  public abstract acrossTenants(): boolean;

  /** Awaited before erase() and export() read the relation graph: a scope whose models' columns are read late reads them here. */
  public ready(): Promise<void> {
    return Promise.resolve();
  }

  /** A tenant model with a table per tenant: its rows are read only inside one tenant. */
  public placed(_model: ModelBaseClass): boolean {
    return false;
  }

  /** Runs `fn` inside every tenant the per-tenant route visits; a rejection becomes a failure, the other tenants still run. */
  public eachTenant(_fn: (tenant: string) => Promise<void>): Promise<TenantVisit> {
    return Promise.reject(new InvalidOperation('privacy: this PersonalDataScope serves no tenants'));
  }

  public inTenant<T>(_tenant: string, _fn: () => Promise<T>): Promise<T> {
    return Promise.reject(new InvalidOperation('privacy: this PersonalDataScope serves no tenants'));
  }
}

/** The scope of an app without tenancy: no tenant models, no tenant scope. */
@Injectable(PersonalDataScope)
export class NoPersonalDataScope extends PersonalDataScope {
  public isTenantModel(): boolean {
    return false;
  }

  public currentTenant(): string | undefined {
    return undefined;
  }

  public acrossTenants(): boolean {
    return false;
  }

  /** Presence only: import() would load tenancy-orm and register its middlewares in an app that never imported it. */
  protected tenancyOrmResolvable(): boolean {
    try {
      import.meta.resolve('@spinajs/tenancy-orm');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * True when tenancy-orm is installed, or loaded with tenant models declared: this scope would then let a global
   * subject be erased inside one tenant only. The second check still holds in a bundle, where the package cannot be
   * resolved from here.
   */
  public tenancyPresent(): boolean {
    return this.tenancyOrmResolvable() || (DI.getRegisteredTypes('__tenant_models__') ?? []).length > 0;
  }
}

/** The scope an erasure ran in; `forgetAudit` replays a report in the same one only. */
export interface ErasureScope {
  readonly tenant?: string;
  readonly acrossTenants: boolean;
}

export function scopeOf(scope: PersonalDataScope): ErasureScope {
  const tenant = scope.currentTenant();
  return { ...(tenant === undefined ? {} : { tenant }), acrossTenants: scope.acrossTenants() };
}

export const describedScope = (scope: ErasureScope): string => (scope.acrossTenants ? 'across tenants' : scope.tenant !== undefined ? `inside tenant ${scope.tenant}` : 'outside any tenant scope');

export interface ScopedModel {
  readonly id: string;
  readonly model: ModelBaseClass;
}

/** Refusal 1f: with tenancy-orm present, the scope port must be the one of `@spinajs/privacy/tenancy`. */
export function assertScopePort(scope: PersonalDataScope): void {
  if (scope instanceof NoPersonalDataScope && scope.tenancyPresent()) {
    throw new PrivacyConfigError('@spinajs/tenancy-orm is installed: import @spinajs/privacy/tenancy so privacy can tell tenant models apart');
  }
}

/**
 * Refusals 1e and 1f: a tenant-model subject only inside its tenant, a global subject with rows in tenant models only
 * across tenants. Under schema isolation `users:42` of two tenants are two people, and a global subject erased inside
 * one tenant keeps its rows in the others.
 *
 * A tenant-model subject is also refused when the call reaches rows of a global model: they are not confined, so a key
 * of the subject's tenant can name another tenant's rows (under schema isolation keys collide), and whether an outward
 * row is shared is read inside the tenant, which hides the other tenants' references.
 */
export function tenantScopeCheck(scope: PersonalDataScope, verb: 'erase' | 'export', subject: string, subjectModel: ScopedModel, written: readonly ScopedModel[], touched: readonly ScopedModel[] = []): void {
  assertScopePort(scope);
  if (scope.isTenantModel(subjectModel.model)) {
    if (scope.currentTenant() === undefined || scope.acrossTenants()) {
      throw new PrivacyConfigError(`${subject} is a row of the tenant model ${subjectModel.id}: ${verb} it inside its tenant, runInTenant(id, ...) or --tenant <id>`);
    }
    const global = [...new Set(touched.filter((m) => !scope.isTenantModel(m.model)).map((m) => m.id))];
    if (global.length > 0) {
      throw new PrivacyConfigError(`${subject} is a row of the tenant model ${subjectModel.id} and would ${verb === 'erase' ? 'write' : 'read'} rows of the global models ${global.join(', ')}, whose keys can name rows of other tenants; make them tenant models`);
    }
    return;
  }
  const tenantModels = [...new Set(written.filter((m) => scope.isTenantModel(m.model)).map((m) => m.id))];
  if (tenantModels.length > 0 && !scope.acrossTenants()) {
    throw new PrivacyConfigError(`${subject} has rows in tenant models (${tenantModels.join(', ')}); ${verb} it across tenants: runAcrossTenants(reason) or --all-tenants <reason>`);
  }
}
