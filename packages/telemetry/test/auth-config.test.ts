import 'mocha';
import { expect } from 'chai';

import { TELEMETRY_CONFIGURATION_SCHEMA } from '../src/index.js';
import { TELEMETRY_AUTH } from './common.js';
import { startApp, stopApp } from './support/app.js';
import { bootChild, disposeChildren, violationPaths } from './support/child-config.js';

const auth = (value: Record<string, unknown>) => ({ telemetry: { auth: value } });

describe('telemetry.auth configuration', () => {
  afterEach(disposeChildren);

  it('has defaults for an app that sets nothing', async () => {
    const { config } = await bootChild({}, TELEMETRY_CONFIGURATION_SCHEMA);

    expect(config.get('telemetry.auth')).to.deep.equal(TELEMETRY_AUTH);
  });

  it('keeps the policies and permissions an app does not set: health stays public, stats closed', async function () {
    this.timeout(15000);
    const { config } = await bootChild(auth({ policies: { metrics: 'AccessPolicy' }, permissions: { metrics: ['telemetry:read'] } }), TELEMETRY_CONFIGURATION_SCHEMA);
    expect(config.get('telemetry.auth.policies')).to.deep.equal(TELEMETRY_AUTH.policies);
    expect(config.get('telemetry.auth.permissions')).to.deep.equal({ ...TELEMETRY_AUTH.permissions, metrics: ['telemetry:read'] });

    const app = await startApp({ config: { 'telemetry.auth': config.get('telemetry.auth') } });
    try {
      expect(await app.request().get('/telemetry/health')).to.have.status(200);
      expect(await app.request().get('/telemetry/stats')).to.have.status(401);
    } finally {
      await stopApp();
    }
  });

  it('accepts a token that holds :// further on', async () => {
    const token = 'a+b/c=://d';
    expect((await bootChild(auth({ token }), TELEMETRY_CONFIGURATION_SCHEMA)).config.get('telemetry.auth.token')).to.equal(token);
  });

  it('accepts a permission or a list of them per endpoint', async () => {
    await bootChild(auth({ policies: { a: 'AccessPolicy', b: 'PublicPolicy' }, permissions: { a: 'telemetry:read', b: ['telemetry:read', 'logs:read'] } }), TELEMETRY_CONFIGURATION_SCHEMA);
  });

  describe('a bad value fails the boot with the full path of the bad key', () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['an empty domain', { domain: '' }, 'telemetry.auth.domain'],
      ['a domain that is not a string', { domain: {} }, 'telemetry.auth.domain'],
      ['a skip flag that is not a boolean', { skipInDevelopment: {} }, 'telemetry.auth.skipInDevelopment'],
      ['a token that is not a string', { token: {} }, 'telemetry.auth.token'],
      ['a token whose protocol is not registered', { token: 'aws-secrets://prod/metrics-token' }, 'telemetry.auth.token'],
      ['such a token in capitals', { token: 'AWS-Secrets://prod/metrics-token' }, 'telemetry.auth.token'],
      ['policies that is not a map', { policies: 'AccessPolicy' }, 'telemetry.auth.policies'],
      ['an empty slot', { policies: { metrics: '' } }, 'telemetry.auth.policies.metrics'],
      ['a slot that is not a string', { policies: { metrics: ['AccessPolicy'] } }, 'telemetry.auth.policies.metrics'],
      ['an empty permission', { permissions: { metrics: '' } }, 'telemetry.auth.permissions.metrics'],
      ['an empty permission list', { permissions: { metrics: [] } }, 'telemetry.auth.permissions.metrics'],
      ['a permission without an action', { permissions: { metrics: 'telemetry' } }, 'telemetry.auth.permissions.metrics'],
      ['a list with an invalid permission', { permissions: { metrics: ['telemetry:read', 'read'] } }, 'telemetry.auth.permissions.metrics'],
      ['a permission that is not a string or a list', { permissions: { metrics: {} } }, 'telemetry.auth.permissions.metrics'],
    ];

    for (const [label, value, path] of cases) {
      it(`for ${label}`, async () => {
        expect(await violationPaths(auth(value), TELEMETRY_CONFIGURATION_SCHEMA)).to.include(path);
      });
    }
  });
});
