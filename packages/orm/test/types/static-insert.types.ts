import { ModelBase } from '@spinajs/orm';
import type { IUpdateResult } from '@spinajs/orm';
import { assertType } from './assert.js';
import type { Equal } from './assert.js';

export class InsertRow extends ModelBase<InsertRow> {
  public Id: number;
  public Name: string;
}

export function staticInsert(): void {
  assertType<Equal<ReturnType<typeof InsertRow.insert>, Promise<IUpdateResult>>>();
}

// @ts-expect-error static insert() runs the statement and resolves its result: there is no builder to chain on
export type _NoBuilderAfterStaticInsert = ReturnType<typeof InsertRow.insert>['database'];
