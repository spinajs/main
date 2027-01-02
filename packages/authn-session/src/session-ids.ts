import { isNonEmptyString } from '@spinajs/util';
import { sha256 } from '@spinajs/util/crypto';

const MAX_RAW_ID_LENGTH = 128;
const HANDLE_DOMAIN = 'spinajs:authn-session:handle\0';

export const storageKeyOf = (rawId: string): string => sha256(rawId);

/** `storageKeyOf` for an id from outside; null for a malformed one. */
export const checkedStorageKey = (rawId: unknown): string | null => (isNonEmptyString(rawId) && rawId.length <= MAX_RAW_ID_LENGTH ? storageKeyOf(rawId) : null);

/** The listed handle: one-way from the storage key, never the key or the raw id. */
export const sessionHandleOf = (storageKey: string): string => sha256(HANDLE_DOMAIN + storageKey);

/** ISession.ExternalKey of a session issued from `provider` with IdP session id `sid`. */
export const externalKeyOf = (provider: string, sid: string): string => sha256(`${provider}\0${sid}`);
