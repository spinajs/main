import { InvalidArgument } from '@spinajs/exceptions';

import type { GraphClient } from '../client.js';
import { graphId } from '../ids.js';
import { GRAPH_SCOPES } from '../scopes.js';
import { checkedBody } from './mail.js';
import type { MailBody } from './mail.js';

export interface ChatMessage {
  readonly id: string;
  readonly webUrl?: string | null;
  readonly createdDateTime?: string;
}

/** Below what Teams documents today (about 100 KB, mentions and reactions included). */
const MESSAGE_MAX = 28 * 1024;

function checkedMessage(body: MailBody): MailBody {
  const checked = checkedBody(body);
  if (checked.content.length === 0 || Buffer.byteLength(checked.content, 'utf8') > MESSAGE_MAX) throw new InvalidArgument('msgraph: a Teams message needs 1 byte to 28 KB of content');
  return checked;
}

export class GraphTeams {
  constructor(protected readonly c: GraphClient) {}

  public async channelMessage(teamId: string, channelId: string, body: MailBody): Promise<ChatMessage> {
    return this.c.json<ChatMessage>({ method: 'POST', path: `/teams/${graphId(teamId, 'teamId')}/channels/${graphId(channelId, 'channelId')}/messages`, scopes: GRAPH_SCOPES.channelMessage, json: { body: checkedMessage(body) } });
  }

  public async chatMessage(chatId: string, body: MailBody): Promise<ChatMessage> {
    return this.c.json<ChatMessage>({ method: 'POST', path: `/chats/${graphId(chatId, 'chatId')}/messages`, scopes: GRAPH_SCOPES.chatMessage, json: { body: checkedMessage(body) } });
  }
}
