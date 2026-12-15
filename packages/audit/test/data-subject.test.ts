import * as chai from 'chai';
import 'mocha';
import '@spinajs/log';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { AUDIT_WIDTHS, DataSubjectResolver, SECURITY_HASH_PATHS, audit, auditHash, dataSubjectOf } from '../src/index.js';
import type { AuditInput } from '../src/index.js';
import { MemoryAuditStore } from '../src/testing.js';

const expect = chai.expect;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };
const TRAILS = {
  default: { store: 'MemoryAuditStore' },
  masked: { store: 'MemoryAuditStore', mask: ['data.after.UserId'] },
  secure: { store: 'MemoryAuditStore', hash: SECURITY_HASH_PATHS },
};

class UsersResolver extends DataSubjectResolver {
  of(input: AuditInput): string | undefined {
    const after: unknown = input.data?.after;
    const user: unknown = isRecord(after) ? after.UserId : undefined;
    return input.subject?.type === 'orders' && (typeof user === 'number' || typeof user === 'string') ? `users:${String(user)}` : undefined;
  }
}

class SilentResolver extends DataSubjectResolver {
  of(): string | undefined {
    return '';
  }
}

// Answers for orders too: registered after UsersResolver, it must never be asked first.
class LateResolver extends DataSubjectResolver {
  of(input: AuditInput): string | undefined {
    return input.subject?.type === 'orders' ? 'late:1' : undefined;
  }
}

class LongResolver extends DataSubjectResolver {
  of(input: AuditInput): string | undefined {
    return input.subject?.type === 'long' ? `users:${'9'.repeat(400)}` : undefined;
  }
}

const order = (userId: number): AuditInput => ({ kind: 'data', action: 'insert', subject: { type: 'orders', id: '7' }, data: { after: { UserId: userId } } });

describe('DataSubjectResolver', function () {
  this.timeout(15000);
  let app: TestApp;

  beforeEach(async () => {
    MemoryAuditStore.reset();
    app = await createTestApp({
      config: { logger: SILENT, audit: { trails: TRAILS } },
      register: (container) => {
        container.register(SilentResolver).as(DataSubjectResolver);
        container.register(UsersResolver).as(DataSubjectResolver);
        container.register(LateResolver).as(DataSubjectResolver);
        container.register(LongResolver).as(DataSubjectResolver);
      },
    });
  });

  afterEach(async () => {
    await app.dispose();
  });

  it('stamps the person a data event is about when the producer named none', async () => {
    await audit().record(order(42), { mode: 'confirmed' });
    expect(MemoryAuditStore.events()[0].dataSubject).to.eq('users:42');
  });

  it('keeps the data subject a producer named', async () => {
    await audit().record({ ...order(42), kind: 'read', action: 'read', dataSubject: 'users:9' }, { mode: 'confirmed' });
    expect(MemoryAuditStore.events()[0].dataSubject).to.eq('users:9');
  });

  it('asks the resolver with the payload before masking', async () => {
    await audit().record(order(42), { mode: 'confirmed', trail: 'masked' });
    const [event] = MemoryAuditStore.events('masked');
    const after: unknown = event.data.after;
    expect(event.dataSubject).to.eq('users:42');
    expect(isRecord(after) ? after.UserId : undefined).to.eq('***');
  });

  it('hashes a resolved data subject on a trail that hashes the security identifiers', async () => {
    await audit().record(order(42), { mode: 'confirmed', trail: 'secure' });
    const events = MemoryAuditStore.events('secure');
    expect(events[0].dataSubject).to.eq(auditHash('users:42'));
    expect(JSON.stringify(events)).to.not.include('users:42');
  });

  it('leaves an event about no known person without a data subject', async () => {
    await audit().record({ kind: 'action', action: 'report.export' }, { mode: 'confirmed' });
    expect(MemoryAuditStore.events()[0].dataSubject).to.be.undefined;
  });

  it('takes the first answer in registration order, skips an empty one and cuts it to the column width', () => {
    expect(dataSubjectOf(order(5), app.container)).to.eq('users:5');
    expect(dataSubjectOf({ kind: 'action', action: 'x', subject: { type: 'long', id: '1' } }, app.container)).to.have.length(AUDIT_WIDTHS.data_subject);
  });
});
