# Mail and calendar

`GraphClient.mail` sends mail as the user, and `GraphClient.calendar` reads and creates events in the user's default calendar. Both send through the client, so its token, retry, size and error rules apply ([Graph client and throttling](01-client-and-throttling.md)).

| Call | Graph request | Delegated scope |
| --- | --- | --- |
| `mail.send(mail)` | `POST /me/sendMail` | `Mail.Send` |
| `calendar.view(start, end, page?)` | `GET /me/calendarView` | `Calendars.ReadBasic` |
| `calendar.create(event)` | `POST /me/events` | `Calendars.ReadWrite` |

A user who has not granted the scope gets `ConsentRequired` (409) before anything is sent.

## Sending mail

```ts sample
import type { IdentityRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';
import { MsGraph } from '@spinajs/msgraph';

export async function sendOffer(identity: IdentityRef, to: string): Promise<void> {
  const graph = (await DI.resolve(MsGraph)).forUser(identity, { action: 'mail.send' });
  await graph.mail.send({
    to: [to],
    cc: ['sales@contoso.com'],
    subject: 'Your offer',
    body: { contentType: 'html', content: '<p>The offer is ready.</p>' },
  });
}
```

- `subject` is required. `to` needs at least one address; `to`, `cc` and `bcc` together hold at most 100. Each address gets a loose check only (one `@`, no spaces or angle brackets); Exchange decides whether it exists.
- `body.contentType` is `'text'` or `'html'`, and `content` a string. Anything else is `InvalidArgument`, never a default. HTML goes out as given: escape user input you put into it.
- `saveToSentItems` defaults to `true`.
- `send()` resolves when Graph accepted the mail (202). That is not yet delivery: Exchange may still refuse it, and the user then finds a non-delivery report in their mailbox.

## Reading the calendar

`view(start, end)` answers the occurrences, exceptions and single events between two instants, as a `GraphPage`: `items` and `next`, `null` on the last page.

```ts sample
import type { CalendarEvent, GraphClient } from '@spinajs/msgraph';

export async function eventsBetween(graph: GraphClient, start: Date, end: Date): Promise<CalendarEvent[]> {
  const events: CalendarEvent[] = [];
  let next: string | undefined;
  do {
    const page = await graph.calendar.view(start, end, next !== undefined ? { next } : { top: 50 });
    events.push(...page.items);
    next = page.next ?? undefined;
  } while (next !== undefined);
  return events;
}
```

- `start` must lie before `end`, else `InvalidArgument`. Both are sent as UTC instants.
- The `start` and `end` of an event come back in UTC (`timeZone: 'UTC'`), whatever zone the event was created in. Convert them for display.
- `top` is the page size. Without it, or with `0`, Graph uses its own page size; any other value is cut to a whole number and held between 1 and 999.
- `next` is accepted only for the view of the signed-in user's default calendar (`/me/calendarView` or `/me/calendar/calendarView`): a link to mail, files, another of their calendars or another user's calendar is `InvalidArgument`. It carries its own time range and page size, so `start`, `end` and `top` do not change what a `next` page holds.

## Creating an event

```ts sample
import type { CalendarEvent, GraphClient } from '@spinajs/msgraph';

export async function planReview(graph: GraphClient, attendee: string): Promise<CalendarEvent> {
  return graph.calendar.create({
    subject: 'Review',
    start: { dateTime: '2026-12-21T10:00:00', timeZone: 'Europe/Warsaw' },
    end: { dateTime: '2026-12-21T11:00:00', timeZone: 'Europe/Warsaw' },
    location: 'Room 1',
    attendees: [attendee],
  });
}
```

- `dateTime` is the wall-clock time in `timeZone`. A `dateTime` with `Z` or an offset, without both a date and a time, or with a day or an hour that does not exist (`2026-02-30`, `24:00`), and an empty `timeZone` are `InvalidArgument` before anything is sent. To pass a `Date`, use its UTC form without the `Z` together with `timeZone: 'UTC'`.
- `timeZone` is a Windows name (`Central European Standard Time`) or one of the IANA names Graph lists (`Europe/Warsaw`). See [dateTimeTimeZone](https://learn.microsoft.com/en-us/graph/api/resources/datetimetimezone).
- The package checks neither the zone name nor that `end` lies after `start`: Graph decides.
- `attendees` holds up to 100 addresses, all added as required. Exchange sends each of them an invitation; this cannot be turned off.
- `body` follows the rules of a mail body.

## When a send fails

`sendMail` and `events` are `POST` requests, so the client does not send them again when Graph may have done the work already:

| What happened | The client | Did the mail or the invitations go out? |
| --- | --- | --- |
| 429 | waits and sends again, up to `msgraph.retry.maxAttempts`; then `GraphThrottled` (503, `graph_throttled`) | No: Graph refused every attempt |
| 401 | sends once more with a fresh token; then `ConsentRequired` (409) | No |
| 500, 502, 503 or 504 | sends once; `GraphError` (502, `graph_error`, `graph_status` the status of Graph) | Unknown |
| no answer within `msgraph.timeoutMs` | sends once; `GraphError` (502, `graph_code: 'timeout'`) | Unknown |
| the connection cannot be made or breaks | sends once; `GraphError` (502, `graph_code: 'connectionFailed'`) | Unknown |
| the event was created, but the answer cannot be read | `create()` fails with `UnexpectedServerError` (500, not JSON) or `GraphTooLarge` (413, over the size cap) | The event exists and its invitations are sent |

Where the outcome is unknown, look in Sent Items before sending the mail again, and in the calendar before creating the event again. A second send reaches the recipients twice, and a second event invites the attendees twice. A mail sent with `saveToSentItems: false` leaves nothing to look at.

In a queue job, let only `GraphThrottled` lead to an automatic retry.
