import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import type { IEmailTemplate } from '../interfaces.js';
import type { PasswordMailPurpose } from '../password-mailer.js';

const MJML_FILE = { type: 'string', minLength: 1, pattern: '\\.mjml$' };

/** What each password mail sends when `email.password.<purpose>` does not say: the schema defaults, and the fallbacks of `EmailPasswordMailer` deps. */
export const PASSWORD_MAIL_DEFAULTS: Readonly<Record<PasswordMailPurpose, { readonly subject: string; readonly template: Readonly<IEmailTemplate> }>> = {
  reset: { subject: 'Reset your password', template: { file: 'authn/reset.mjml', fs: 'email-builtin-templates' } },
  invite: { subject: 'Set up your account', template: { file: 'authn/invite.mjml', fs: 'email-builtin-templates' } },
  verify: { subject: 'Confirm your email address', template: { file: 'authn/verify.mjml', fs: 'email-builtin-templates' } },
  code: { subject: 'Your sign-in code', template: { file: 'authn/code.mjml', fs: 'email-builtin-templates' } },
  'account-exists': { subject: 'You already have an account', template: { file: 'authn/account-exists.mjml', fs: 'email-builtin-templates' } },
  'email-change': { subject: 'Confirm your new email address', template: { file: 'authn/email-change.mjml', fs: 'email-builtin-templates' } },
};

const passwordMailPurpose = (purpose: PasswordMailPurpose) => ({
  type: 'object',
  default: {},
  properties: {
    subject: { type: 'string', default: PASSWORD_MAIL_DEFAULTS[purpose].subject },
    template: {
      description: 'An .mjml file in email.templateFs, or { file, fs } with an .mjml file.',
      default: { ...PASSWORD_MAIL_DEFAULTS[purpose].template },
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
});

const CONFIGURATION_SCHEMA = {
  $id: 'spinajs/email.configuration.schema.json',
  $configurationModule: 'email',
  description: 'Email smtp transport configuration option validation',
  type: 'object',
  properties: {
    templateFs: { type: 'string', default: 'email-templates' },
    retry: {
      type: 'object',
      default: {},
      properties: {
        count: { type: 'integer', minimum: 0, default: 3, description: 'Queue retries of a deferred mail.' },
      },
    },
    attachments: {
      type: 'object',
      default: {},
      properties: {
        check: { type: 'boolean', default: true, description: 'true: send() reads the attachments as the sending principal before the transport does.' },
      },
    },
    defaultConnection: { type: 'string' },
    password: {
      type: 'object',
      default: {},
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
        reset: passwordMailPurpose('reset'),
        invite: passwordMailPurpose('invite'),
        verify: passwordMailPurpose('verify'),
        code: passwordMailPurpose('code'),
        'account-exists': passwordMailPurpose('account-exists'),
        'email-change': passwordMailPurpose('email-change'),
      },
    },
    connections: {
      type: 'array',
      uniqueItems: true,
      default: [],
      items: {
        type: 'object',
        properties: {
          ssl: { type: 'boolean' },
          host: { type: 'string' },
          // null: a lazy value whose variable is not set. Without it Ajv coerces the null to 0, which the minimum refuses.
          port: { type: ['integer', 'null'], minimum: 1, maximum: 65535 },
          user: { type: 'string' },
          password: { type: 'string', not: { pattern: '^[a-zA-Z0-9-]+://' } },
          name: { type: 'string' },
          service: { type: 'string' },
          options: {
            type: 'object',
          },
          templates: {
            type: ['object', 'null'],
            properties: {
              defaults: { type: ['object', 'null'] },
            },
          },
          // No defaults: they belong to the sender class, and a value filled here would hide the default of a subclass.
          resilience: {
            type: 'object',
            properties: {
              retries: { type: ['integer', 'null'], minimum: 0 },
              delay: { type: ['integer', 'null'], minimum: 0 },
              timeout: { type: ['integer', 'null'], minimum: 1 },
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
