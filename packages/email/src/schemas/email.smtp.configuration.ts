import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

const MJML_FILE = { type: 'string', minLength: 1, pattern: '\\.mjml$' };

const PASSWORD_MAIL_PURPOSE = {
  type: 'object',
  properties: {
    subject: { type: 'string' },
    template: {
      description: 'An .mjml file in email.templateFs, or { file, fs } with an .mjml file.',
      anyOf: [
        MJML_FILE,
        {
          type: 'object',
          properties: { file: MJML_FILE, fs: { type: 'string', minLength: 1 } },
          required: ['file', 'fs'],
          additionalProperties: false,
        },
      ],
    },
  },
};

const CONFIGURATION_SCHEMA = {
  $id: 'spinajs/email.configuration.schema.json',
  $configurationModule: 'email',
  description: 'Email smtp transport configuration option validation',
  type: 'object',
  properties: {
    queue: { type: 'string' },
    templateFs: { type: 'string' },
    retry: {
      type: 'object',
      properties: {
        count: { type: 'number' },
      },
    },
    attachments: {
      type: 'object',
      properties: {
        check: { type: 'boolean' },
      },
    },
    defaultConnection: { type: 'string' },
    password: {
      type: 'object',
      properties: {
        connection: { type: 'string' },
        from: { type: 'string' },
        lang: { type: 'string' },
        appName: { type: 'string' },
        attachments: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'path'],
            properties: { name: { type: 'string' }, path: { type: 'string' }, provider: { type: 'string' }, cid: { type: 'string' } },
          },
        },
        reset: PASSWORD_MAIL_PURPOSE,
        invite: PASSWORD_MAIL_PURPOSE,
        verify: PASSWORD_MAIL_PURPOSE,
        code: PASSWORD_MAIL_PURPOSE,
        'account-exists': PASSWORD_MAIL_PURPOSE,
        'email-change': PASSWORD_MAIL_PURPOSE,
      },
    },
    connections: {
      type: 'array',
      uniqueItems: true,
      items: {
        type: 'object',
        properties: {
          ssl: { type: 'boolean' },
          host: { type: 'string' },
          port: { type: 'number' },
          user: { type: 'string' },
          password: { type: 'string' },
          name: { type: 'string' },
          service: { type: 'string' },
          options: {
            type: 'object',
          },
          resilience: {
            type: 'object',
            properties: {
              retries: { type: 'number' },
              delay: { type: 'number' },
              timeout: { type: 'number' },
            },
          },
          defaults: {
            type: 'object',
            properties: {
              mailFrom: { type: 'string' },
            },
          },
          redirectTo: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['name', 'service'],
      },
    },
  },
};

registerConfigurationSchemaAtImport(CONFIGURATION_SCHEMA);

export default CONFIGURATION_SCHEMA;
