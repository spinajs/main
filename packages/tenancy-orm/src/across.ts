import { Injectable } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { DeleteQueryExtension, SelectQueryExtension, UpdateQueryExtension } from '@spinajs/orm';
import type { QueryBuilder, QueryExtension } from '@spinajs/orm';

import { TenantModels, nameOf } from './tenant-models.js';

/** What this package adds to select, update and delete builders. */
export interface TenantQueryMethods {
  /** Runs this one statement over the rows of every tenant. `reason` says why; the manifest lists it. */
  acrossTenants(reason: string): this;
}

/** `B` itself. `_Row` is the row type a merged builder declaration has to repeat. */
export type SameQuery<B, _Row> = B;

/** What tenancy-orm keeps on a builder: `query.Context.tenancy`. */
export interface TenantQueryContext {
  /** The reason of `.acrossTenants(reason)`. */
  readonly across?: string;
  /** The builder was made before the columns of its schema-mode model were read from a tenant schema. */
  readonly columnsPending?: true;
}

declare module '@spinajs/orm' {
  interface ISelectQueryBuilder<T> {
    /**
     * Runs this one statement over the rows of every tenant. `reason` says why; the manifest lists it.
     * @spinajs tenant-scope all
     */
    acrossTenants(reason: string): SameQuery<this, T>;
  }
  interface SelectQueryBuilder<T> {
    /** @spinajs tenant-scope all */
    acrossTenants(reason: string): SameQuery<this, T>;
  }
  interface IUpdateQueryBuilder<T> {
    /** @spinajs tenant-scope all */
    acrossTenants(reason: string): SameQuery<this, T>;
  }
  interface UpdateQueryBuilder<T> {
    /** @spinajs tenant-scope all */
    acrossTenants(reason: string): SameQuery<this, T>;
  }
  interface IDeleteQueryBuilder<T> {
    /** @spinajs tenant-scope all */
    acrossTenants(reason: string): SameQuery<this, T>;
  }
  interface DeleteQueryBuilder<T> {
    /** @spinajs tenant-scope all */
    acrossTenants(reason: string): SameQuery<this, T>;
  }
  interface IRelationSyncStatement {
    /**
     * Runs this one statement over the rows of every tenant. `reason` says why; the manifest lists it.
     * @spinajs tenant-scope all
     */
    acrossTenants(reason: string): this;
  }
  interface BuilderContext {
    /** Set by `.acrossTenants(reason)`. */
    tenancy?: TenantQueryContext;
  }
}

/** A merged builder is never sent, so a reason on it would never be read. */
function refuseMerged(query: QueryBuilder): void {
  const { execution } = query.state();
  if (execution.kind !== 'merged') return;
  const where = execution.into === 'join' ? 'a join callback' : `the populate callback of ${execution.relation.Name}`;
  throw new InvalidOperation(`.acrossTenants() in ${where}: that query is part of another statement and never runs on its own; call .acrossTenants() on the query that runs`);
}

function acrossTenants(this: QueryBuilder, reason: string): QueryBuilder {
  if (typeof reason !== 'string' || reason.trim() === '') throw new InvalidArgument('.acrossTenants() needs a reason');
  const models = this.Container.resolve(TenantModels);
  if (models.of(this.Model) === undefined) {
    throw new InvalidOperation(`.acrossTenants(): the query is not on a @Tenant model (${this.Model === undefined ? 'no model' : nameOf(this.Model)})`);
  }
  if (models.isolationOf(this.Model) === 'schema') {
    throw new InvalidOperation(`.acrossTenants(): ${nameOf(this.Model)} is in schema mode, with a table per tenant; visit every tenant with forEachTenant()`);
  }
  refuseMerged(this);
  this.Context.tenancy = { ...this.Context.tenancy, across: reason };
  return this;
}

// One methods object for the three builders; the extension bases are per builder.
const tenantMethods: QueryExtension['methods'] = { acrossTenants };

/** `.acrossTenants()` on select builders; the reason follows a clone. */
@Injectable(SelectQueryExtension)
export class TenantSelectExtension extends SelectQueryExtension {
  public readonly name = 'tenancy-orm';
  public readonly methods = tenantMethods;

  // .acrossTenants() refuses a merged builder; this catches a reason that reached one past the method.
  public onMerge(source: QueryBuilder): void {
    if (source.Context.tenancy?.across !== undefined) throw new InvalidOperation('tenancy-orm: an .acrossTenants() reason on a query that is merged into another statement would be dropped');
  }
}

/** `.acrossTenants()` on update builders. */
@Injectable(UpdateQueryExtension)
export class TenantUpdateExtension extends UpdateQueryExtension {
  public readonly name = 'tenancy-orm';
  public readonly methods = tenantMethods;
}

/** `.acrossTenants()` on delete builders. */
@Injectable(DeleteQueryExtension)
export class TenantDeleteExtension extends DeleteQueryExtension {
  public readonly name = 'tenancy-orm';
  public readonly methods = tenantMethods;
}
