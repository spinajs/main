import type { EmailConnectionOptions } from '@spinajs/email';

/** An `email.connections` entry as {@link SMTP_OPTIONS_SCHEMA} leaves it: the resilience defaults are filled. */
export interface SmtpConnectionOptions extends EmailConnectionOptions {
  resilience: Required<NonNullable<EmailConnectionOptions['resilience']>>;
}

// null, as an unset lazy configuration value reads, leaves nodemailer's own default
const TEXT = { type: ['string', 'null'] };
const FLAG = { type: ['boolean', 'null'] };
const PORT = { type: ['integer', 'null'], minimum: 1, maximum: 65535 };

export const SMTP_OPTIONS_SCHEMA = {
  $id: 'spinajs/email-smtp-transport.options.schema.json',
  description: 'Options of an email.connections entry sent by EmailSenderSmtp',
  type: 'object',
  properties: {
    host: TEXT,
    // no default for port and ssl: nodemailer derives each from the other
    port: PORT,
    ssl: FLAG,
    user: TEXT,
    password: TEXT,
    options: {
      description: 'nodemailer transport options, merged over the keys above. Any key nodemailer knows is accepted.',
      type: 'object',
      properties: {
        port: PORT,
        // nodemailer tests these by truthiness, so the string 'false' of an environment variable would turn them on
        secure: FLAG,
        pool: FLAG,
        requireTLS: FLAG,
        ignoreTLS: FLAG,
      },
    },
    resilience: {
      type: 'object',
      default: {},
      properties: {
        retries: { type: 'integer', minimum: 0, default: 2 },
        delay: { type: 'integer', minimum: 0, default: 500 },
        timeout: { type: 'integer', minimum: 1, default: 30_000 },
      },
    },
    defaults: {
      type: 'object',
      properties: { mailFrom: TEXT },
    },
    templates: {
      type: 'object',
      properties: { defaults: { type: 'object' } },
    },
    // read by EmailService
    redirectTo: { type: 'array', items: { type: 'string' } },
  },
};
