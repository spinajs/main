import { DI } from '@spinajs/di';
import type { Abstract, Constructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Orm, extractDecoratorDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, ModelBase } from '@spinajs/orm';

import { TENANT_MODEL_DECLARED, nameOf } from './tenant-models.js';
import type { TenantModelOptions } from './tenant-models.js';

// The column name is written into generated RLS DDL.
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const optionsKey = (o: TenantModelOptions): string => JSON.stringify([o.isolation ?? null, o.column ?? null, o.rls ?? null]);

// TenantModels indexes the Orm's models once, so a model it lists cannot become a tenant model later.
function listedByOrm(model: object): boolean {
  return (
    DI.get(Orm)?.Models.some((m) => {
      const type = m.type as Abstract<ModelBase>;
      return type === model || (typeof model === 'function' && type.prototype instanceof model);
    }) === true
  );
}

/** Declares a model whose rows belong to one tenant. The model declares the tenant column itself (default `tenant_id`). */
export function Tenant(options: TenantModelOptions = {}): ClassDecorator {
  return extractDecoratorDescriptor((descriptor: IModelDescriptor, target: object) => {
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
    if (listedByOrm(target)) throw new InvalidOperation(`@Tenant(): the Orm has already registered ${nameOf(target)}; declare a tenant model before the application boots`);
    descriptor.Tenant = Object.freeze({ model: target, options: next });
    DI.emit(TENANT_MODEL_DECLARED, target);
  }) as ClassDecorator;
}

/** For models a package does not own. Call it before the application boots, like a decorator. */
export function registerTenantModel(model: Constructor<ModelBase>, options?: TenantModelOptions): void {
  if (listedByOrm(model)) throw new InvalidOperation(`registerTenantModel(): the Orm has already registered ${nameOf(model)}; register a tenant model before the application boots`);
  Tenant(options)(model);
}
