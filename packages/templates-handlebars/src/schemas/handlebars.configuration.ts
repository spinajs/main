import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

// Handlebars CompileOptions, passed to Handlebars.compile() as is: keys not listed here are not checked.
export const HANDLEBARS_TEMPLATES_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/templates.handlebars.configuration.schema.json',
  $configurationModule: 'templates.handlebars',
  description: 'Handlebars renderer options (templates.handlebars.*)',
  type: 'object',
  properties: {
    data: { type: 'boolean' },
    compat: { type: 'boolean' },
    knownHelpers: { type: 'object', additionalProperties: { type: 'boolean' } },
    knownHelpersOnly: { type: 'boolean' },
    noEscape: { type: 'boolean' },
    strict: { type: 'boolean' },
    assumeObjects: { type: 'boolean' },
    preventIndent: { type: 'boolean' },
    ignoreStandalone: { type: 'boolean' },
    explicitPartialContext: { type: 'boolean' },
  },
};

registerConfigurationSchemaAtImport(HANDLEBARS_TEMPLATES_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class HandlebarsTemplatesConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(HANDLEBARS_TEMPLATES_CONFIGURATION_SCHEMA);
  }
}
