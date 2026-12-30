// TODO(spinajs-4): imports a name @spinajs/util no longer has, see docs/codemods/04-removed-names.md
import { groupBy, sleep, _chain as chain, type ChainStep } from '@spinajs/util';
import { Orm } from '@spinajs/orm';
// TODO(spinajs-4): imports a name @spinajs/http no longer has, see docs/codemods/04-removed-names.md
import type { UuidVersion } from '@spinajs/http';
import * as util from '@spinajs/util';
import { groupBy as lodashGroupBy } from 'lodash';

export const names = [groupBy, sleep, chain, Orm, util, lodashGroupBy];
export type Types = [ChainStep, UuidVersion];
