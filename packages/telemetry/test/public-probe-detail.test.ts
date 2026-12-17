import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { BasePolicy } from '@spinajs/http';
import type { BaseController } from '@spinajs/http';
import { testHost } from '@spinajs/authz-testing';

import { TEST_TOKEN } from './common.js';
import { startApp, stopApp } from './support/app.js';
import type { TestApp } from './support/app.js';
import { TelemetryAccessPolicy } from './../src/index.js';

class FailingDetailPolicy extends BasePolicy {
  public isEnabled() {
    return true;
  }
  public execute(): Promise<void> {
    return Promise.reject(new Error('the detail policy is broken'));
  }
}

// The app boots without a manifest; the manifest field stays public.
const PUBLIC_HEALTH = { status: 'up', manifest: { mode: 'off', hash: null } };

describe('public probes carry no internal detail', function () {
  this.timeout(15000);

  let app: TestApp;
  let controller: BaseController;

  const anonymous = (path: string) => app.request().get(path).set('Accept', 'application/json');
  const withToken = (path: string) => anonymous(path).set('x-metrics-token', TEST_TOKEN);

  before(async () => {
    app = await startApp({ rbac: true });

    const loaded = await app.controllers.Controllers;
    const mounted = loaded.find((c) => c.name === 'TelemetryController')?.instance;
    if (!mounted) throw new Error('TelemetryController must be mounted');
    controller = mounted;
  });

  after(async () => {
    await stopApp();
  });

  describe('GET /telemetry/health', () => {
    it('answers an anonymous caller with the status and the manifest only', async () => {
      const res = await anonymous('/telemetry/health');

      expect(res).to.have.status(200);
      expect(res.body).to.deep.eq(PUBLIC_HEALTH);
    });

    it('answers a caller holding telemetry:read with the process detail', async () => {
      const res = await withToken('/telemetry/health');

      const body = res.body as Record<string, unknown>;

      expect(res).to.have.status(200);
      expect(body.status).to.eq('up');
      expect(body.pid).to.eq(process.pid);
      expect(body.node).to.eq(process.version);
      expect(body.uptimeMs).to.be.a('number');
      expect(body.startedAt).to.be.a('number');
    });

    it('answers a caller with a wrong token without the process detail, not an error', async () => {
      const res = await anonymous('/telemetry/health').set('x-metrics-token', 'not-the-token');

      expect(res).to.have.status(200);
      expect(res.body).to.deep.eq(PUBLIC_HEALTH);
    });
  });

  describe('a probe detail check that fails', () => {
    const slot = ['telemetry', 'auth', 'policies', 'probeDetail'];
    let mountedDetail: PropertyDescriptor | undefined;
    let configured: unknown;

    // ProbeDetail is protected on the controller, so the test replaces the own property rather than assigning it.
    const mountDetail = (value: unknown) => {
      testHost.config().set(slot, value);
      const policy = DI.resolve(TelemetryAccessPolicy, ['probeDetail']);
      const spy = sinon.spy();
      Object.defineProperty(policy, 'Log', { value: { warn: spy, error: spy, info: spy, debug: spy, trace: spy } });
      Object.defineProperty(controller, 'ProbeDetail', { value: policy, writable: true, configurable: true });
      return spy;
    };

    before(() => {
      mountedDetail = Object.getOwnPropertyDescriptor(controller, 'ProbeDetail');
      configured = testHost.config().get(slot.join('.'));
      DI.register(FailingDetailPolicy).as(BasePolicy);
    });

    after(() => {
      if (mountedDetail) Object.defineProperty(controller, 'ProbeDetail', mountedDetail);
      testHost.config().set(slot, configured);
      DI.unregister(FailingDetailPolicy);
      DI.uncache(FailingDetailPolicy);
      DI.uncache(BasePolicy);
    });

    it('with an error other than a refusal hides the process detail and logs the error once', async () => {
      const log = mountDetail('FailingDetailPolicy');

      const res = await withToken('/telemetry/health');

      expect(res).to.have.status(200);
      expect(res.body).to.deep.eq(PUBLIC_HEALTH);
      expect(log.calledOnce, 'the failure must reach the log once').to.eq(true);
      expect(log.firstCall.args[0]).to.be.instanceOf(Error).and.have.property('message', 'the detail policy is broken');
    });

    it('logs nothing for a refusal', async () => {
      const log = mountDetail(configured);

      const res = await anonymous('/telemetry/health');

      expect(res.body).to.deep.eq(PUBLIC_HEALTH);
      expect(log.called, 'a 401 is normal flow on a public probe').to.eq(false);
    });
  });
});
