import * as chai from 'chai';
import 'mocha';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runNode } from './support/node-process.js';

const expect = chai.expect;

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Plain JS for the child process. Reads DI
// internals so a registration made at load time cannot hide behind the API.
const SNAPSHOT = `(di) => {
  const root = di.DI.RootContainer;
  const registry = root.Registry.registry;
  const cache = root.Cache.cache;
  if (!(registry instanceof Map) || !(cache instanceof Map)) throw new Error('DI internals changed: registry or cache is not a Map');
  const name = (x) => (typeof x === 'function' ? x.name : x && x.constructor ? x.constructor.name : typeof x);
  return {
    registry: [...registry].map(([k, v]) => [k, v.map(name)]),
    cache: [...cache].map(([k, v]) => [k, v.map(name)]),
    events: root.eventNames().map(String),
  };
}`;

interface ProbeResult {
  before: { registry: unknown[] };
  after: unknown;
  keys: string[];
}

describe('authn-http contracts (api.ts)', function () {
  this.timeout(120000);

  const BUILT = join(PKG_ROOT, 'lib', 'api.js');

  before(() => {
    if (!existsSync(BUILT)) throw new Error(`${BUILT} is missing; run the authn-http pretest`);
  });

  it('importing api.js registers nothing in the root container', async () => {
    const { result: r } = await runNode<ProbeResult>([
      '--input-type=module',
      '-e',
      `const snapshot = ${SNAPSHOT};
       const di = await import('@spinajs/di');
       await import('@spinajs/http');
       await import('@spinajs/authn/contracts');
       await import('express');
       const before = snapshot(di);
       const api = await import(${JSON.stringify(pathToFileURL(BUILT).href)});
       const after = snapshot(di);
       console.log(JSON.stringify({ before, after, keys: Object.keys(api).sort() }));`,
    ]);
    expect(r.keys).to.deep.eq(['AuthnPrincipalResolver']);
    expect(r.before.registry, 'probe saw an empty registry').to.not.be.empty;
    expect(r.after).to.deep.eq(r.before);
  });
});
