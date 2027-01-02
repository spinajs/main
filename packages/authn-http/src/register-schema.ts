import '@spinajs/authn/register-schema';
import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

import { AUTHN_HTTP_CONFIGURATION_SCHEMA, AUTHN_WEBHOOKS_CONFIGURATION_SCHEMA } from './schema.js';

// What `@spinajs/authn/register-schema` is for authn.*, for authn.http and authn.webhooks: every module of
// this package that reads them imports it.
registerConfigurationSchemaAtImport(AUTHN_HTTP_CONFIGURATION_SCHEMA);
registerConfigurationSchemaAtImport(AUTHN_WEBHOOKS_CONFIGURATION_SCHEMA);
