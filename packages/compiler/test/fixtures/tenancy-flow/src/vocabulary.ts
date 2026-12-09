import type { DeleteQueryBuilder, IDeleteQueryBuilder, IRelationSyncStatement, ISelectQueryBuilder, IUpdateQueryBuilder, SelectQueryBuilder, UpdateQueryBuilder } from '@spinajs/orm';
import type { Invoice } from './models.js';

export declare const iSelect: ISelectQueryBuilder<Invoice>;
export declare const select: SelectQueryBuilder<Invoice>;
export declare const iUpdate: IUpdateQueryBuilder<Invoice>;
export declare const update: UpdateQueryBuilder<Invoice>;
export declare const iDelete: IDeleteQueryBuilder<Invoice>;
export declare const del: DeleteQueryBuilder<Invoice>;
export declare const statement: IRelationSyncStatement;

export const acrossEach = () => [
  iSelect.acrossTenants('v'),
  select.acrossTenants('v'),
  iUpdate.acrossTenants('v'),
  update.acrossTenants('v'),
  iDelete.acrossTenants('v'),
  del.acrossTenants('v'),
  statement.acrossTenants('v'),
];
