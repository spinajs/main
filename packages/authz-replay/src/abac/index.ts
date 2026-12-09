// Imported first: the subpath brings the base parts of @spinajs/authz-replay with it.
import { AUTHZ_STATE_HISTORY } from '../index.js';
import { PolicyRecord } from '@spinajs/authz-abac';
import { registerReplayState } from '@spinajs/replay-orm';

registerReplayState(PolicyRecord, AUTHZ_STATE_HISTORY);

export { PolicyRowSplicer } from './splicer.js';
