import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

export class AuditConfigError extends InvalidArgument {}
/** Thrown into the audited operation when a 'reject' write or a transactional write fails. */
export class AuditWriteFailed extends InvalidOperation {}
/** Thrown by a store that stored nothing of a write because it cannot hold one of its events, on this try or another. */
export class AuditEventRefused extends AuditWriteFailed {}
/** A read, an erasure or a verification the trail cannot answer from this application. */
export class AuditNotSupported extends InvalidOperation {}
