// TODO(spinajs-4): not in @spinajs/util any more: groupBy -> Map.groupBy, _chain -> an async function with await, ChainStep -> nothing; replace by hand, see docs/codemods/04-removed-names.md
import { groupBy, sleep, _chain as chain, type ChainStep } from '@spinajs/util';
import { Orm } from '@spinajs/orm';
// TODO(spinajs-4): not in @spinajs/http any more: UuidVersion -> nothing, @Uuid() has no version; replace by hand, see docs/codemods/04-removed-names.md
import type { UuidVersion } from '@spinajs/http';
import * as util from '@spinajs/util';
import { groupBy as lodashGroupBy } from 'lodash';

export const names = [groupBy, sleep, chain, Orm, util, lodashGroupBy];
export type Types = [ChainStep, UuidVersion];
