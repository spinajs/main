import { Injectable, Singleton } from '@spinajs/di';
import type { Constructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { DeclaredModels, MetadataModel, RelationType, extractModelDescriptor, isModelClass } from '@spinajs/orm';
import type { IModelDescriptor, IModelStatic, ModelBase } from '@spinajs/orm';
import { CUSTOM_FIELDS_PROPERTY, DECLARED_CUSTOM_FIELD_MODELS } from './declaration.js';
import type { CustomFieldsDeclaration } from './declaration.js';
import type { CustomFieldDefinition } from './models/CustomFieldDefinition.js';

export type MetadataModelClass = Constructor<MetadataModel<unknown>> & IModelStatic;

/** The type argument of the statics of a `MetadataModelClass`, for rows with `Key`, `Type` and `Value`. */
export type MetadataRows = typeof ModelBase & Constructor<MetadataModel<unknown>>;

/** Where the custom fields of one marked model are kept. */
export interface CustomFieldsSpec {
  readonly model: IModelStatic;
  /** Names the model in the definitions. */
  readonly entity: string;
  /** The property of the metadata relation. */
  readonly relation: string;
  readonly metadata: MetadataModelClass;
  /** Column of the metadata table that holds the owner's key. */
  readonly foreignKey: string;
  /** Column of the owner that `foreignKey` holds. */
  readonly primaryKey: string;
}

/** What the definitions belong to, in the form that an authorization check takes as its resource. */
export interface CustomFieldsScope {
  readonly type: string;
  readonly id: string;
}

interface CustomFieldIndex {
  readonly byModel: ReadonlyMap<object, CustomFieldsSpec>;
  readonly byEntity: ReadonlyMap<string, CustomFieldsSpec>;
}

const isModelStatic = (model: unknown): model is IModelStatic => isModelClass(model);
const isMetadataModel = (model: unknown): model is MetadataModelClass => typeof model === 'function' && model.prototype instanceof MetadataModel;

// Registered, not only a singleton: a query resolves it from its connection's child container.
@Singleton()
@Injectable()
export class CustomFieldModels extends DeclaredModels<CustomFieldsDeclaration, CustomFieldIndex> {
  protected readonly Recorded = DECLARED_CUSTOM_FIELD_MODELS;

  /** The spec of `model` or of its nearest marked ancestor; undefined before the Orm resolved. */
  public of(model: unknown): CustomFieldsSpec | undefined {
    const declared = this.declared(model);
    return declared === undefined ? undefined : this.index()?.byModel.get(declared.model);
  }

  /** The spec of `model`, the model of a query that names `field`. */
  public specFor(model: unknown, field: CustomFieldDefinition): CustomFieldsSpec {
    const spec = this.of(model);
    if (spec?.entity !== field.Entity) {
      const name = isModelStatic(model) ? model.name : 'a query without a model';
      throw new InvalidArgument(`custom field ${field.Key} belongs to ${field.Entity}, not to ${spec?.entity ?? name}`, field.Key);
    }
    return spec;
  }

  public byEntity(entity: string): CustomFieldsSpec | undefined {
    return this.index()?.byEntity.get(entity);
  }

  public all(): readonly CustomFieldsSpec[] {
    return [...(this.index()?.byModel.values() ?? [])];
  }

  /**
   * The scope whose definitions the calling code reads and changes. Undefined when they belong to the whole application,
   * and when the code runs in no scope.
   */
  public definitionsScope(): CustomFieldsScope | undefined {
    return undefined;
  }

  protected declarationOn(descriptor: IModelDescriptor): CustomFieldsDeclaration | undefined {
    return descriptor.CustomFields;
  }

  protected createIndex(models: readonly object[]): CustomFieldIndex {
    const byModel = new Map<object, CustomFieldsSpec>();
    const byEntity = new Map<string, CustomFieldsSpec>();
    for (const model of models) {
      const declared = this.declared(model);
      if (declared?.model !== model || !isModelStatic(model)) continue;
      const spec = this.specOf(model, declared);
      const other = byEntity.get(spec.entity);
      if (other !== undefined) {
        throw new InvalidOperation(`custom fields: ${other.model.name} and ${model.name} both use the entity ${spec.entity}; give one another { entity }`);
      }
      byModel.set(model, spec);
      byEntity.set(spec.entity, spec);
    }
    return { byModel, byEntity };
  }

  protected unlisted(model: object): Error {
    const name = typeof model === 'function' ? model.name : 'the model';
    return new InvalidOperation(`${name} is marked @CustomFields(), but the Orm does not list it; give ${name} its own @Model()`);
  }

  protected specOf(model: IModelStatic, declared: CustomFieldsDeclaration): CustomFieldsSpec {
    const refuse = (reason: string) => new InvalidOperation(`custom fields of ${model.name}: ${reason}`);
    const descriptor = extractModelDescriptor(model);
    const relation = descriptor?.Relations.get(declared.relation);
    const metadata: unknown = relation?.TargetModel;
    if (descriptor === null || relation?.Type !== RelationType.Many || !isMetadataModel(metadata)) {
      throw refuse(`${declared.relation} must be a @HasMany of a MetadataModel`);
    }
    if (descriptor.Columns.some((c) => c.Name === CUSTOM_FIELDS_PROPERTY)) {
      throw refuse(`they are answered under '${CUSTOM_FIELDS_PROPERTY}', and the table has a column of that name`);
    }
    if ([...descriptor.Relations.values()].filter((r) => r.Type === RelationType.Many && r.TargetModel === metadata).length > 1) {
      throw refuse(`two relations lead to ${metadata.name}, so a join cannot tell them apart`);
    }
    const { Columns, TableMissing } = metadata.getModelDescriptor();
    // Undefined: not read yet. The ORM does not read a table that its router keeps off the shared connection.
    const missing = TableMissing === undefined ? [] : ['Key', 'Type', 'Value'].filter((name) => !Columns.some((c) => c.Name === name));
    if (missing.length > 0) {
      throw refuse(`the table of ${metadata.name} lacks the columns ${missing.join(', ')}`);
    }
    return Object.freeze({ model, entity: declared.entity ?? descriptor.TableName, relation: declared.relation, metadata, foreignKey: relation.ForeignKey, primaryKey: relation.PrimaryKey });
  }
}
