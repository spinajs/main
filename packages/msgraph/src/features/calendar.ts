import { InvalidArgument } from '@spinajs/exceptions';

import type { GraphClient, GraphPage } from '../client.js';
import { GRAPH_SCOPES } from '../scopes.js';
import { checkedAddresses, checkedBody } from './mail.js';
import type { MailBody } from './mail.js';

const VIEW = '/me/calendarView';
/** Graph documents the view of the default calendar under this path too, so a next link may carry it. */
const VIEW_ALIAS = '/me/calendar/calendarView';
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?$/;

export interface EventTime {
  /** Wall-clock time in `timeZone`, without an offset: '2026-12-21T10:00:00'. */
  readonly dateTime: string;
  /** A Windows or IANA name that Graph supports: 'Central European Standard Time', 'Europe/Warsaw', 'UTC'. */
  readonly timeZone: string;
}

export interface NewEvent {
  readonly subject: string;
  readonly start: EventTime;
  readonly end: EventTime;
  readonly body?: MailBody;
  readonly location?: string;
  readonly attendees?: readonly string[];
}

export interface CalendarEvent {
  readonly id: string;
  readonly subject?: string;
  readonly start?: EventTime;
  readonly end?: EventTime;
  readonly webLink?: string;
}

/** An offset could contradict `timeZone`, and Graph does not document which of the two wins. */
function checkTime(time: EventTime): void {
  if (typeof time?.dateTime !== 'string' || !LOCAL_TIME.test(time.dateTime) || Number.isNaN(Date.parse(`${time.dateTime}Z`))) {
    throw new InvalidArgument('msgraph: an event time needs a local dateTime such as 2026-12-21T10:00:00, without Z or an offset');
  }
  if (typeof time.timeZone !== 'string' || time.timeZone.trim() === '') throw new InvalidArgument('msgraph: an event time needs a timeZone');
}

export class GraphCalendar {
  constructor(protected readonly c: GraphClient) {}

  public async view(start: Date, end: Date, page: { top?: number; next?: string } = {}): Promise<GraphPage<CalendarEvent>> {
    if (!(start instanceof Date) || !(end instanceof Date) || !(end.getTime() > start.getTime())) throw new InvalidArgument('msgraph: the calendar view needs start before end');
    const res = await this.c.json<{ value: CalendarEvent[]; '@odata.nextLink'?: string }>(
      page.next
        ? { method: 'GET', path: this.viewLink(page.next), scopes: GRAPH_SCOPES.calendarRead }
        : {
            method: 'GET',
            path: VIEW,
            scopes: GRAPH_SCOPES.calendarRead,
            query: { startDateTime: start.toISOString(), endDateTime: end.toISOString(), ...(page.top ? { $top: String(Math.min(Math.max(Math.trunc(page.top), 1), 999)) } : {}) },
          },
    );
    return { items: res.value, next: res['@odata.nextLink'] ?? null };
  }

  public async create(e: NewEvent): Promise<CalendarEvent> {
    checkTime(e.start);
    checkTime(e.end);
    if (e.attendees) checkedAddresses(e.attendees, 0);
    const body = e.body ? checkedBody(e.body) : undefined;
    return this.c.json<CalendarEvent>({
      method: 'POST',
      path: '/me/events',
      scopes: GRAPH_SCOPES.calendarWrite,
      json: {
        subject: e.subject,
        start: e.start,
        end: e.end,
        ...(body ? { body } : {}),
        ...(e.location ? { location: { displayName: e.location } } : {}),
        ...(e.attendees ? { attendees: e.attendees.map((address) => ({ emailAddress: { address }, type: 'required' })) } : {}),
      },
    });
  }

  protected viewLink(next: string): string {
    try {
      return this.c.nextLink(next, VIEW);
    } catch {
      return this.c.nextLink(next, VIEW_ALIAS);
    }
  }
}
