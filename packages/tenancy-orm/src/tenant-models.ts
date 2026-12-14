import { Config } from '@spinajs/configuration';
import { DI, Injectable, Singleton, token } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { MODELS, Orm, extractModelDescriptor } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

import { TENANCY_ORM_DEFAULTS } from './schema.js';

export type TenantIsolation = 'row' | 'schema';

export interface TenantModelOptions {
  isolation?: TenantIsolation;
  column?: string | false;
  rls?: boolean;
}

/** A tenant model with its options laid over `tenancy.orm`. */
export interface TenantModelEntry {
  /** The class that declared the options; for a subclass, its nearest declaring ancestor. */
  readonly model: object;
  /** The table of the class asked about, else of the declaring class; '' for an abstract base. */
  readonly table: string;
  readonly isolation: TenantIsolation;
  /** The tenant column. A schema-mode model has one only when it names it: otherwise ''. */
  readonly column: string;
  readonly rls: boolean;
}

/** What `@Tenant()` and `registerTenantModel()` write on a model descriptor. */
export interface TenantDeclaration {
  /** The class that declared it. The descriptor of a subclass holds a copy of its base's fields, this one too. */
  readonly model: object;
  readonly options: Readonly<TenantModelOptions>;
}

declare module '@spinajs/orm' {
  interface IModelDescriptor {
    Tenant?: TenantDeclaration;
  }
}

/** Emitted on the root container, with the class, when a class is declared a tenant model. */
export const TENANT_MODEL_DECLARED = 'tenancy-orm.tenant-model-declared';

/** Every class `@Tenant()` and `registerTenantModel()` declared, as `@Model()` records models under `MODELS`. */
export const DECLARED_TENANT_MODELS = token<ModelBase>('__tenant_models__');

export const nameOf = (model: unknown): string => (typeof model === 'function' && model.name !== '' ? model.name : '<anonymous class>');

export function tableOf(model: unknown): string | undefined {
  const table = extractModelDescriptor(model)?.TableName;
  return table === undefined || table === '' ? undefined : table;
}

/** A declared class that maps a table but is not listed runs its statements as the listed model it extends, unconfined. */
function refuseUnlisted(listed: readonly unknown[]): void {
  for (const model of DI.getRegisteredTypes<unknown>(DECLARED_TENANT_MODELS.key) ?? []) {
    if (listed.includes(model) || tableOf(model) === undefined) continue;
    let parent: unknown = Object.getPrototypeOf(model);
    while (typeof parent === 'function' && !listed.includes(parent)) parent = Object.getPrototypeOf(parent);
    const name = nameOf(model);
    if (typeof parent !== 'function') throw new InvalidOperation(`${name} is declared a tenant model, but the Orm does not list it; give ${name} its own @Model()`);
    const base = nameOf(parent);
    throw new InvalidOperation(
      `${name} is declared a tenant model, but the Orm does not list it, so its statements run as ${base}, the listed model it extends; give ${name} its own @Model(), or declare ${base} a tenant model before the application boots`,
    );
  }
}

interface ModelIndex {
  readonly orm: Orm;
  readonly byTable: ReadonlyMap<string, object[]>;
  /** The models of the Orm that have a table and are tenant models. */
  readonly tenant: readonly object[];
  readonly any: boolean;
  readonly declaresRls: boolean;
}

// Registered, not only a singleton: a query holds its connection's child container, and a singleton registered
// nowhere is created in whichever container asks for it first.
@Singleton()
@Injectable()
export class TenantModels {
  @Config('tenancy.orm.isolation', { defaultValue: TENANCY_ORM_DEFAULTS.isolation })
  protected Isolation: TenantIsolation;

  @Config('tenancy.orm.column', { defaultValue: TENANCY_ORM_DEFAULTS.column })
  protected Column: string | false;

  @Config('tenancy.orm.rls', { defaultValue: TENANCY_ORM_DEFAULTS.rls })
  protected Rls: boolean;

  // Orm.Models is fixed once the Orm resolved, and @Tenant() / registerTenantModel() refuse every new declaration from then on.
  protected indexed: ModelIndex | undefined;

  /** Whether any model of the Orm is a tenant model. Read for every statement. */
  public get Any(): boolean {
    return this.index()?.any ?? this.classes().some((model) => this.has(model));
  }

  /** Whether `model` or an ancestor is a tenant model; reads no configuration and never throws. */
  public has(model: unknown): boolean {
    return this.declared(model) !== undefined;
  }

