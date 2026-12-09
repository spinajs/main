import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collisions, lostSections, sizeAt } from '../compiler-lost-sections.mjs';

const fragment = {
  models: [{}, {}],
  queueMessages: [],
  authz: { resources: [], entryPoints: [{}], flow: { entryPoints: 0 } },
  diagnostics: [{ code: 'SCH005' }, { code: 'CMP001' }, { code: 'SCH005' }],
};

test('sizeAt counts the entries of a list and of a key, and tells whether an object section holds anything', () => {
  assert.equal(sizeAt(fragment, 'models'), 2);
  assert.equal(sizeAt(fragment, 'queueMessages'), 0);
  assert.equal(sizeAt(fragment, 'authz.entryPoints'), 1);
  assert.equal(sizeAt(fragment, 'authz.resources'), 0);
  assert.equal(sizeAt(fragment, 'authz'), 1);
  assert.equal(sizeAt({ authz: { resources: [], flow: { entryPoints: 0 } } }, 'authz'), 0);
  assert.equal(sizeAt(fragment, 'tenancy'), 0);
  assert.equal(sizeAt(fragment, 'tenancy.models'), 0);
});

test('lostSections lists a non-empty section of a step whose owner is neither the package nor in its closure', () => {
  const steps = [
    { name: 'engine:models', owners: ['@spinajs/orm'], writes: ['models'] },
    { name: 'engine:queue', owners: ['@spinajs/queue'], writes: ['queueMessages'] },
    { name: 'engine:authz', owners: ['@spinajs/authz', '@spinajs/authz-orm'], writes: ['authz'] },
  ];
  const packages = [
    { name: '@spinajs/a', closure: ['@spinajs/authz'], fragment },
    { name: '@spinajs/orm', closure: [], fragment: { models: [{}] } },
  ];
  assert.deepEqual(lostSections(steps, packages), [
    { owner: '@spinajs/authz-orm', step: 'engine:authz', package: '@spinajs/a', ref: 'authz', entries: 1 },
    { owner: '@spinajs/orm', step: 'engine:models', package: '@spinajs/a', ref: 'models', entries: 2 },
  ]);
});

test('collisions counts SCH005 per package and leaves out packages without one', () => {
  assert.deepEqual(collisions([{ name: 'a', fragment }, { name: 'b', fragment: { diagnostics: [] } }]), [{ package: 'a', count: 2 }]);
});
