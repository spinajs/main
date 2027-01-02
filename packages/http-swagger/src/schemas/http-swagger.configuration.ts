import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

/**
 * `ui.specUrl` stays undeclared: the package config computes it with a ConfigVar from `http.controllers.route.prefix`,
 * and a declared key is read when the module is validated, before that prefix is final.
 */
export const HTTP_SWAGGER_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/http-swagger.configuration.schema.json',
  $configurationModule: 'http.swagger',
  description: 'OpenAPI document and Swagger UI (http.swagger.*)',
  type: 'object',
  properties: {
    enabled: { type: 'boolean', default: true, description: 'false mounts neither the routes nor the static folders' },
    access: {
      default: 'public',
      description: "Who may read the docs: 'public', 'authenticated' (401 without a signed-in principal) or { policy: '<class name of a registered BasePolicy>' }",
      oneOf: [
        { type: 'string', enum: ['public', 'authenticated'] },
        // propertyNames refuses an unknown key; additionalProperties: false would delete it in silence
        { type: 'object', required: ['policy'], propertyNames: { enum: ['policy'] }, properties: { policy: { type: 'string', minLength: 1 } } },
      ],
    },
    title: { type: 'string', default: 'API Documentation' },
    version: { type: 'string', default: '1.0.0' },
    description: { type: 'string', default: '' },
    basePath: { type: 'string', default: '', description: 'Prefix a proxy adds, written before http.controllers.route.prefix in every documented path' },
    servers: { type: 'array', default: [], items: { type: 'object', required: ['url'], properties: { url: { type: 'string', minLength: 1 }, description: { type: 'string' } } } },
    securitySchemes: { type: 'object' },
    security: { type: 'array', items: { type: 'object' } },
    ui: {
      type: 'object',
      default: {},
      properties: {
        // empty: the jsDelivr copy of swagger-ui-dist 5
        cssUrl: { type: 'string', default: '/docs/ui/swagger-ui.css' },
        bundleUrl: { type: 'string', default: '/docs/ui/swagger-ui-bundle.js' },
        presetUrl: { type: 'string', default: '/docs/ui/swagger-ui-standalone-preset.js' },
        pageTitle: { type: 'string', default: 'API Documentation', description: "empty: the document's info.title" },
      },
    },
  },
};

registerConfigurationSchemaAtImport(HTTP_SWAGGER_CONFIGURATION_SCHEMA);
