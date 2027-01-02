import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const THROTTLE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/throttle.configuration.schema.json',
  $configurationModule: 'throttle',
  description: 'Throttle configuration (throttle.*)',
  type: 'object',
  // The app validator removes additional properties instead of refusing them; a typo must fail the boot.
  propertyNames: { enum: ['service', 'maxRows', 'resetAfterSeconds', 'secret'] },
  properties: {
    service: { type: 'string', minLength: 1, description: 'Class name of the ThrottleStore; unset: the only registered one, or the only one besides MemoryThrottleStore' },
    maxRows: { type: 'integer', minimum: 4, maximum: 16000000, default: 1000000, description: 'Rows a MemoryThrottleStore keeps per flow, and windows it keeps in all' },
    resetAfterSeconds: { type: 'integer', minimum: 1, default: 86400, description: 'A key with no counted attempt for this long, and no running wait, starts from zero' },
    // A lookahead, not `not: { pattern }`: null would match an inner pattern and be refused.
    secret: { type: ['string', 'null'], minLength: 32, pattern: '^(?![a-zA-Z0-9-]+://)', description: 'HMAC key of the ids a shared store keeps; required by DbThrottleStore outside development and test' },
  },
};

registerConfigurationSchemaAtImport(THROTTLE_CONFIGURATION_SCHEMA);
