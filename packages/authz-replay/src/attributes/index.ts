import { ScopeAttributeRecord } from '@spinajs/authz-orm/scope-attributes';
import { registerReplayState } from '@spinajs/replay-orm';

import { AUTHZ_STATE_HISTORY } from '../names.js';

registerReplayState(ScopeAttributeRecord, AUTHZ_STATE_HISTORY);

export { ScopeAttributeRowContributor } from './contributor.js';
