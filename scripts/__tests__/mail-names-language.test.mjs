import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/mail-names-language.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const errors = [{ messageId: 'lang' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('mail-names-language', rule, {
  valid: [
    'await emailDeferred({ to: [to], connection, model, template, subject, lang });',
    // EmailPasswordMailer
    "const mail = { to: [address], subject, template: purpose.template || { ...DEFAULTS.template }, ...(options.from ? { from: options.from } : {}), ...(lang ? { lang } : {}) };",
    'const mail = { to, subject, template, ...(lang && { lang }) };',
    // a text mail is not translated here
    "await emailSend({ to: [to], connection, subject: 'Ready', text: 'Your export is ready.' });",
    // `defaults` may hold the language
    'await emailSend({ ...defaults, to, subject, template });',
  ],
  invalid: [
    // sendUserEmail()
    { code: 'await emailDeferred({ to: [to], connection, model, template: template.template, subject: template.subject, ...(template.attachments?.length ? { attachements: template.attachments } : {}) });', errors },
    // EmailInvitationMailer.compose()
    { code: 'const mail = { to: [mail.to], connection, subject: options.subject, ...(options.template ? { template: options.template } : { text }) };', errors },
    // email-send
    { code: 'const email: IEmail = { from: options.from, to, template: options.template, subject: options.subject, text: options.content };', errors },
  ],
});
