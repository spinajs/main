import type { HistoryOptions } from '@spinajs/orm-history';

/** The domain of authz decisions in `@spinajs/replay`: `replay.domains.authz.*`, `spinajs replay authz <id>`. */
export const AUTHZ_REPLAY_DOMAIN = 'authz';

/** The artifact kind of a policy IR; a recording names its hash under it in `versions`. */
export const AUTHZ_POLICY_ARTIFACT = 'authz-policy';

/** The audit trail of authz state: its own table and retention, apart from an application's business history. */
export const AUTHZ_STATE_TRAIL = 'authz-state';

/** How a store model joins the trail: whole rows, `@Hidden()` columns recorded, since a masked column makes every key of its table a gap. */
export const AUTHZ_STATE_HISTORY = { trail: AUTHZ_STATE_TRAIL, hidden: 'record' } as const satisfies HistoryOptions;