  /** The mode of a tenant model without checking its other options: no option of the model makes it throw. */
  public isolationOf(model: unknown): TenantIsolation | undefined {
    const declared = this.declared(model);
    return declared === undefined ? undefined : this.modeOf(declared.options);
  }

  /** Throws when the options cannot be served. */
  public of(model: unknown): TenantModelEntry | undefined {
    const declared = this.declared(model);
    return declared === undefined ? undefined : this.entry(declared, tableOf(model) ?? tableOf(declared.model) ?? '');
  }

  /**
   * The tenant model that maps `table`, in any letter case: sqlite, MSSQL and MySQL on some systems resolve a table
   * name case-insensitively. `model` is the class that maps the table, whose columns describe it.
   */
  public ofTable(table: string): { readonly model: object; readonly entry: TenantModelEntry } | undefined {
    const wanted = table.toLowerCase();
    const index = this.index();
    const candidates = index ? (index.byTable.get(wanted) ?? []) : this.classes().filter((model) => tableOf(model)?.toLowerCase() === wanted);
    for (const model of candidates) {
      const entry = this.of(model);
      if (entry !== undefined) return { model, entry };
    }
    return undefined;
  }

  /** One entry per model that is or descends from a tenant model and has a table. */
  public all(): TenantModelEntry[] {
    return this.tenantClasses().flatMap((model) => this.of(model) ?? []);
  }

  /** The model classes of `all()` whose tables carry row level security. */
  public rlsModels(): object[] {
    const index = this.index();
    // Asked for every statement of a transaction (carriesTenantSettings): nothing to resolve while no model can have rls.
    if (index !== undefined && !index.declaresRls && !this.Rls) return [];
    return this.tenantClasses().filter((model) => this.of(model)?.rls === true);
  }

  /** The declaration of `model` or of its nearest declaring ancestor. */
  protected declared(model: unknown): TenantDeclaration | undefined {
    for (let c: unknown = model; typeof c === 'function' && c !== Function.prototype; c = Object.getPrototypeOf(c)) {
      const declared = extractModelDescriptor(c)?.Tenant;
      // A decorated subclass holds a copy of what its base declared, an old one when the base was declared later.
      if (declared?.model === c) return declared;
    }
    return undefined;
  }

  /** The Orm's models; before the Orm resolved, every class `@Model()` registered. */
  protected classes(): object[] {
    const orm = DI.get(Orm);
    const types: unknown[] = orm ? orm.Models.map((m): unknown => m.type) : (DI.getRegisteredTypes<unknown>(MODELS.key) ?? []);
    return types.filter((type): type is object => typeof type === 'function');
  }

  protected tenantClasses(): readonly object[] {
    return this.index()?.tenant ?? this.classes().filter((model) => tableOf(model) !== undefined && this.has(model));
  }

  protected index(): ModelIndex | undefined {
    const orm = DI.get(Orm);
    if (!orm) return undefined;
    if (this.indexed?.orm !== orm) {
      const classes = this.classes();
      refuseUnlisted(classes);
      const byTable = new Map<string, object[]>();
      for (const model of classes) {
        const table = tableOf(model)?.toLowerCase();
        if (table !== undefined) byTable.set(table, [...(byTable.get(table) ?? []), model]);
      }
      const tenant = classes.filter((model) => tableOf(model) !== undefined && this.has(model));
      this.indexed = {
        orm,
        byTable,
        tenant,
        any: classes.some((model) => this.has(model)),
        declaresRls: tenant.some((model) => this.declared(model)?.options.rls === true),
      };
    }
    return this.indexed;
  }

  // An unknown isolation from an untyped caller is row mode, as the middlewares read it.
  protected modeOf(options: Readonly<TenantModelOptions>): TenantIsolation {
    return (options.isolation ?? this.Isolation) === 'schema' ? 'schema' : 'row';
  }

  protected entry({ model, options }: TenantDeclaration, table: string): TenantModelEntry {
    const isolation = this.modeOf(options);
    if (isolation === 'schema') {
      if (options.rls === true) throw new InvalidArgument(`${nameOf(model)}: rls is for isolation 'row'; a schema-mode table holds the rows of one tenant`);
      return { model, table, isolation, column: typeof options.column === 'string' ? options.column : '', rls: false };
    }
    const column = options.column ?? this.Column;
    if (column === false) throw new InvalidArgument(`${nameOf(model)}: row isolation needs a tenant column; column: false is for isolation 'schema'`);
    return { model, table, isolation, column, rls: options.rls ?? this.Rls };
  }
}
