// Imported first: the subpath brings the base parts of @spinajs/authz-replay with it.
import { AUTHZ_STATE_HISTORY } from '../index.js';
import { AssignmentRecord, RuleRecord } from '@spinajs/authz-rbac';
import { registerReplayState } from '@spinajs/replay-orm';

// The other tables of the stores stay untracked: no replay verdict reads them.
registerReplayState(AssignmentRecord, AUTHZ_STATE_HISTORY);
registerReplayState(RuleRecord, AUTHZ_STATE_HISTORY);

export { AssignmentRowContributor } from './assignments.js';
export { RuleRowSplicer } from './rules.js';
