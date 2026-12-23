import { Bootstrapper, Injectable } from '@spinajs/di';
import { registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { puppeteerRendererSchema } from '@spinajs/templates-puppeteer';

export const IMAGE_TEMPLATES_CONFIGURATION_SCHEMA = puppeteerRendererSchema('templates.image');

registerConfigurationSchemaAtImport(IMAGE_TEMPLATES_CONFIGURATION_SCHEMA);

// DI.clearCache() drops the registration made at import; a Bootstrapper makes it again.
@Injectable(Bootstrapper)
export class ImageTemplatesConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(IMAGE_TEMPLATES_CONFIGURATION_SCHEMA);
  }
}
