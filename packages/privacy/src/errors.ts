import { InvalidArgument } from '@spinajs/exceptions';

/** A personal-data declaration the registry cannot honour, or a lookup of something nobody declared. */
export class PrivacyConfigError extends InvalidArgument {}
