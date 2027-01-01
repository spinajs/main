import type { IdentityRef, KeyOwner } from '@spinajs/authn/contracts';

/** An assertion's `iss`: the key owner as `<type>:<id>`, e.g. `user:<uuid>` or `service:runner-1`. */
export const assertionIssuer = (owner: KeyOwner | IdentityRef): string => `${owner.type}:${owner.id}`;
