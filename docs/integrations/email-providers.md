# Send email through Resend, Postmark or SendGrid

Write one `EmailSender` per provider and name it in `email.connections`. The rest of `@spinajs/email` stays as it is: `EmailService.send()`, templates, attachments read as the caller, recipient redirect outside production, deferred sending through the queue and secret redaction.

## When to use

- You send mail through a provider's HTTP API instead of SMTP.
- You want the provider's SDK (its error types, retries, typed payload) rather than a hand-written `fetch`.

## What you need

- Packages: `@spinajs/email`, `@spinajs/templates` with a template engine package, and the SDK of your provider: `resend`, `postmark` or `@sendgrid/mail`.
- A connection per provider in `email.connections`. `service` is the class name; `options` holds the API key:

  ```ts
  export default {
    email: {
      connections: [
        { name: 'transactional', service: 'ResendEmailSender', options: { apiKey: process.env.RESEND_API_KEY }, defaults: { mailFrom: 'App <noreply@example.com>' } },
      ],
    },
  };
  ```

## Steps

1. A base class that does what every API sender needs: the sender address, the HTML rendered from `template` and `model` (over the connection's `templates.defaults`, as the SMTP transport renders it), and the attachments as base64.

   ```ts sample title="src/email/api-sender.ts"
   import { readFile } from 'node:fs/promises';
   import { Autoinject } from '@spinajs/di';
   import { attachmentFile, EmailConnectionOptions, EmailSender, IEmail } from '@spinajs/email';
   import { InvalidArgument, IOFail } from '@spinajs/exceptions';
   import { getFs } from '@spinajs/fs';
   import { Templates } from '@spinajs/templates';

   export interface ApiAttachment {
     name: string;
     cid?: string;
     base64: string;
   }

   export type MailBody = { html: string; text?: string } | { html?: undefined; text: string };

   export abstract class ApiEmailSender extends EmailSender {
     @Autoinject(Templates)
     protected Templates: Templates;

     constructor(public Options: EmailConnectionOptions) {
       super();
     }

     protected get ApiKey(): string {
       return (this.Options.options as { apiKey: string }).apiKey;
     }

     protected from(email: IEmail): string {
       const from = email.from ?? this.Options.defaults?.mailFrom;
       if (!from) {
         throw new InvalidArgument(`Email connection ${this.Options.name} has no sender address`);
       }
       return from;
     }

     protected async body(email: IEmail): Promise<MailBody> {
       if (!email.template) {
         if (email.text === undefined) {
           throw new InvalidArgument(`Email ${email.subject} has neither a template nor text`);
         }
         return { text: email.text };
       }
       const templateFs = typeof email.template === 'string' ? this.defaultTemplateFs : getFs(email.template.fs);
       if (!templateFs) {
         throw new IOFail(`No filesystem to load the template of ${email.subject} from`);
       }
       const file = await templateFs.download(typeof email.template === 'string' ? email.template : email.template.file);
       const html = await this.Templates.render(file, { ...this.Options.templates?.defaults, ...email.model }, email.lang, email.redact ? { redact: email.redact } : undefined);
       return { html, text: email.text };
     }

     protected attachments(email: IEmail): Promise<ApiAttachment[]> {
       return Promise.all(
         (email.attachements ?? []).map(async (a) => ({
           name: a.name,
           cid: a.cid,
           base64: (await readFile(await attachmentFile(a, this.DefaultFileProvider))).toString('base64'),
         })),
       );
     }
   }
   ```

2. The sender of your provider. Each one maps the mail to the SDK's payload and throws on failure. It keeps only the provider's message: the SDK's error object can carry the payload it sent.

   ```ts sample title="src/email/resend.ts"
   import { Injectable, NewInstance } from '@spinajs/di';
   import { EmailSender, IEmail } from '@spinajs/email';
   import { redactError } from '@spinajs/util';
   import { IOFail } from '@spinajs/exceptions';
   import { Resend } from 'resend';
   import { ApiEmailSender } from './api-sender.js';

   @Injectable(EmailSender)
   @NewInstance()
   export class ResendEmailSender extends ApiEmailSender {
     public async send(email: IEmail): Promise<void> {
       const body = await this.body(email);
       const attachments = await this.attachments(email);
       // Resend answers errors in the result instead of throwing them.
       const { error } = await new Resend(this.ApiKey).emails.send({
         ...body,
         from: this.from(email),
         to: email.to,
         cc: email.cc,
         bcc: email.bcc,
         replyTo: email.replyTo,
         subject: email.subject,
         attachments: attachments.map((a) => ({ filename: a.name, content: a.base64, contentId: a.cid })),
       });
       if (error) {
         throw redactError(new IOFail(`Resend refused the mail: ${error.message}`), email.redact);
       }
     }
   }
   ```

   ```ts sample title="src/email/postmark.ts"
   import { Injectable, NewInstance } from '@spinajs/di';
   import { EmailSender, IEmail } from '@spinajs/email';
   import { redactError } from '@spinajs/util';
   import { IOFail } from '@spinajs/exceptions';
   import { ServerClient } from 'postmark';
   import { ApiEmailSender } from './api-sender.js';

   @Injectable(EmailSender)
   @NewInstance()
   export class PostmarkEmailSender extends ApiEmailSender {
     public async send(email: IEmail): Promise<void> {
       const { html, text } = await this.body(email);
       const attachments = await this.attachments(email);
       try {
         await new ServerClient(this.ApiKey).sendEmail({
           From: this.from(email),
           To: email.to.join(','),
           Cc: email.cc?.join(','),
           Bcc: email.bcc?.join(','),
           ReplyTo: email.replyTo,
           Subject: email.subject,
           HtmlBody: html,
           TextBody: text,
           Tag: email.tag,
           Attachments: attachments.map((a) => ({ Name: a.name, Content: a.base64, ContentType: 'application/octet-stream', ContentID: a.cid ?? null })),
         });
       } catch (err) {
         throw redactError(new IOFail(`Postmark refused the mail: ${(err as Error).message}`), email.redact);
       }
     }
   }
   ```

   ```ts sample title="src/email/sendgrid.ts"
   import { Injectable, NewInstance } from '@spinajs/di';
   import { EmailSender, IEmail } from '@spinajs/email';
   import { redactError } from '@spinajs/util';
   import { IOFail } from '@spinajs/exceptions';
   import { MailService } from '@sendgrid/mail';
   import { ApiEmailSender } from './api-sender.js';

   @Injectable(EmailSender)
   @NewInstance()
   export class SendGridEmailSender extends ApiEmailSender {
     public async send(email: IEmail): Promise<void> {
       // One client per connection: the package's default export is a shared singleton holding one API key.
       const client = new MailService();
       client.setApiKey(this.ApiKey);
       const body = await this.body(email);
       const attachments = await this.attachments(email);
       try {
         await client.send({
           ...body,
           from: this.from(email),
           to: email.to,
           cc: email.cc,
           bcc: email.bcc,
           replyTo: email.replyTo,
           subject: email.subject,
           attachments: attachments.map((a) => ({ filename: a.name, content: a.base64, contentId: a.cid, disposition: a.cid ? 'inline' : 'attachment' })),
         });
       } catch (err) {
         throw redactError(new IOFail(`SendGrid refused the mail: ${(err as Error).message}`), email.redact);
       }
     }
   }
   ```

3. Import the sender module in the app entry before `EmailService` is first resolved, and send as usual:

   ```ts
   await emails.send({ connection: 'transactional', to: ['ada@example.com'], subject: 'Welcome', template: 'welcome.pug', model: { name: 'Ada' } });
   ```

## How it works

- `EmailService` builds one sender per `email.connections` entry, choosing the registered `EmailSender` whose class name equals `service`, and passes the entry to its constructor. `@NewInstance()` keeps two connections of one provider apart.
- The service reads attachments as the caller before `send()`; `attachmentFile()` returns that local file.
- `sendDeferred()` queues the mail and a queue worker calls the same `send()`; a thrown error makes the queue retry it.

## Variations

- **Provider templates.** Pass `templateId` and `model` to the provider's own template API (Postmark `sendEmailWithTemplate`, SendGrid `templateId` with `dynamicTemplateData`) instead of rendering locally.
- **Two providers.** Add two connections, eg. `transactional` on Postmark and `newsletter` on SendGrid, and pick one with `connection` per mail.
- **Development.** Keep a `BlackHoleEmailSender` connection, or `redirectTo` on the provider connection, outside production.

## Pitfalls

- **Errors can echo the mail.** A provider's error object may hold the payload it was sent (recipients, the rendered body). Throw a new error with the provider's message only, never the SDK's error itself. `EmailService` also passes every sender error through `redactError(err, email.redact)`; the senders above do it once more, which is harmless.
- **Postmark wants comma-separated recipients.** `To`, `Cc` and `Bcc` are strings, not arrays.
- **Do not configure SendGrid's default export.** `setApiKey` on it changes the key for every user of the package in the process.

## See also

- [Transports](../email/02-transports.md): the `EmailSender` contract.
- [Email service](../email/03-email-service.md) and [deferred sending](../email/04-deferred-sending.md).
- [Integrations](README.md).
