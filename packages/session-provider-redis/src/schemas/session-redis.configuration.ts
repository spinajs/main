import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const SESSION_REDIS_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/session-provider-redis.configuration.schema.json',
  $configurationModule: 'authn.session.redis',
  description: 'RedisSessionStore configuration (authn.session.redis): `url` and the ioredis options, which are passed to new Redis() as they are. Unset keys take the ioredis defaults.',
  type: 'object',
  properties: {
    url: { type: 'string', pattern: '^rediss?://', description: 'redis:// or rediss://; what it names wins over the options below.' },
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535 },
    path: { type: 'string', minLength: 1, description: 'Unix socket; replaces host and port.' },
    username: { type: 'string' },
    password: { type: 'string', not: { pattern: '^[a-zA-Z0-9-]+://' } },
    db: { type: 'integer', minimum: 0 },
    keyPrefix: { type: 'string' },
    tls: { type: 'object' },
    sentinels: {
      type: 'array',
      minItems: 1,
      items: { type: 'object', properties: { host: { type: 'string', minLength: 1 }, port: { type: 'integer', minimum: 1, maximum: 65535 } } },
      description: 'Sentinel nodes; replace host and port.',
    },
    name: { type: 'string', minLength: 1, description: 'Master that the sentinels watch.' },
  },
};

registerConfigurationSchemaAtImport(SESSION_REDIS_CONFIGURATION_SCHEMA);
