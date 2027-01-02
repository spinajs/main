import 'mocha';
import { expect } from 'chai';

import shipped from '../../src/config/authn-http.js';

describe('authn-http shipped config', () => {
  it('ships no rbac keys and no lockout setting: the authn throttle backs off and never locks', () => {
    expect(shipped).to.not.have.property('rbac');
    expect(JSON.stringify(shipped)).to.not.match(/blockAfterAttempts|lockoutTime/);
  });

  it('scans v3/controllers and no other controller dir', () => {
    const dirs = shipped.system.dirs.controllers.map((d: string) => d.replace(/\\/g, '/'));
    expect(dirs).to.not.be.empty;
    for (const dir of dirs) expect(dir).to.match(/\/v3\/controllers$/);
  });

  it('scans its cli dir, so authn:check-config is on in every app', () => {
    const dirs = (shipped.system.dirs as { cli?: string[] }).cli ?? [];
    expect(dirs.map((d) => d.replace(/\\/g, '/'))).to.satisfy((list: string[]) => list.some((d) => /\/@spinajs\/authn-http\/lib\/cli$/.test(d)));
  });
});
