import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

import type { ErasureReport, ListenerFailure } from './listener.js';

/** A personal-data declaration the registry cannot honour, or a lookup of something nobody declared. */
export class PrivacyConfigError extends InvalidArgument {}

/** An erasure that did not finish; `report` says which steps committed. */
export class ErasureFailed extends InvalidOperation {
  constructor(
    message: string,
    public readonly report: ErasureReport,
    public readonly audit: readonly ListenerFailure[] = [],
    options?: { cause?: unknown },
  ) {
    super(message, options?.cause);
  }
}
