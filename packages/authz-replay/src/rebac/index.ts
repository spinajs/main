// Imported first: the subpath brings the base parts of @spinajs/authz-replay with it.
import { AUTHZ_STATE_HISTORY } from '../index.js';
import { TupleRecord } from '@spinajs/authz-rebac';
import { registerReplayState } from '@spinajs/replay-orm';

registerReplayState(TupleRecord, AUTHZ_STATE_HISTORY);

export { TupleRowContributor } from './contributor.js';
