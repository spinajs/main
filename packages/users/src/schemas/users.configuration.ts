import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

const text = { type: 'string', minLength: 1, maxLength: 128 };

const mail = (template: string, subject: string) => ({
  type: 'object',
  default: {},
  properties: {
    enabled: { type: 'boolean', default: true },
    template: { ...text, default: template },
    subject: { ...text, default: subject },
    attachments: { type: 'array', items: { type: 'object' } },
  },
});

// Open objects: users.emailDomains and users.http have schemas of their own, and an application may add mails of its own.
export const USERS_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/users.configuration.schema.json',
  $configurationModule: 'users',
  description: 'User identity configuration (users.email, users.user, users.registration)',
  type: 'object',
  properties: {
    email: {
      type: 'object',
      default: {},
      properties: {
        connection: { type: 'string', minLength: 1, default: 'rbac-email-connection' },
        created: mail('./user-creation-email-template.pug', 'Please confirm your email'),
        banned: mail('./user-banned-email-template.pug', 'Account banned'),
        unbanned: mail('./user-unbanned-email-template.pug', 'Account unbanned'),
        deleted: mail('./user-deleted-email-template.pug', 'Account deleted'),
        restored: mail('./user-restored-email-template.pug', 'Account restored'),
        deactivated: mail('./user-deactivated-email-template.pug', 'Account deactivated'),
        passwordExpired: mail('./user-password-expired-template.pug', 'Password expired'),
        passwordWillExpire: mail('./user-password-will-expire-soon.pug', 'Your password will expire soon'),
        emailChanged: mail('./user-email-changed-template.pug', 'Your email address was changed'),
        emailChangeRequested: mail('./user-email-change-requested-template.pug', 'Email change requested'),
        activated: mail('./user-activated-email-template.pug', 'Account activated'),
        confirm: mail('./user-confirmation-email-template.pug', 'Account created'),
      },
    },
    user: {
      type: 'object',
      default: {},
      properties: {
        // The UserProfileProvider users-http resolves: a service name, or { service, ...options } as @AutoinjectService reads it.
        profile: {
          anyOf: [
            { type: 'string', minLength: 1 },
            { type: 'object', required: ['service'], properties: { service: { type: 'string', minLength: 1 } } },
          ],
          default: 'BasicProfileProvider',
        },
      },
    },
    registration: {
      type: 'object',
      default: {},
      properties: {
        enabled: { type: 'boolean', default: false },
        activate: { type: 'boolean', default: true },
      },
    },
  },
};

registerConfigurationSchemaAtImport(USERS_CONFIGURATION_SCHEMA);
