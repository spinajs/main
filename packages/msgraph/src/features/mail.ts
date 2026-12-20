import { InvalidArgument } from '@spinajs/exceptions';

import type { GraphClient } from '../client.js';
import { GRAPH_SCOPES } from '../scopes.js';

export interface MailBody {
  readonly contentType: 'text' | 'html';
  readonly content: string;
}

export interface OutgoingMail {
  readonly to: readonly string[];
  readonly cc?: readonly string[];
  readonly bcc?: readonly string[];
  readonly subject: string;
  readonly body: MailBody;
  /** Default true. */
  readonly saveToSentItems?: boolean;
}

const RECIPIENTS_MAX = 100;
// Deliberately loose: Exchange validates the address; this stops obvious garbage before a Graph call.
const ADDRESS = /^[^\s@<>]{1,64}@[^\s@<>]{1,255}$/;

const recipients = (list: readonly string[] | undefined) => (list ?? []).map((address) => ({ emailAddress: { address } }));

/** Checked here and not only in the route schema: jobs and other services call the feature directly. */
export function checkedBody(body: MailBody): MailBody {
  if ((body?.contentType !== 'text' && body?.contentType !== 'html') || typeof body.content !== 'string') throw new InvalidArgument("msgraph: a body needs contentType 'text' or 'html' and a string content");
  return { contentType: body.contentType, content: body.content };
}

export function checkedAddresses(all: readonly string[], min = 1): void {
  if (!Array.isArray(all) || all.length < min || all.length > RECIPIENTS_MAX || !all.every((a) => typeof a === 'string' && ADDRESS.test(a))) {
    throw new InvalidArgument(`msgraph: ${min} to ${RECIPIENTS_MAX} valid addresses are needed`);
  }
}

export class GraphMail {
  constructor(protected readonly c: GraphClient) {}

  public async send(m: OutgoingMail): Promise<void> {
    const lists = [m.to, m.cc ?? [], m.bcc ?? []];
    if (!lists.every((list) => Array.isArray(list))) throw new InvalidArgument('msgraph: to, cc and bcc are arrays of addresses');
    if (m.to.length === 0) throw new InvalidArgument('msgraph: a mail needs at least one recipient in to');
    checkedAddresses(lists.flat());
    if (typeof m.subject !== 'string') throw new InvalidArgument('msgraph: a mail needs a subject');
    await this.c.send({
      method: 'POST',
      path: '/me/sendMail',
      scopes: GRAPH_SCOPES.mailSend,
      json: {
        message: { subject: m.subject, body: checkedBody(m.body), toRecipients: recipients(m.to), ccRecipients: recipients(m.cc), bccRecipients: recipients(m.bcc) },
        saveToSentItems: m.saveToSentItems ?? true,
      },
    });
  }
}
