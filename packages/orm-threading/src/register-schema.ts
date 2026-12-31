import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

import { THREADING_MUTEX_CONFIGURATION_SCHEMA } from './schemas/threading.configuration.js';

registerConfigurationSchemaAtImport(THREADING_MUTEX_CONFIGURATION_SCHEMA);
