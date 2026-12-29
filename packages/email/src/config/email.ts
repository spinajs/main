import { packageLibDir, packageLibDirs } from '@spinajs/util';

const email = {
  system: {
    dirs: {
      cli: packageLibDirs('email', 'cli'),
      jobs: packageLibDirs('email', 'jobs'),
    },
  },
  email: {
    /**
     * Default email template filesystem
     * FS must be set in configuration on server/app that sends emails
     */
    templateFs: "email-templates",

    /**
     * Authn mails ( EmailPasswordMailer ). `connection` defaults to `email.defaultConnection`, `appName` to `app.name`.
     * Each `template` is an `.mjml` file: a path in `email.templateFs` or `{ file, fs }`.
     */
    password: {
      reset: { template: { file: 'authn/reset.mjml', fs: 'email-builtin-templates' } },
      invite: { template: { file: 'authn/invite.mjml', fs: 'email-builtin-templates' } },
      verify: { template: { file: 'authn/verify.mjml', fs: 'email-builtin-templates' } },
      code: { template: { file: 'authn/code.mjml', fs: 'email-builtin-templates' } },
      'account-exists': { template: { file: 'authn/account-exists.mjml', fs: 'email-builtin-templates' } },
      'email-change': { template: { file: 'authn/email-change.mjml', fs: 'email-builtin-templates' } },
    },
  },
  fs: {
    providers: [
      {
        service: 'fsNative',
        name: 'email-builtin-templates',
        basePath: packageLibDir('email', 'templates'),
      },
    ],
  },
  queue: {
    routing: {
      EmailSend: { connection: 'email-queue-black-hole' },
      EmailSent: { connection: 'email-queue-black-hole' },
      EmailSendFailed: { connection: 'email-queue-black-hole' },
    },

    // by default we dont have queue server for sending emails
    connections: [
      {
        name: 'email-queue-black-hole',
        service: 'BlackHoleQueueClient',
        defaultQueueChannel: 'email-jobs',
        defaultTopicChannel: 'email-events',
        defaultQueueDeadLetterChannel: 'email-jobs-dlq',
      },
    ],
  },
};

export default email;
