import { expect } from 'chai';
import 'mocha';

import { GraphClient } from '../src/index.js';
import type { NewEvent, OutgoingMail } from '../src/index.js';
import { FakeGraphTokenSource, FakeGraphTransport } from '../src/testing/index.js';

const BASE = 'https://graph.microsoft.com/v1.0';

async function rejection(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a rejection');
}

describe('msgraph: mail and calendar', () => {
  it('sends mail as the user with Mail.Send', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/me/sendMail`, () => ({ status: 202 }));
    const tokens = new FakeGraphTokenSource();
    await new GraphClient({ transport: t, tokens }).mail.send({ to: ['a@contoso.com'], cc: ['b@contoso.com'], subject: 'Hi', body: { contentType: 'text', content: 'Hello' } });
    expect(t.jsonOf(0)).to.deep.eq({
      message: { subject: 'Hi', body: { contentType: 'text', content: 'Hello' }, toRecipients: [{ emailAddress: { address: 'a@contoso.com' } }], ccRecipients: [{ emailAddress: { address: 'b@contoso.com' } }], bccRecipients: [] },
      saveToSentItems: true,
    });
    expect(tokens.asked).to.deep.eq([['Mail.Send']]);
  });

  it('refuses no recipients, more than 100, and a malformed address', async () => {
    const mail = new GraphClient({ transport: new FakeGraphTransport(), tokens: new FakeGraphTokenSource() }).mail;
    for (const to of [[], Array.from({ length: 101 }, (_, i) => `u${i}@contoso.com`), ['not-an-address']]) {
      expect((await rejection(mail.send({ to, subject: 's', body: { contentType: 'text', content: 'c' } }))).name).to.eq('InvalidArgument');
    }
  });

  it('refuses a body that is not text or html in the service itself, for mail and for events', async () => {
    const t = new FakeGraphTransport();
    const c = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() });
    // Untyped input, as a caller outside the HTTP routes may pass it.
    const mail: OutgoingMail = JSON.parse('{"to":["a@contoso.com"],"subject":"s","body":{"contentType":"rtf","content":"c"}}');
    const event: NewEvent = JSON.parse('{"subject":"s","start":{"dateTime":"2026-12-21T10:00:00","timeZone":"UTC"},"end":{"dateTime":"2026-12-21T11:00:00","timeZone":"UTC"},"body":{"contentType":"html","content":5}}');
    expect((await rejection(c.mail.send(mail))).name).to.eq('InvalidArgument');
    expect((await rejection(c.calendar.create(event))).name).to.eq('InvalidArgument');
    expect(t.requests).to.have.length(0);
  });

  it('reads the calendar view between two instants with Calendars.ReadBasic', async () => {
    const t = new FakeGraphTransport().on('GET', `${BASE}/me/calendarView`, () => ({ json: { value: [{ id: 'e1', subject: 'Standup' }] } }));
    const tokens = new FakeGraphTokenSource();
    const page = await new GraphClient({ transport: t, tokens }).calendar.view(new Date('2026-12-21T00:00:00Z'), new Date('2026-12-22T00:00:00Z'));
    expect(page.items[0].id).to.eq('e1');
    const q = new URL(t.requests[0].url).searchParams;
    expect(q.get('startDateTime')).to.eq('2026-12-21T00:00:00.000Z');
    expect(q.get('endDateTime')).to.eq('2026-12-22T00:00:00.000Z');
    expect(tokens.asked).to.deep.eq([['Calendars.ReadBasic']]);
  });

  it('holds top between 1 and 999 and leaves the page size to Graph without it or with 0', async () => {
    const t = new FakeGraphTransport().on('GET', `${BASE}/me/calendarView`, () => ({ json: { value: [] } }));
    const cal = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).calendar;
    const tops = [undefined, 0, 0.5, 1, 2.7, -5, 999, 1000];
    for (const top of tops) await cal.view(new Date('2026-12-21T00:00:00Z'), new Date('2026-12-22T00:00:00Z'), { top });
    expect(t.requests.map((r) => new URL(r.url).searchParams.get('$top'))).to.deep.eq([null, null, '1', '1', '2', '1', '999', '999']);
  });

  it('follows a next link of the calendar view only', async () => {
    const t = new FakeGraphTransport().on('GET', `${BASE}/me/calendarView`, () => ({ json: { value: [{ id: 'e9' }] } }));
    const cal = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).calendar;
    const from = new Date('2026-12-21T00:00:00Z');
    const to = new Date('2026-12-22T00:00:00Z');
    const next = `${BASE}/me/calendarView?startDateTime=2026-12-21T00:00:00.000Z&endDateTime=2026-12-22T00:00:00.000Z&$skip=10`;
    expect((await cal.view(from, to, { next })).items[0].id).to.eq('e9');
    expect(t.requests[0].url).to.eq(next);
    expect((await rejection(cal.view(from, to, { next: `${BASE}/me/messages?$top=50` }))).name).to.eq('InvalidArgument');
    expect((await rejection(cal.view(from, to, { next: `${BASE}/users/someone@contoso.com/calendarView?$skip=10` }))).name).to.eq('InvalidArgument');
    expect(t.requests).to.have.length(1);
  });

  it('creates an event with attendees with Calendars.ReadWrite', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/me/events`, () => ({ status: 201, json: { id: 'e2' } }));
    const tokens = new FakeGraphTokenSource();
    const time = (h: number) => ({ dateTime: `2026-12-21T${h}:00:00`, timeZone: 'Europe/Warsaw' });
    await new GraphClient({ transport: t, tokens }).calendar.create({ subject: 'Review', start: time(10), end: time(11), attendees: ['a@contoso.com'], location: 'Room 1' });
    expect(t.jsonOf(0)).to.deep.eq({ subject: 'Review', start: time(10), end: time(11), location: { displayName: 'Room 1' }, attendees: [{ emailAddress: { address: 'a@contoso.com' }, type: 'required' }] });
    expect(tokens.asked).to.deep.eq([['Calendars.ReadWrite']]);
  });

  it('refuses an end before the start', async () => {
    const cal = new GraphClient({ transport: new FakeGraphTransport(), tokens: new FakeGraphTokenSource() }).calendar;
    expect((await rejection(cal.view(new Date('2026-12-22T00:00:00Z'), new Date('2026-12-21T00:00:00Z')))).name).to.eq('InvalidArgument');
  });

  it('counts to, cc and bcc together and needs an address in to', async () => {
    const t = new FakeGraphTransport();
    const mail = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).mail;
    const many = (n: number) => Array.from({ length: n }, (_, i) => `u${i}@contoso.com`);
    const rest = { subject: 's', body: { contentType: 'text', content: 'c' } } as const;
    expect((await rejection(mail.send({ to: many(40), cc: many(40), bcc: many(21), ...rest }))).name).to.eq('InvalidArgument');
    expect((await rejection(mail.send({ to: [], cc: many(1), ...rest }))).name).to.eq('InvalidArgument');
    expect(t.requests).to.have.length(0);
  });

  it('sends a mail or an event once when it may have gone out, and again only after 429', async () => {
    const calls = [
      { url: `${BASE}/me/sendMail`, run: (c: GraphClient): Promise<unknown> => c.mail.send({ to: ['a@contoso.com'], subject: 's', body: { contentType: 'text', content: 'c' } }) },
      { url: `${BASE}/me/events`, run: (c: GraphClient): Promise<unknown> => c.calendar.create({ subject: 's', start: { dateTime: '2026-12-21T10:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-12-21T11:00:00', timeZone: 'UTC' } }) },
    ];
    for (const { url, run } of calls) {
      for (const answer of [{ status: 503, headers: { 'retry-after': '0' } }, { status: 504 }, new Error('socket hang up')]) {
        const t = new FakeGraphTransport().on('POST', url, () => answer);
        await rejection(run(new GraphClient({ transport: t, tokens: new FakeGraphTokenSource(), sleep: async () => {} })));
        expect(t.requests).to.have.length(1);
      }
      const t = new FakeGraphTransport();
      t.on('POST', url, () => (t.requests.length === 1 ? { status: 429 } : { status: 202 }));
      await run(new GraphClient({ transport: t, tokens: new FakeGraphTokenSource(), sleep: async () => {} }));
      expect(t.requests).to.have.length(2);
    }
  });

  it('refuses an event time with an offset, without a date and time, or without a zone, for start and end', async () => {
    const t = new FakeGraphTransport();
    const cal = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).calendar;
    const good = { dateTime: '2026-12-21T10:00:00', timeZone: 'Europe/Warsaw' };
    const bad = ['2026-12-21T10:00:00Z', '2026-12-21T10:00:00+01:00', '2026-12-21T10:00:00-0800', '2026-12-21', '10:00', '2026-13-41T10:00:00', '2026-02-30T10:00:00', '2026-04-31T10:00:00', '2025-02-29T10:00', '2026-12-21T24:00:00', 'tomorrow', ''].map((dateTime) => ({ dateTime, timeZone: 'UTC' }));
    for (const time of [...bad, { ...good, timeZone: '' }, { ...good, timeZone: ' ' }]) {
      expect((await rejection(cal.create({ subject: 's', start: time, end: good }))).name, `start ${JSON.stringify(time)}`).to.eq('InvalidArgument');
      expect((await rejection(cal.create({ subject: 's', start: good, end: time }))).name, `end ${JSON.stringify(time)}`).to.eq('InvalidArgument');
    }
    // Untyped input, as a caller outside the HTTP routes may pass it.
    const incomplete: NewEvent = JSON.parse('{"subject":"s","start":{"dateTime":"2026-12-21T10:00:00"}}');
    expect((await rejection(cal.create(incomplete))).name).to.eq('InvalidArgument');
    expect(t.requests).to.have.length(0);
  });

  it('sends a local time with or without seconds and fractions, with a Windows or an IANA zone, as given', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/me/events`, () => ({ status: 201, json: { id: 'e3' } }));
    const start = { dateTime: '2028-02-29T00:00', timeZone: 'Central European Standard Time' };
    const end = { dateTime: '2028-02-29T23:59:59.9999999', timeZone: 'Europe/Warsaw' };
    await new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).calendar.create({ subject: 's', start, end });
    expect(t.jsonOf(0)).to.deep.eq({ subject: 's', start, end });
  });

  it('sends only dateTime and timeZone of an event time', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/me/events`, () => ({ status: 201, json: { id: 'e4' } }));
    const start = { dateTime: '2026-12-21T10:00:00', timeZone: 'UTC' };
    const end = { dateTime: '2026-12-21T11:00:00', timeZone: 'UTC' };
    const event = { subject: 's', start: { ...start, extra: 1 }, end: { ...end, extra: 1 } };
    await new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).calendar.create(event);
    expect(t.jsonOf(0)).to.deep.eq({ subject: 's', start, end });
  });

  it('refuses address lists that are not arrays and a mail without a subject', async () => {
    const t = new FakeGraphTransport();
    const c = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() });
    const body = { contentType: 'text', content: 'c' };
    const to = ['a@contoso.com'];
    for (const mail of [{ subject: 's', body }, { to: 'a@contoso.com', subject: 's', body }, { to: null, subject: 's', body }, { to, cc: 5, subject: 's', body }, { to, bcc: { length: 0 }, subject: 's', body }, { to, body }, { to, subject: 5, body }]) {
      const untyped: OutgoingMail = JSON.parse(JSON.stringify(mail));
      expect((await rejection(c.mail.send(untyped))).name, JSON.stringify(mail)).to.eq('InvalidArgument');
    }
    const time = { dateTime: '2026-12-21T10:00:00', timeZone: 'UTC' };
    for (const attendees of ['a@contoso.com', '', 5, 0, { length: 0 }]) {
      const untyped: NewEvent = JSON.parse(JSON.stringify({ subject: 's', start: time, end: time, attendees }));
      expect((await rejection(c.calendar.create(untyped))).name, JSON.stringify(attendees)).to.eq('InvalidArgument');
    }
    expect(t.requests).to.have.length(0);
  });

  describe('next link of the calendar view', () => {
    const follow = (next: string) => {
      const t = new FakeGraphTransport().on('GET', `${BASE}/*`, () => ({ json: { value: [{ id: 'e9' }] } }));
      const view = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource() }).calendar.view(new Date('2026-12-21T00:00:00Z'), new Date('2026-12-22T00:00:00Z'), { next });
      return { t, view };
    };

    for (const path of ['/me/calendarView', '/me/calendar/calendarView']) {
      it(`follows ${path}`, async () => {
        const next = `${BASE}${path}?$skip=10`;
        const { t, view } = follow(next);
        expect((await view).items[0].id).to.eq('e9');
        expect(t.requests[0].url).to.eq(next);
      });
    }

    it('refuses the view of another calendar, and the second path on another host or API version', async () => {
      for (const next of [`${BASE}/me/calendars/c1/calendarView?$skip=10`, 'https://evil.example/v1.0/me/calendar/calendarView?$skip=10', 'https://graph.microsoft.com/beta/me/calendar/calendarView?$skip=10']) {
        const { t, view } = follow(next);
        expect((await rejection(view)).name, next).to.eq('InvalidArgument');
        expect(t.requests).to.have.length(0);
      }
    });
  });
});
