import { DI, getTypeName } from '@spinajs/di';
import type { Class, Constructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Orm, extractDecoratorDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, ModelBase } from '@spinajs/orm';

import { DECLARED_TENANT_MODELS, TENANT_MODEL_DECLARED, nameOf, tableOf } from './tenant-models.js';
import type { TenantModelOptions } from './tenant-models.js';

// The column name is written into generated RLS DDL.
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const optionsKey = (o: TenantModelOptions): string => JSON.stringify([o.isolation ?? null, o.column ?? null, o.rls ?? null]);

/**
 * The record keeps the first class of a name, so a second class of that name on another table would escape the check
 * of TenantModels against the Orm's models. With `@Tenant()` below `@Model()` the class's own table is not set yet:
 * without an inherited table it is not compared here (the ORM compares it with a same-named model when `@Model()`
 * runs), with one it is compared by the inherited table.
 */
function refuseSameNamedDeclaration(target: Class<ModelBase>): void {
  const table = tableOf(target);
  if (table === undefined) return;
  const name = getTypeName(target);
  const other = (DI.getRegisteredTypes<unknown>(DECLARED_TENANT_MODELS.key) ?? []).find((c) => c !== target && typeof c === 'function' && getTypeName(c) === name);
  if (other === undefined) return;
  const otherTable = tableOf(other);
  if (otherTable === table) return;
  throw new InvalidOperation(
    `${nameOf(target)} cannot become a tenant model on table ${table}: another tenant model named ${nameOf(other)} is declared ${otherTable === undefined ? 'without a table' : `on table ${otherTable}`}, and two tenant models of one name cannot be told apart; rename one of them. If ${nameOf(target)} has its own @Model(), put @Tenant() above it, so that table is the one compared`,
  );
}

function declareTenantModel(entryPoint: '@Tenant()' | 'registerTenantModel()', options: TenantModelOptions): ClassDecorator {
  return extractDecoratorDescriptor((descriptor: IModelDescriptor, target: Class<ModelBase>) => {
    if (typeof options.column === 'string' && !IDENTIFIER.test(options.column)) {
      throw new InvalidArgument(`${nameOf(target)}: column must be a column name, got ${JSON.stringify(options.column)}`);
    }
    const next = Object.freeze({ isolation: options.isolation, column: options.column, rls: options.rls });
    // Until the class declares its own, its descriptor holds the declaration of a base class.
    const own = descriptor.Tenant?.model === target ? descriptor.Tenant.options : undefined;
    if (own !== undefined) {
      if (optionsKey(own) !== optionsKey(next)) throw new InvalidArgument(`${nameOf(target)} is already registered as a tenant model with other options`);
      // A disposed test application drops the record but not the declaration on the descriptor.
      if (DI.get(Orm) === undefined) {
        refuseSameNamedDeclaration(target);
        DI.register(target).asToken(DECLARED_TENANT_MODELS);
      }
      return;
    }
    // TenantModels indexes the Orm's models, and checks the declared classes, once per Orm.
    if (DI.get(Orm) !== undefined) {
      throw new InvalidOperation(`${entryPoint}: ${nameOf(target)} cannot become a tenant model after the application booted; tenant models are declared before the application boots`);
    }
    refuseSameNamedDeclaration(target);
    descriptor.Tenant = Object.freeze({ model: target, options: next });
    DI.register(target).asToken(DECLARED_TENANT_MODELS);
    DI.emit(TENANT_MODEL_DECLARED, target);
  }) as ClassDecorator;
}

/** Declares a model whose rows belong to one tenant. The model declares the tenant column itself (default `tenant_id`). */
export function Tenant(options: TenantModelOptions = {}): ClassDecorator {
  return declareTenantModel('@Tenant()', options);
}

/** For models a package does not own. Call it before the application boots, like a decorator. */
export function registerTenantModel(model: Constructor<ModelBase>, options: TenantModelOptions = {}): void {
  declareTenantModel('registerTenantModel()', options)(model);
}
