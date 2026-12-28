import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

// json2csv parser options, passed to AsyncParser as is, except escapeFormulas: keys not listed here are not checked.
export const CSV_TEMPLATES_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/templates.csv.configuration.schema.json',
  $configurationModule: 'templates.csv',
  description: 'CSV renderer options (templates.csv.*)',
  type: 'object',
  properties: {
    delimiter: { type: 'string' },
    eol: { type: 'string' },
    header: { type: 'boolean' },
    withBOM: { type: 'boolean' },
    includeEmptyRows: { type: 'boolean' },
    ndjson: { type: 'boolean' },
    transforms: { type: 'array' },
    formatters: { type: 'object' },
    escapeFormulas: { type: 'boolean', description: "Prefix ' to text a spreadsheet would run as a formula. Off when not set." },
  },
};

registerConfigurationSchemaAtImport(CSV_TEMPLATES_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class CsvTemplatesConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(CSV_TEMPLATES_CONFIGURATION_SCHEMA);
  }
}
