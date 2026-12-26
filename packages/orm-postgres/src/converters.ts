import { IColumnDescriptor, IDateTimeConverterOptions, IDehydrateOptions, JsonValueConverter, ModelBase } from '@spinajs/orm';
import { IsoDatetimeValueConverter } from '@spinajs/orm-sql';

const PG_NUMERIC_TYPES = ['int2', 'int4', 'int8', 'numeric', 'float4', 'float8'];

/**
 * {@link IsoDatetimeValueConverter} that leaves an unset value unset.
 */
export class PostgresDatetimeValueConverter extends IsoDatetimeValueConverter {
  public toDB(value: unknown, model?: ModelBase<unknown>, column?: IColumnDescriptor, options?: IDateTimeConverterOptions | null, ...dehydrating: [IDehydrateOptions?]): any {
    // undefined stays undefined: the insert then writes DEFAULT (e.g. CURRENT_TIMESTAMP) instead of NULL
    if (value === undefined) {
      return undefined;
    }

    return super.toDB(value, model, column, options, ...dehydrating);
  }

  // tableInfo() reports udt names ( int8, float8 ), which the shared numeric-type list does not know
  protected isNumericColumn(column: IColumnDescriptor): boolean {
    return PG_NUMERIC_TYPES.includes(column.Type) || super.isNumericColumn(column);
  }
}

/** {@link JsonValueConverter} already reads what node-postgres parsed from json / jsonb; kept as the driver's registered name. */
export class PostgresJsonValueConverter extends JsonValueConverter {}
