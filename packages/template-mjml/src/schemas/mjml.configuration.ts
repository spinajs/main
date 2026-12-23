import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

// MJMLParsingOptions, passed to mjml2html() as is: keys not listed here are not checked.
export const MJML_TEMPLATES_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/templates.mjml.configuration.schema.json',
  $configurationModule: 'templates.mjml',
  description: 'MJML renderer options (templates.mjml.*)',
  type: 'object',
  properties: {
    validationLevel: { enum: ['strict', 'soft', 'skip'] },
    minify: { type: 'boolean' },
    minifyOptions: { type: 'object' },
    beautify: { type: 'boolean' },
    keepComments: { type: 'boolean' },
    fonts: { type: 'object', additionalProperties: { type: 'string' } },
    filePath: { type: 'string' },
    ignoreIncludes: { type: 'boolean' },
    preprocessors: { type: 'array' },
    mjmlConfigPath: { type: 'string' },
    useMjmlConfigOptions: { type: 'boolean' },
    printerSupport: { type: 'boolean' },
  },
};

registerConfigurationSchemaAtImport(MJML_TEMPLATES_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class MjmlTemplatesConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(MJML_TEMPLATES_CONFIGURATION_SCHEMA);
  }
}
