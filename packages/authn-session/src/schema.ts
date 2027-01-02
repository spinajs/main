/** The authn.session fragment of the authn configuration; `expiration.maxLifetime` is in the authn schema. */
export const AUTHN_SESSION_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/authn-session.configuration.schema.json',
  $configurationModule: 'authn.session',
  description: 'Session configuration (authn.session)',
  type: 'object',
  properties: {
    service: { type: 'string', minLength: 1, default: 'MemorySessionStore' },
    expiration: {
      type: 'object',
      default: {},
      description: 'Minutes.',
      properties: {
        service: { type: 'string', minLength: 1, default: 'SlidingCappedExpiration', description: 'AbsoluteExpiration, SlidingExpiration, SlidingCappedExpiration or the class name of a registered SessionExpirationProvider.' },
        ttl: { type: 'integer', minimum: 1, default: 30 },
      },
    },
    pendingTtlSeconds: { type: 'integer', minimum: 1, default: 300, description: 'Pre-MFA session (D25).' },
    touchThresholdSeconds: {
      type: 'integer',
      minimum: 0,
      default: 60,
      description: 'A restore writes the session only once lastSeenAt or the idle expiry would move by this much; 0 writes on every restore.',
    },
    cookie: {
      type: 'object',
      default: {},
      description: "'auto': on unless the env is development or test.",
      properties: {
        name: { type: 'string', minLength: 1, default: 'ssid' },
        // No `type`, so nothing is coerced: with coerceTypes a null would become false. String booleans (env values) are kept as given.
        hostPrefix: { enum: [true, false, 'auto', 'true', 'false'], default: 'auto' },
        secure: { enum: [true, false, 'auto', 'true', 'false'], default: 'auto' },
        // What the cookie writers (http and express) accept: booleans and any letter case.
        sameSite: { anyOf: [{ enum: [true, false] }, { type: 'string', pattern: '^([Ss][Tt][Rr][Ii][Cc][Tt]|[Ll][Aa][Xx]|[Nn][Oo][Nn][Ee])$' }], default: 'strict' },
      },
    },
    allowMemoryStore: {
      type: 'boolean',
      default: false,
      description: 'MemorySessionStore loses every session on restart and is not shared between instances: outside development and test the boot refuses it unless this is true.',
    },
    hashIds: { type: 'boolean', enum: [true], default: true, description: 'Session ids are always stored hashed (SR-18); only true is accepted.' },
  },
};
