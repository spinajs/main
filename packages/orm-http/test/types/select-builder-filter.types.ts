import type { ISelectQueryBuilder, SelectQueryBuilder } from '@spinajs/orm';
import '../../src/index.js';
import { Sorted } from '../models/Sorted.js';

// orm-http adds filter() to the select builder at run time; the class must carry it in its type too.
declare const builder: SelectQueryBuilder<Sorted>;
export const asInterface: ISelectQueryBuilder<Sorted> = builder;
export const filtered = builder.filter([]);
