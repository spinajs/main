import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Log, LogLevel, createLogEntry } from '@spinajs/log-common';
import { DateTime } from 'luxon';
import { MemorySessionStore, StoredSessionReader, encodeSessionData } from '../src/index.js';
import type { StoredSession } from '../src/index.js';
import { UNREADABLE_INSTANTS, uncacheOwned } from './support.js';

const lines: Record<string, unknown>[] = [];
const logger = {
  Name: 'session-store',
  warn: (fields: Record<string, unknown>, message: string) => void lines.push(createLogEntry(fields, message, LogLevel.Warn, 'session-store', {}, []).Variables),
};
const TestLog = (): typeof logger => logger;

const CREATED = DateTime.fromMillis(Date.now() - 60_000);
const LATER = DateTime.fromMillis(Date.now() + 3_600_000);

const row = (over: Partial<StoredSession> = {}): StoredSession => ({
  SessionId: 'the-storage-key',
  Subject: 'user:alice',
  State: 'active',
  Creation: CREATED,
  Expiration: LATER,
  Data: encodeSessionData(new Map([['theme', 'dark']])),
  ...over,
});

describe('StoredSessionReader', () => {
  let reader: StoredSessionReader;
  let store: MemorySessionStore;

  before(() => {
    DI.register(TestLog).as(Log);
    reader = DI.resolve(StoredSessionReader);
    store = new MemorySessionStore();
  });

  after(() => {
    DI.unregister(Log, TestLog);
    uncacheOwned([StoredSessionReader, Log]);
  });

  beforeEach(() => {
    lines.length = 0;
  });

  it('reads every field of a stored session', () => {
    const s = reader.read(row({ Impersonator: 'user:root', ExternalKey: 'ext', Tenant: 'acme' }));
    expect(s).to.deep.include({
      SessionId: 'the-storage-key',
      Subject: { type: 'user', id: 'alice' },
      Impersonator: { type: 'user', id: 'root' },
      State: 'active',
      Creation: CREATED,
      Expiration: LATER,
      ExternalKey: 'ext',
      Tenant: 'acme',
    });
    expect([...s!.Data]).to.deep.eq([['theme', 'dark']]);
    expect(lines).to.deep.eq([]);
  });

  it('an absent field stays absent, and a session without an expiration never expires', () => {
    const s = reader.read(row({ Expiration: undefined }))!;
    expect(s).to.include({ Expiration: undefined, Impersonator: undefined, ExternalKey: undefined, Tenant: undefined });
    expect(store.isExpired(s)).to.eq(false);
    expect(lines).to.deep.eq([]);
  });

  it('reads Data the driver has already parsed', () => {
    expect([...reader.read(row({ Data: JSON.parse(row().Data as string) as unknown }))!.Data]).to.deep.eq([['theme', 'dark']]);
  });

  it('null means none for Impersonator, ExternalKey and Tenant', () => {
    const s = reader.read(row({ Impersonator: null, ExternalKey: null, Tenant: null }))!;
    expect(s).to.include({ Impersonator: undefined, ExternalKey: undefined, Tenant: undefined, Expiration: LATER });
    expect(lines).to.deep.eq([]);
  });

  it('reads dates stored as ISO text', () => {
    const s = reader.read(row({ Creation: CREATED.toISO(), Expiration: LATER.toISO() }))!;
    expect(s.Creation.toMillis()).to.eq(CREATED.toMillis());
    expect(s.Expiration!.toMillis()).to.eq(LATER.toMillis());
  });

  it('answers null for a row without a readable owner', () => {
    for (const Subject of [undefined, null, '', 'alice', 'user:', 7, { type: 'user', id: 'alice' }]) {
      expect(reader.read(row({ Subject })), JSON.stringify(Subject)).to.eq(null);
    }
  });

  const damaged: [string, Partial<StoredSession>][] = [
    ...['secret-value', '{"secret-value"', '["secret-value"]', '{"dataType":"Map","value":"secret-value"}', null, undefined, 7].map((Data): [string, Partial<StoredSession>] => ['Data', { Data }]),
    ...['ACTIVE', 'closed', '', 1, null, undefined].map((State): [string, Partial<StoredSession>] => ['State', { State }]),
    ...[undefined, null, 2099, 'no date', ...UNREADABLE_INSTANTS.map(([, at]) => at)].map((Creation): [string, Partial<StoredSession>] => ['Creation', { Creation }]),
    ...[null, 2099, 'no date', ...UNREADABLE_INSTANTS.map(([, at]) => at)].map((Expiration): [string, Partial<StoredSession>] => ['Expiration', { Expiration }]),
    ...['secret-value', 'user:', '', 7].map((Impersonator): [string, Partial<StoredSession>] => ['Impersonator', { Impersonator }]),
    ...[7, { S: 'secret-value' }].flatMap((v): [string, Partial<StoredSession>][] => [
      ['ExternalKey', { ExternalKey: v }],
      ['Tenant', { Tenant: v }],
    ]),
  ];

  it('a field that cannot be read ends the session, which keeps its owner', () => {
    for (const [field, over] of damaged) {
      const what = `${field}: ${String(Object.values(over)[0])}`;
      lines.length = 0;
      // Without an expiration of its own the row would live forever.
      const s = reader.read(row({ Expiration: undefined, ...over }))!;
      expect(s.Subject, what).to.deep.eq({ type: 'user', id: 'alice' });
      expect(store.isExpired(s), what).to.eq(true);
      expect(s.Expiration?.isValid, what).to.eq(true);
      expect(s.Creation.isValid, what).to.eq(true);
      expect(s.Data, what).to.be.instanceOf(Map);
      expect(lines, what).to.have.length(1);
      expect(lines[0].fields, what).to.deep.eq([field]);
      expect(lines[0].message, what).to.contain('user:alice').and.to.contain(field);
      expect(JSON.stringify(lines[0]), what).to.not.contain('secret-value').and.to.not.contain('the-storage-key');
    }
  });

  it('one warning names every field that cannot be read', () => {
    reader.read(row({ Data: '[]', Tenant: 7, Creation: undefined }));
    expect(lines).to.have.length(1);
    expect(lines[0].fields).to.have.members(['Data', 'Tenant', 'Creation']);
  });
});
