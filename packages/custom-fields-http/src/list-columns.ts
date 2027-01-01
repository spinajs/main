import { CUSTOM_FIELDS_PROPERTY, CustomFieldDefinitions, CustomFieldModels, FIELD_TYPES, STORAGE_PREFIX, fieldValue, storageKey } from '@spinajs/custom-fields';
import type { CustomFieldDefinition, CustomFieldDefinitionSet, CustomFieldsSpec, MetadataRows } from '@spinajs/custom-fields';
import { Autoinject, Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { LikeLiteral, Wrapper } from '@spinajs/orm';
import type { ModelBase, WhereFunction } from '@spinajs/orm';
import { ListColumnSource } from '@spinajs/orm-http';
import type { FilterableOperators, IColumnFilter, IListColumns, IListSortColumn } from '@spinajs/orm-http';

const columnOf = (field: CustomFieldDefinition): string => `${CUSTOM_FIELDS_PROPERTY}.${field.Key}`;

/** The custom fields of a marked model as list columns `meta.<key>`, and `meta` in the rows of the list. */
@Injectable(ListColumnSource)
export class CustomFieldListColumns extends ListColumnSource {
  @Autoinject(CustomFieldModels)
  protected Models: CustomFieldModels;

  @Autoinject(CustomFieldDefinitions)
  protected Definitions: CustomFieldDefinitions;

  public async columns(model: typeof ModelBase): Promise<IListColumns | undefined> {
    const spec = this.Models.of(model);
    if (spec === undefined) return undefined;
    const definitions = await this.Definitions.of(spec.entity);
    const searchable = definitions.fields.filter((f) => f.Searchable).map((f) => storageKey(f.Key));
    return {
      filters: definitions.fields.filter((f) => f.Filterable).map((f) => this.filterOf(f)),
      sorts: definitions.fields.filter((f) => f.Sortable).map((f) => this.sortOf(f)),
      // Left out when it can match nothing, so a list without any searchable column still refuses a search.
      search: searchable.length > 0 ? (text) => this.searchOf(spec, searchable, text) : undefined,
      expandRows: (rows) => this.expand(spec, definitions, rows),
    };
  }

  protected filterOf(field: CustomFieldDefinition): IColumnFilter<unknown> {
    const { operators } = FIELD_TYPES[field.Type];
    return {
      column: columnOf(field),
      operators: [...operators],
      query: (operator: FilterableOperators, value: unknown) => {
        const known = operators.find((o) => o === operator);
        if (known === undefined) throw new InvalidArgument(`${columnOf(field)} does not take the operator ${operator}`, columnOf(field));
        return this.Definitions.condition(field, known, value);
      },
    };
  }

  protected sortOf(field: CustomFieldDefinition): IListSortColumn {
    return {
      column: columnOf(field),
      // A block: a returned builder is a promise-like value that nobody awaits.
      apply: (query, order) => {
        query.orderByCustomField(field, order);
      },
    };
  }

  protected searchOf(spec: CustomFieldsSpec, keys: string[], text: string): WhereFunction<unknown> {
    return function () {
      this.whereExist(spec.relation, function () {
        this.whereIn('Key', keys).where(Wrapper.Lower('Value'), 'like', LikeLiteral.contains(text.toLowerCase()));
      });
    };
  }

  /** Reads the values of all rows with one query and answers them as `toObject()` of a loaded row does. */
  protected async expand(spec: CustomFieldsSpec, definitions: CustomFieldDefinitionSet, rows: Record<string, unknown>[]): Promise<void> {
    // A hidden key is not in the row, so its values cannot be found.
    const keyed = rows.filter((row) => row[spec.primaryKey] !== undefined);
    const owners = keyed.map((row) => row[spec.primaryKey]);
    const metadata = await spec.metadata.query<MetadataRows>().whereIn(spec.foreignKey, owners).whereStartsWith('Key', STORAGE_PREFIX);
    // Text, because a key can be read as 1 in one table and as '1' in the other.
    const byOwner = Map.groupBy(metadata, (meta) => String(Reflect.get(meta, spec.foreignKey)));
    for (const row of keyed) {
      const own = byOwner.get(String(row[spec.primaryKey])) ?? [];
      const stored = new Map(own.map((meta) => [meta.Key.slice(STORAGE_PREFIX.length), meta.Value]));
      row[CUSTOM_FIELDS_PROPERTY] = definitions.clientValues((f) => fieldValue(f, stored));
    }
  }
}
