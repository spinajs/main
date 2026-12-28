import 'mocha';
import { expect } from 'chai';

import { environmentFlags } from '../src/environment-flags.js';

describe('configuration environment flags', () => {
  it('knows both spellings of an environment', () => {
    expect(environmentFlags('prod').isProduction).to.equal(true);
    expect(environmentFlags('production').isProduction).to.equal(true);
    expect(environmentFlags('dev').isDevelopment).to.equal(true);
    expect(environmentFlags('development').isDevelopment).to.equal(true);
    expect(environmentFlags('local').isLocal).to.equal(true);
  });

  it('treats an explicitly empty APP_ENV as production, matching config file selection', () => {
    expect(environmentFlags('').isProduction).to.equal(true);
  });

  it('leaves an unrecognised environment name false on every flag', () => {
    expect(environmentFlags('staging')).to.deep.equal({ isDevelopment: false, isProduction: false, isLocal: false });
  });
});
