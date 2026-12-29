import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { puppeteerRendererSchema } from '@spinajs/templates-puppeteer';

export const PDF_TEMPLATES_CONFIGURATION_SCHEMA = puppeteerRendererSchema('templates.pdf', {
  // puppeteer PDFOptions of every render, passed to page.pdf() as is
  options: { type: 'object', default: {} },
});

registerConfigurationSchemaAtImport(PDF_TEMPLATES_CONFIGURATION_SCHEMA);
