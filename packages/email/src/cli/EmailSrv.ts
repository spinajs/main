import { CliCommand, Command } from '@spinajs/cli';
import { Autoinject, LazyInject } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { Logger, Log } from '@spinajs/log-common';
import { QueueService } from '@spinajs/queue';
import { EmailSend, EmailService } from './../index.js';

@Command({
  nameAndArgs: 'email-server',
  description: 'Starts email server ( processing emails sent to email queue )',
  // In this order: the senders of EmailService look up email.templateFs.
  dependencies: [fsService, EmailService],
})
export class EmailServer extends CliCommand {
  @Logger('email')
  protected Log: Log;

  @LazyInject()
  protected EmailService: EmailService;

  @Autoinject()
  protected Queue: QueueService;

  public async execute(): Promise<void> {
    await this.EmailService.processDeferredEmails();

    // processDeferredEmails() returns once subscribed and @spinajs/cli exits the process when execute() resolves
    await new Promise<void>((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });

    await this.Queue.stopConsuming(EmailSend);
  }
}
