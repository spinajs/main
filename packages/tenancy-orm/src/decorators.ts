import { DI } from '@spinajs/di';
import type { Class, Constructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Orm, extractDecoratorDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, ModelBase } from '@spinajs/orm';

import { DECLARED_TENANT_MODELS, TENANT_MODEL_DECLARED, nameOf } from './tenant-models.js';
import type { TenantModelOptions } from './tenant-models.js';

// The column name is written into generated RLS DDL.
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const optionsKey = (o: TenantModelOptions): string => JSON.stringify([o.isolation ?? null, o.column ?? null, o.rls ?? null]);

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
      return;
    }
    // TenantModels indexes the declared classes once per Orm.
    if (DI.get(Orm) !== undefined) {
      throw new InvalidOperation(`${entryPoint}: ${nameOf(target)} cannot become a tenant model after the application booted; tenant models are declared before the application boots`);
    }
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
