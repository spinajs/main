import { randomUUID } from 'node:crypto';
import type { IdentityRef } from '@spinajs/authn/contracts';

/** For work that must match a real identity's: a fresh ref no store or cache can know. */
export const throwaway = (): IdentityRef => ({ type: 'user', id: randomUUID() });
