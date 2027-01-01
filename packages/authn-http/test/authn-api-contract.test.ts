import * as chai from 'chai';
import 'mocha';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

function probe(body: string): ProbeResult {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { cwd: PKG_ROOT, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`child node exited with ${r.status}:\n${r.stderr}`);
  const lines = r.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]) as ProbeResult;
}

describe('authn-http contracts (api.ts)', function () {
  this.timeout(60000);

  const BUILT = join(PKG_ROOT, 'lib', 'api.js');

  before(() => {
    if (!existsSync(BUILT)) throw new Error(`${BUILT} is missing; run the authn-http pretest`);
  });

  it('importing api.js registers nothing in the root container', () => {
    const r = probe(
      `const snapshot = ${SNAPSHOT};
       const di = await import('@spinajs/di');
       await import('@spinajs/http');
       await import('@spinajs/authn/contracts');
       await import('express');
       const before = snapshot(di);
       const api = await import(${JSON.stringify(pathToFileURL(BUILT).href)});
       const after = snapshot(di);
       console.log(JSON.stringify({ before, after, keys: Object.keys(api).sort() }));`,
    );
    expect(r.keys).to.deep.eq(['AuthnPrincipalResolver']);
    expect(r.before.registry, 'probe saw an empty registry').to.not.be.empty;
    expect(r.after).to.deep.eq(r.before);
  });
});
