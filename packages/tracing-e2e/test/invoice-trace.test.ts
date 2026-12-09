import 'mocha';
import { expect } from 'chai';
import type { DecisionRequest } from '@spinajs/authz';
import type { ScriptedVote } from '@spinajs/authz-testing';
import { Access } from '@spinajs/authz-http';
import { DI } from '@spinajs/di';
import { BaseController, BasePath, Ok, Post } from '@spinajs/http';
import { Orm, executeSql, sql } from '@spinajs/orm';
import '@spinajs/orm-sqlite';
import { Event, QueueEvent, QueueService } from '@spinajs/queue';
import '@spinajs/queue/testing';
import { resetTracing, useInMemorySpans } from '@spinajs/tracing/testing';
import type { InMemorySpans, SpanTreeNode } from '@spinajs/tracing/testing';

import { startApp, stopApp } from './support/app.js';
import type { TestApp } from './support/app.js';
import { createDomain } from './support/domain.js';
import type { TestDomain } from './support/domain.js';
import { registerHeaderSource } from './support/principals.js';

const D = 'e2e';

@Event()
class InvoiceCreated extends QueueEvent {
  public InvoiceId!: number;
}

const processed: InvoiceCreated[] = [];

@BasePath('e2e')
class InvoicesController extends BaseController {
  @Post('invoices')
  @Access('invoice:create', { domain: D })
  public async create() {
    const invoices = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!invoices) throw new Error('the sqlite connection is missing');
    await invoices.insert().into('invoices').values({ Number: 'FV/1' });
    await (await DI.resolve(QueueService)).emit(new InvoiceCreated({ InvoiceId: 1 }));
    return new Ok({ id: 1 });
  }
}

const votes = (req: DecisionRequest): ScriptedVote => (req.principal.id === 'alice' ? { permitWhen: { op: 'true' } } : { denyWhen: { op: 'true' } });

const child = (node: SpanTreeNode, name: string): SpanTreeNode => {
  const found = node.children.find((n) => n.span.name === name);
  if (!found) throw new Error(`${node.span.name} has no child ${name}; children: ${node.children.map((n) => n.span.name).join(', ')}`);
  return found;
};

describe('POST /e2e/invoices trace', function () {
  // the before hook boots http, authz, orm and queue
  this.timeout(60000);

  let app: TestApp;
  let domain: TestDomain;
  let unregisterSource: () => void;

  before(async () => {
    unregisterSource = registerHeaderSource();
    app = await startApp({
      controllers: [InvoicesController],
      config: {
        'db.DefaultConnection': 'sqlite',
        'db.StrictTableCheck': false,
        'db.Connections': [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }],
        'queue.default': 'memory',
        'queue.routing': {},
        'queue.connections': [{ service: 'MemoryQueueClient', name: 'memory', defaultQueueChannel: '/queue/e2e', defaultTopicChannel: '/topic/e2e' }],
      },
    });
    domain = await createDomain(D, { permissions: { 'invoice:create': {} }, model: { votes } });
    const sqlite = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!sqlite) throw new Error('the sqlite connection is missing');
    await sqlite.schema().createTable('invoices', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('Number');
    });
    await (await DI.resolve(QueueService)).consume(InvoiceCreated, async (m: InvoiceCreated) => {
      processed.push(m);
      await executeSql(sql`SELECT COUNT(*) AS n FROM invoices`, { connection: 'sqlite' });
    });
  });

  after(async () => {
    try {
      await domain?.dispose();
    } finally {
      await stopApp();
      unregisterSource();
      await resetTracing();
    }
  });

  beforeEach(() => {
    processed.length = 0;
  });

  describe('recording', () => {
    let spans: InMemorySpans;

    beforeEach(() => {
      spans = useInMemorySpans();
    });

    afterEach(() => spans.detach());

    it('is one trace: policy → authz.check, route → db.query, publish → process → db.query', async () => {
      expect((await app.request().post('/e2e/invoices').set('x-user', 'alice')).status).to.eq(200);
      await spans.waitFor('POST /e2e/invoices');

      const root = spans.tree().find((n) => n.span.name === 'POST /e2e/invoices');
      if (!root) throw new Error('no POST /e2e/invoices root span');
      expect(child(child(root, 'policy AccessPolicy'), 'authz.check').span.attributes['spina.authz.allowed']).to.equal(true);

      const route = child(root, 'route InvoicesController.create');
      const insert = child(route, 'db.query');
      expect(insert.span.attributes['db.operation.name']).to.equal('INSERT');
      expect(insert.span.attributes['db.query.text']).to.match(/^INSERT INTO/);
      expect(insert.span.attributes['db.query.text']).to.not.include('FV/1');

      const publish = child(route, 'publish InvoiceCreated');
      const process = child(publish, 'process InvoiceCreated');
      expect(child(process, 'db.query').span.attributes['db.query.text']).to.match(/^SELECT COUNT/);

      const traceIds = new Set(spans.spans().filter((s) => s.name !== 'db.query' || s.parentSpanContext).map((s) => s.spanContext().traceId));
      expect(traceIds.size, 'one trace id across http, authz, orm and queue').to.equal(1);
      expect(processed).to.have.length(1);
    });

    it('records a denied request without the route, the insert or the publish', async () => {
      expect((await app.request().post('/e2e/invoices').set('x-user', 'carol')).status).to.eq(403);
      await spans.waitFor('POST /e2e/invoices');
      expect(spans.byName('route InvoicesController.create')).to.deep.equal([]);
      expect(spans.byName('publish InvoiceCreated')).to.deep.equal([]);
      expect(spans.byName('db.query').filter((s) => s.attributes['db.operation.name'] === 'INSERT')).to.deep.equal([]);
      expect(processed).to.deep.equal([]);
    });
  });

  describe('id-only (nothing records)', () => {
    it('still carries the request trace id into the message headers', async () => {
      const res = await app.request().post('/e2e/invoices').set('x-user', 'alice').set('traceparent', '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01');
      expect(res.status).to.eq(200);
      expect(res.get('traceparent')).to.match(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-00$/);
      expect(processed[0].Headers?.traceparent).to.match(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-00$/);
    });
  });
});
