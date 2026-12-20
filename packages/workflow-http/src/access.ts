import { GLOBAL } from '@spinajs/authz';
import { typedExtractor } from '@spinajs/authz-http';

// Instances carry a tenant but no authz scope: a type-level check passes a role held in any one scope, and no action applies its residual.
export const PLATFORM = { resource: typedExtractor(GLOBAL.type, () => GLOBAL) };
