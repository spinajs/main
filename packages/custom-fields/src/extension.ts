import { Autoinject, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { SelectQueryBuilder, SelectQueryExtension, SortOrder } from '@spinajs/orm';
import type { QueryBuilder, QueryExtension } from '@spinajs/orm';
import { CustomFieldModels } from './custom-field-models.js';
import { CustomFieldDefinitions } from './definitions.js';
import type { CustomFieldDefinition } from './models/CustomFieldDefinition.js';
import { sortByStoredValue } from './query.js';
import type { CustomFieldOperator } from './types.js';

/** `B` itself. `_Row` is the row type a merged builder declaration has to repeat. */
type SameQuery<B, _Row> = B;

declare module '@spinajs/orm' {
  interface ISelectQueryBuilder<T> {
    /**
     * Keeps the rows whose stored value of `field` matches. `value` has the form a client sends, or is a Luxon DateTime;
     * `between`, `in` and their like take a list.
     */
    whereCustomField(field: CustomFieldDefinition, operator: CustomFieldOperator, value?: unknown): SameQuery<this, T>;
    /** Sorts by the stored value of a sortable field. A row without a value sorts as NULL. */
    orderByCustomField(field: CustomFieldDefinition, order?: SortOrder): SameQuery<this, T>;
  }
  interface SelectQueryBuilder<T> {
    whereCustomField(field: CustomFieldDefinition, operator: CustomFieldOperator, value?: unknown): SameQuery<this, T>;
    orderByCustomField(field: CustomFieldDefinition, order?: SortOrder): SameQuery<this, T>;
  }
}

function selectOf(builder: QueryBuilder, method: string): SelectQueryBuilder {
  if (!(builder instanceof SelectQueryBuilder)) throw new InvalidOperation(`${method}() extends a select; ${builder.constructor.name} is not one`);
  return builder;
}

/** `whereCustomField()` and `orderByCustomField()` on select builders, installed when the Orm resolves. */
@Injectable(SelectQueryExtension)
export class CustomFieldQueryExtension extends SelectQueryExtension {
  public readonly name = 'custom-fields';

  @Autoinject(CustomFieldDefinitions)
  protected Definitions: CustomFieldDefinitions;

  @Autoinject(CustomFieldModels)
  protected Models: CustomFieldModels;

  public get methods(): QueryExtension['methods'] {
    const { Definitions, Models } = this;
    return {
      whereCustomField(this: QueryBuilder, field: CustomFieldDefinition, operator: CustomFieldOperator, value?: unknown) {
        return selectOf(this, 'whereCustomField').where(Definitions.condition(field, operator, value));
      },

      orderByCustomField(this: QueryBuilder, field: CustomFieldDefinition, order: SortOrder = SortOrder.ASC) {
        const query = selectOf(this, 'orderByCustomField');
        const { model, execution } = query.state();
        if (execution.kind === 'merged') {
          throw new InvalidOperation('orderByCustomField() cannot run inside a populate() or join callback: that query is merged into its parent, its LEFT JOIN too');
        }
        sortByStoredValue(query, Models.specFor(model, field), field, order);
        return query;
      },
    };
  }
}
