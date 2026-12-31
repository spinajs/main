export const THREADING_MUTEX_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/orm-threading.threading-mutex.configuration.schema.json',
  $configurationModule: 'threading.mutex',
  description: 'Database-backed mutex (threading.mutex.*)',
  type: 'object',
  properties: {
    // empty: the identity of the current process
    holder: { type: 'string', maxLength: 32, default: '' },
    // ms between two checks while waiting for a lock
    checkInterval: { type: 'number', exclusiveMinimum: 0, default: 500 },
    // ms a lock lives when the caller passes no ttl; 0: never expires
    ttl: { type: 'number', minimum: 0, default: 0 },
  },
};
