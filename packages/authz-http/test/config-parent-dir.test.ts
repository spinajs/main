import 'mocha';
import { expect } from 'chai';
import { resolve } from 'path';

import shipped from '../src/config/authz-http.js';

describe('authz-http package config, controllers one directory up', () => {
  it('lists the installed package of the root and of its parent', () => {
    const [own, parent] = shipped.system.dirs.controllers;
    const installed = 'node_modules/@spinajs/authz-http/lib/controllers';
    const root = resolve(own, '../../../../..');

    expect(own).to.equal(resolve(root, installed));
    expect(parent).to.equal(resolve(root, '..', installed));
  });
});
