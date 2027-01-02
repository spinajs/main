import 'mocha';
import { expect } from 'chai';
import { supportsNode } from '../src/package-json.js';

describe('supportsNode', () => {
  it('accepts the first Node 24 LTS and anything newer', () => {
    for (const version of ['24.11.0', '24.24.0', '25.0.0', '26.1.0']) expect(supportsNode(version), version).to.equal(true);
  });

  it('refuses older releases, also Node 24 before its first LTS', () => {
    for (const version of ['24.10.0', '24.0.0', '22.23.4', '9.11.0']) expect(supportsNode(version), version).to.equal(false);
  });
});
