// Imported first: the subpath brings the base parts of @spinajs/authz-replay with it.
import { AUTHZ_STATE_HISTORY } from '../index.js';
import { FsAclRecord } from '@spinajs/authz-fs';
import { registerReplayState } from '@spinajs/replay-orm';

// History only, no row part: the policy IR has no term for a relation a RelationResolver answers (FsAclRelation),
// so a replay has nothing to read these rows for.
registerReplayState(FsAclRecord, AUTHZ_STATE_HISTORY);

export { FsAclStateCoverage_2026_11_25_02_00_01, FsAclStateTrail_2026_11_25_02_00_00 } from './migrations.js';
