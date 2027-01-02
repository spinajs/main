import { Bool, Connection, CreatedAt, Json, Model, ModelBase, Primary, UpdatedAt, Version } from '@spinajs/orm';
import { DateTime } from 'luxon';
import type { CustomFieldType, ICustomFieldOptions } from '../types.js';

/** One custom field of one model, as an administrator defined it. */
@Connection('default')
@Model('custom_field_definitions')
export class CustomFieldDefinition extends ModelBase<CustomFieldDefinition> {
  @Primary()
  public Id: number;

  /** Names the model the field belongs to, by default its table name. */
  public Entity: string;

  public Key: string;

  public Type: CustomFieldType;

  /** Language code to text. */
  @Json()
  public Labels: Record<string, string>;

  @Json()
  public Options: ICustomFieldOptions | null;

  @Bool()
  public Required: boolean;

  /** A value in the input form of the type, for example an ISO date string for a date. */
  @Json()
  public Default: unknown;

  @Bool()
  public Filterable: boolean;

  @Bool()
  public Sortable: boolean;

  /** A list's `search` text matches the value, as it does for a `@Searchable()` column. */
  @Bool()
  public Searchable: boolean;

  public Position: number;

  /** Refuses a write of a definition that another caller changed since it was read. */
  @Version()
  public Revision: number;

  @CreatedAt()
  public CreatedAt: DateTime;

  /** Empty until the first change. */
  @UpdatedAt()
  public UpdatedAt: DateTime;
}
