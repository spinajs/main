import 'mocha';
import { expect } from 'chai';
import { audit } from '@spinajs/audit';
import type { StoredAuditEvent } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { AuthorizationModel, DecisionLog, DefaultAuthzDomains, DefaultAuthzService, FALSE, TRUE } from '@spinajs/authz';
import type { DecisionRecord, DecisionRequest, ModelCapabilities, Vote } from '@spinajs/authz';
import { Access } from '@spinajs/authz-http';
import { DI } from '@spinajs/di';
import { BaseController, BasePath, Middleware, Ok, Param, Patch, RouteMiddleware } from '@spinajs/http';
import type { IMiddlewareContext, MiddlewareStage } from '@spinajs/http';
import type { TestApp } from '@spinajs/testing';

import { Audit } from '../src/index.js';
import { auditApp, req } from './support/app.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const logged: DecisionRecord[] = [];

class MemoryDecisionLog extends DecisionLog {
  public write(records: DecisionRecord[]): Promise<void> {
    logged.push(...records);
    return Promise.resolve();
  }
}

/** Permits invoice:update to user 42 only. */
class InvoiceModel extends AuthorizationModel {
  public readonly name = 'InvoiceModel';
  public readonly capabilities: ModelCapabilities = { effects: ['permit'], residuals: [], sync: 'always', fields: false, needsSubject: false };

  public init(): void {}

  public applies(): boolean {
    return true;
  }

  public evaluate(req: DecisionRequest): Vote {
    return { model: this.name, permitWhen: req.principal.id === '42' ? TRUE : FALSE, denyWhen: FALSE, cacheable: true };
  }
}

/** Stands for authn: the principal is on the store before the policy gate. */
class SignIn extends RouteMiddleware {
  public override readonly Stage: MiddlewareStage = 'beforePolicy';

  public onBefore({ storage }: IMiddlewareContext): void {
    Object.assign(storage, { Principal: { type: 'user', id: '42', authenticated: true, source: 'test', attributes: {} } });
  }
}

@BasePath('invoices')
@Middleware(Audit)
@Middleware(SignIn)
class InvoicesController extends BaseController {
  @Patch(':id')
  @Access('invoice:update')
  public update(@Param() id: string) {
    return new Ok({ id });
  }
}

const bootWith = (mode: 'all' | 'deny'): Promise<TestApp> =>
  auditApp({
    audit: { trails: { default: { store: 'MemoryAuditStore' } } },
    sections: { authz: { permissions: { 'invoice:update': {} }, models: ['InvoiceModel'], decisionLog: { mode, allowSampleRate: 0, batch: { size: 1, flushMs: 10 } } } },
    controllers: [InvoicesController],
    register: (container) => {
      container.register(InvoiceModel).as(AuthorizationModel);
      container.register(MemoryDecisionLog).as(DecisionLog);
    },
  });

async function nextEvent(): Promise<StoredAuditEvent> {
  for (let i = 0; i < 100; i++) {
    await audit().flush();
    const found = MemoryAuditStore.events('default')[0];
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('no audit event recorded');
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const updates = () => logged.filter((r) => r.permission === 'invoice:update');

describe('Audit route middleware: the decision link', function () {
  this.timeout(20000);

  let app: TestApp | undefined;

  // A child-container app (audit.test.ts has one) resolves the root AuthzService into the root cache, booted on a
  // configuration without these permissions; a root app's snapshot then keeps it.
  before(async () => {
    const root = DI.RootContainer;
    const stale = root.Cache.has(DefaultAuthzService) ? root.get(DefaultAuthzService) : undefined;
    root.uncache(DefaultAuthzService);
    root.uncache(DefaultAuthzDomains);
    await stale?.dispose();
  });

  beforeEach(() => {
    MemoryAuditStore.clear();
    logged.length = 0;
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it("stamps the id of the route's @Access allow, which names its decision-log record (mode 'all')", async () => {
    app = await bootWith('all');
    const res = await req().patch('invoices/7').send({});
    expect(res.status).to.eq(200);
    const event = await nextEvent();
    await settle();
    expect(event.decisionId).to.match(UUID);
    expect(updates().map((r) => ({ id: r.id, allowed: r.allowed }))).to.deep.eq([{ id: event.decisionId, allowed: true }]);
  });

  it("stamps an id that names no record under mode 'deny', the default", async () => {
    app = await bootWith('deny');
    const res = await req().patch('invoices/7').send({});
    expect(res.status).to.eq(200);
    const event = await nextEvent();
    await settle();
    expect(event.decisionId).to.match(UUID);
    expect(updates()).to.deep.eq([]);
  });
});
