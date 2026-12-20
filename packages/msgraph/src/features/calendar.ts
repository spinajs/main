import { InvalidArgument } from '@spinajs/exceptions';

import type { GraphClient, GraphPage } from '../client.js';
import { pageSize } from '../paging.js';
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
function checkedTime(time: EventTime): EventTime {
  if (typeof time?.dateTime !== 'string' || !LOCAL_TIME.test(time.dateTime) || !isOnCalendar(time.dateTime)) {
    throw new InvalidArgument('msgraph: an event time needs a local dateTime such as 2026-12-21T10:00:00, without Z or an offset');
  }
  if (typeof time.timeZone !== 'string' || time.timeZone.trim() === '') throw new InvalidArgument('msgraph: an event time needs a timeZone');
  return { dateTime: time.dateTime, timeZone: time.timeZone };
}

/** Date.parse rolls 02-30 and 24:00 over into the next day, so the minutes are compared. */
function isOnCalendar(dateTime: string): boolean {
  const at = Date.parse(`${dateTime}Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 16) === dateTime.slice(0, 16);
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
            query: { startDateTime: start.toISOString(), endDateTime: end.toISOString(), ...(page.top ? { $top: pageSize(page.top) } : {}) },
          },
    );
    return { items: res.value, next: res['@odata.nextLink'] ?? null };
  }

  public async create(e: NewEvent): Promise<CalendarEvent> {
    const start = checkedTime(e.start);
    const end = checkedTime(e.end);
    const attendees = e.attendees ?? null;
    if (attendees !== null) checkedAddresses(attendees, 0);
    const body = e.body ? checkedBody(e.body) : undefined;
    return this.c.json<CalendarEvent>({
      method: 'POST',
      path: '/me/events',
      scopes: GRAPH_SCOPES.calendarWrite,
      json: {
        subject: e.subject,
        start,
        end,
        ...(body ? { body } : {}),
        ...(e.location ? { location: { displayName: e.location } } : {}),
        ...(attendees !== null ? { attendees: attendees.map((address) => ({ emailAddress: { address }, type: 'required' })) } : {}),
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
