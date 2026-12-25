import { NewInstance } from '@spinajs/di';
import { RawQuery } from '@spinajs/orm';
import { SqlDefaultValueBuilder } from '@spinajs/orm-sql';
import { SQLITE_NOW_SQL } from './clock.js';

@NewInstance()
export class SqlLiteDefaultValueBuilder<T> extends SqlDefaultValueBuilder<T> {
  public date(): T {
    this.Query = RawQuery.create("(strftime('%Y-%m-%d', 'now'))");
    return this.Owner;
  }

  public dateTime(): T {
    this.Query = RawQuery.create(SQLITE_NOW_SQL);
    return this.Owner;
  }
}
