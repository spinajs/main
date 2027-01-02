import type { IdentityStatus } from '@spinajs/authn/contracts';

/** May get a mail and redeem it: exists, not deleted, not banned, and active or invite-pending. */
export const eligible = (s: IdentityStatus): boolean => s.exists && !s.deleted && !s.banned && (s.active || s.invitePending === true);
