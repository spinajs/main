import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { puppeteerRendererSchema } from '@spinajs/templates-puppeteer';

export const IMAGE_TEMPLATES_CONFIGURATION_SCHEMA = puppeteerRendererSchema('templates.image');

registerConfigurationSchemaAtImport(IMAGE_TEMPLATES_CONFIGURATION_SCHEMA);
