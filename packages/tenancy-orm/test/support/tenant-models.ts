import { DI, Singleton } from '@spinajs/di';
import { extractModelDescriptor } from '@spinajs/orm';

import { TenantModels } from '../../src/index.js';
import type { TenantDeclaration, TenantModelOptions } from '../../src/index.js';

/**
 * Declarations of one test application: over the decorators, or hiding them. An override on a class also covers its subclasses that declare nothing of their own.
 * Kept identical to packages/tenancy-orm-pglite/test/support/tenant-models.ts, apart from the import specifier.
 */
@Singleton()
export class TestTenantModels extends TenantModels {
  protected hidden = false;

  protected readonly overrides = new Map<object, TenantDeclaration | false>();

  /** `false` makes `model` no tenant model. */
  public declare(model: object, options: TenantModelOptions | false): void {
    this.overrides.set(model, options === false ? false : { model, options: { ...options } });
    this.indexed = undefined;
  }

  /** Back to what the decorators of `model` say. */
  public forget(model: object): void {
    this.overrides.delete(model);
    this.indexed = undefined;
  }

  public hideAll(hidden: boolean): void {
    this.hidden = hidden;
    this.indexed = undefined;
  }

  protected override declared(model: unknown): TenantDeclaration | undefined {
    if (this.hidden) return undefined;
    for (let c: unknown = model; typeof c === 'function' && c !== Function.prototype; c = Object.getPrototypeOf(c)) {
      const override = this.overrides.get(c);
      if (override === false) return undefined;
      if (override !== undefined) return override;
      // As in production, the nearest declaring class wins, also over an override further up the chain.
      if (extractModelDescriptor(c)?.Tenant?.model === c) return super.declared(c);
    }
    return undefined;
  }
}

DI.register(TestTenantModels).as(TenantModels);
