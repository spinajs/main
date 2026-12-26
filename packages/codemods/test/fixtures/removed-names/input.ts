import { groupBy, sleep, _chain as chain, type ChainStep } from '@spinajs/util';
import { Orm } from '@spinajs/orm';
import type { UuidVersion } from '@spinajs/http';
import * as util from '@spinajs/util';
import { groupBy as lodashGroupBy } from 'lodash';

export const names = [groupBy, sleep, chain, Orm, util, lodashGroupBy];
export type Types = [ChainStep, UuidVersion];
