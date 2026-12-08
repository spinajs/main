import 'mocha';
import { expect } from 'chai';

import { disabledBy, runsUnderTestRunner, truthy, type SwitchInput } from '../src/switches.js';

const open: SwitchInput = { env: {}, enabled: true, environment: 'dev', storeDisabled: false, testRunner: false };

describe('usage switches', () => {
  it('leaves the ping on when nothing disables it', () => {
    expect(disabledBy(open)).to.equal(undefined);
  });

  const cases: Array<[string, Partial<SwitchInput>, string]> = [
    ['the config flag', { enabled: false }, 'config'],
    ['SPINAJS_USAGE_DISABLED=1', { env: { SPINAJS_USAGE_DISABLED: '1' } }, 'SPINAJS_USAGE_DISABLED'],
    ['SPINAJS_USAGE_DISABLED=true', { env: { SPINAJS_USAGE_DISABLED: 'true' } }, 'SPINAJS_USAGE_DISABLED'],
    ['DO_NOT_TRACK=1', { env: { DO_NOT_TRACK: '1' } }, 'DO_NOT_TRACK'],
    ['CI=true', { env: { CI: 'true' } }, 'CI'],
    ['GITHUB_ACTIONS=true', { env: { GITHUB_ACTIONS: 'true' } }, 'GITHUB_ACTIONS'],
    ['JENKINS_URL', { env: { JENKINS_URL: 'http://jenkins.local' } }, 'JENKINS_URL'],
    ['the test environment', { environment: 'test' }, 'test environment'],
    ['a test runner', { testRunner: true }, 'test runner'],
    ['the store flag', { storeDisabled: true }, 'store'],
  ];
  for (const [name, patch, reason] of cases) {
    it(`is disabled by ${name}`, () => {
      expect(disabledBy({ ...open, ...patch })).to.equal(reason);
    });
  }

  it('treats empty, 0 and false as not set', () => {
    for (const v of ['', '0', 'false', 'FALSE']) {
      expect(truthy(v)).to.equal(false);
      expect(disabledBy({ ...open, env: { SPINAJS_USAGE_DISABLED: v, DO_NOT_TRACK: v, CI: v } })).to.equal(undefined);
    }
    expect(truthy(undefined)).to.equal(false);
  });

  it('sees the mocha globals', () => {
    expect(runsUnderTestRunner()).to.equal(true);
    expect(runsUnderTestRunner({})).to.equal(false);
  });
});
