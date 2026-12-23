// Imported first: the subpath brings the base parts of @spinajs/authz-replay with it.
import { AUTHZ_STATE_HISTORY } from '../index.js';
import { FsAclRecord } from '@spinajs/authz-fs';
import { registerReplayState } from '@spinajs/replay-orm';

registerReplayState(FsAclRecord, AUTHZ_STATE_HISTORY);

export * from '../migrations/fs/index.js';
export { FsAclRowContributor } from './contributor.js';
