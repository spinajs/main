import { CliCommand, Command, Option } from '@spinajs/cli';
import { LazyInject } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import * as fs from 'fs';
import { Logger, Log } from '@spinajs/log-common';
import { EmailService, IEmail } from './../index.js';

interface EmailOptions {
  connection: string;
  from: string;
  to: string;
  template?: string;
  model?: string;
  subject: string;
  content?: string;
  deferred?: boolean;
  scheduleCron?: string;
  scheduleDelay?: number;
  scheduleRepeat?: number;
}

@Command({
  nameAndArgs: 'email-send',
  description: 'Sends email, mainly for testing purpose or scheduled tasks',
  // In this order: the senders of EmailService look up email.templateFs.
  dependencies: [fsService, EmailService],
})
@Option('-c, --connection [connection]', true, 'name of connection')
@Option('-f, --from [from]', true, 'from email')
@Option('-t, --to [to]', true, 'receipients, can be many ( comma separated )')
@Option('-e, --template [template]', false, 'template name')
@Option('-m, --model [model]', false, 'path to model data for template, in json format')
@Option('-s, --subject [model]', true, 'subject')
@Option('-ct, --content [content]', false, 'text content if template is not provided')
@Option('-sd, --schedule-delay [delay]', false, 'email delay in milliseconds', undefined, Number)
@Option('-sc, --schedule-cron [cron]', false, 'send email with cron schedule')
@Option('-sr, --schedule-repeat [count]', false, 'How many times to send', undefined, Number)
@Option('-df, --deferred', false, 'send email deferred ( send using queue & email srv')
export class SendEmailCommand extends CliCommand {
  @Logger('email')
  protected Log: Log;

  @LazyInject()
  protected EmailSrv: EmailService;

  public async execute(options: EmailOptions): Promise<void> {
    this.Log.trace({ options }, 'Sending email with options options: ${options}');

    try {
      let model = {};

      if (options.model && fs.existsSync(options.model)) {
        this.Log.trace({ modelFile: options.model }, 'Found model file at ${modelFile}, trying to load model data ... ');

        const mText = fs.readFileSync(options.model, { encoding: 'utf-8' });
        model = JSON.parse(mText);
      }

      const email: IEmail = {
        from: options.from,
        to: options.to.split(','),
        connection: options.connection,
        template: options.template,
        model: model,
        subject: options.subject,
        text: options.content,
        schedule: {
          cron: options.scheduleCron,
          delay: options.scheduleDelay,
          repeat: options.scheduleRepeat,
        },
      };

      if (options.deferred) {
        await this.EmailSrv.sendDeferred(email);
      } else {
        await this.EmailSrv.send(email);
      }

      this.Log.success({ to: options.to, from: options.from, subject: options.subject }, 'Email send succesyfully to: ${to}, from: ${from}, subject: ${subject}');
    } catch (err) {
      this.Log.error({ error: err }, 'Cannot send email');
      throw err;
    }
  }
}
