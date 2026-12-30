import { QueueEvent, Event } from '@spinajs/queue';
import { DateTime } from 'luxon';
import { IEmail, IEmailTemplate } from '../interfaces.js';
import { hasSecrets } from '../redact.js';

@Event()
export class EmailSent extends QueueEvent {
  public Connection?: string;

  public From: string;

  public To: string[];

  /**
   * Email template eg. pug file or mustashe
   */
  public Template?: string | IEmailTemplate;

  /**
   * Data model used in template
   */
  public Model?: any;

  public Subject: string;

  /**
   * text content if template is not provided
   */
  public Content?: string;

  public SentAt: DateTime;

  /** The argument is optional: `consume()` builds a delivered event without it and then hydrates it. */
  constructor(email?: IEmail) {
    super();

    if (email) {
      this.Connection = email.connection;
      this.From = email.from ?? '';
      this.To = email.to;
      this.Template = email.template;
      this.Subject = email.subject;

      // The event goes on the queue, so the secret values a model or text carries must not ride along (SR-09).
      if (!hasSecrets(email)) {
        this.Model = email.model;
        this.Content = email.text;
      }

      this.SentAt = DateTime.now();
    }
  }

  public hydrate(payload: unknown) {
    super.hydrate(payload);

    // a message that travelled as JSON brings an ISO string
    const sentAt: unknown = this.SentAt;
    if (typeof sentAt === 'string') {
      this.SentAt = DateTime.fromISO(sentAt);
    }
  }
}
