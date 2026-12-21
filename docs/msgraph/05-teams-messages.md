# Teams messages

`GraphClient.teams` posts a message to a Microsoft Teams channel or chat as the user. It sends through the client, so its token, retry, size and error rules apply ([Graph client and throttling](01-client-and-throttling.md)).

| Call | Graph request | Delegated scope |
| --- | --- | --- |
| `teams.channelMessage(teamId, channelId, body)` | `POST /teams/{teamId}/channels/{channelId}/messages` | `ChannelMessage.Send` |
| `teams.chatMessage(chatId, body)` | `POST /chats/{chatId}/messages` | `ChatMessage.Send` |

A user who has not granted the scope gets `ConsentRequired` (409) before anything is sent. Graph offers both calls for work and school accounts only.

## Posting a message

```ts sample
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';
import { MsGraph } from '@spinajs/msgraph';
import type { ChatMessage } from '@spinajs/msgraph';

export async function announceRelease(identity: IdentityRef, teamId: string, channelId: string): Promise<ChatMessage> {
  const graph = (await DI.resolve(MsGraph)).forUser(identity, { action: 'teams.message.send' });
  return graph.teams.channelMessage(teamId, channelId, { contentType: 'html', content: '<b>Version 4</b> is out.' });
}
```

```ts sample
import type { GraphClient } from '@spinajs/msgraph';

export async function remind(graph: GraphClient, chatId: string, text: string): Promise<string> {
  return (await graph.teams.chatMessage(chatId, { contentType: 'text', content: text })).id;
}
```

- Both resolve to the created message: its `id`, `createdDateTime` and `webUrl`, the link to a channel message. A chat message has no link: Graph answers `webUrl: null`.
- The message appears under the user's name, in the channels and chats that user may post to.
- A channel message starts a new conversation. Replies, mentions and attachments are not supported.
- Microsoft's terms of use forbid using Teams as a log file: send only messages that people will read.

## The body

- `contentType` is `'text'` or `'html'`, and `content` a string. Anything else is `InvalidArgument`, never a default: HTML sent as text shows its tags, and text sent as HTML loses what looks like a tag.
- HTML goes out as given: escape user input you put into it, or send it as `'text'`.
- `content` holds 1 byte to 28 KB (28 672 bytes), counted in UTF-8, with the HTML tags. An empty or longer one is `InvalidArgument` before anything is sent.

## The ids

Pass ids as Graph writes them, not percent-encoded: the package encodes them.

| Id | Form |
| --- | --- |
| team | `fbe2bf47-16c8-47cf-b4a5-4b9b187c508b` |
| channel | `19:4a95f7d8db4c4e7fae857bcebe0623e6@thread.tacv2` |
| group or meeting chat | `19:2da4c29f6d7041eca70b638b43d45437@thread.v2` |
| one-to-one chat | `19:<user id>_<user id>@unq.gbl.spaces` |

An id with any other character (`/`, `\`, `%`, `?`, `#`, a space), `.` or `..` is `InvalidArgument` before anything is sent, so an id cannot address another Graph resource. Whether the team, channel or chat exists, and whether the user may post there, Graph decides.

## When a post fails

Both calls are `POST` requests, so the client does not send them again when Graph may have posted the message already:

| What happened | The client | Was the message posted? |
| --- | --- | --- |
| 429 | waits and sends again, up to `msgraph.retry.maxAttempts`; then `GraphThrottled` (503, `graph_throttled`) | No: Graph refused every attempt |
| 401 | sends once more with a fresh token; then `ConsentRequired` (409) | No |
| 500, 502, 503 or 504 | sends once; `GraphError` (502, `graph_error`, `graph_status` the status of Graph) | Unknown |
| no answer within `msgraph.timeoutMs` | sends once; `GraphError` (502, `graph_code: 'timeout'`) | Unknown |
| the connection cannot be made or breaks | sends once; `GraphError` (502, `graph_code: 'connectionFailed'`) | Unknown |
| the message was posted, but the answer cannot be read | fails with `UnexpectedServerError` (500, not JSON) or `GraphTooLarge` (413, over the size cap) | Yes |

Where the outcome is unknown, look in the channel or chat before posting again. In a queue job, let only `GraphThrottled` lead to an automatic retry.
