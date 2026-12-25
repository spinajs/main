import { IConfigurationSchema } from '@spinajs/configuration';

const TIMEOUT_MS = { type: 'integer', minimum: 0 };

/**
 * Schema of a `PuppeteerRenderer` options section (`IPuppeteerRendererOptions`): the base class reads these keys
 * from whatever path a subclass gives `Options`, so each subclass registers this schema for its own section.
 * `properties` adds the keys of the subclass.
 */
export function puppeteerRendererSchema(section: string, properties: Record<string, object> = {}): IConfigurationSchema & Record<string, unknown> {
  return {
    $id: `spinajs/${section}.configuration.schema.json`,
    $configurationModule: section,
    description: `Puppeteer renderer options (${section}.*)`,
    type: 'object',
    properties: {
      static: {
        type: 'object',
        default: {},
        properties: {
          // The last two items are the range; an empty list lets the OS pick the port.
          portRange: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 65535 }, default: [3000, 4000] },
        },
      },
      // puppeteer LaunchOptions, passed to puppeteer.launch() as is
      args: { type: 'object', default: {}, properties: { headless: { default: true } } },
      executablePath: { type: 'string' },
      renderDurationWarning: { ...TIMEOUT_MS, default: 5000 },
      navigationTimeout: { ...TIMEOUT_MS, default: 30000 },
      renderTimeout: { ...TIMEOUT_MS, default: 30000 },
      debug: {
        type: 'object',
        default: {},
        properties: {
          close: { type: 'boolean', default: true },
        },
      },
      ...properties,
    },
  };
}
