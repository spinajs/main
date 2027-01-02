import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const SNAPSHOT = resolve(process.cwd(), 'test', '__snapshots__', 'openapi.json');
// The probe controllers belong to the test app.
const AUTHN_OPERATION = /^Authn(?!(Policy)?ProbeController_)/;

interface OpenApiDocument {
  paths: Record<string, Record<string, { operationId?: string }>>;
  components: { schemas: Record<string, unknown> };
}

/** The document @spinajs/http-swagger builds for the authn controllers, from test/openapi-probe.ts in a process of its own. */
function probeDocument(): OpenApiDocument {
  const probe = resolve(process.cwd(), 'test', 'openapi-probe.ts');
  const run = spawnSync(process.execPath, ['--loader', 'ts-node/esm', '--experimental-specifier-resolution=node', probe], {
    cwd: process.cwd(),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, TS_NODE_PROJECT: resolve(process.cwd(), 'tsconfig.json') },
  });
  const match = /<<JSON\n([\s\S]*?)\nJSON>>/.exec(run.stdout);
  if (!match) throw new Error(`probe failed (${run.status}):\n${run.stdout.slice(-4000)}\n${run.stderr.slice(-4000)}`);
  return JSON.parse(match[1]) as OpenApiDocument;
}

describe('OpenAPI document of the authn routes', function () {
  this.timeout(180000);

  it('matches the committed snapshot; UPDATE_SNAPSHOTS=1 rewrites it', () => {
    const spec = probeDocument();
    const paths: OpenApiDocument['paths'] = {};
    for (const [path, item] of Object.entries(spec.paths)) {
      const authn = Object.entries(item).filter(([, operation]) => AUTHN_OPERATION.test(operation.operationId ?? ''));
      if (authn.length > 0) paths[path] = Object.fromEntries(authn);
    }
    const schemas = Object.fromEntries(Object.entries(spec.components.schemas).filter(([name]) => name.startsWith('Authn')));
    // The descriptions come from the JSDoc in lib, whose line ends follow the checkout.
    const actual = JSON.parse(JSON.stringify({ paths, schemas }).replaceAll('\\r\\n', '\\n')) as unknown;
    if (process.env.UPDATE_SNAPSHOTS) {
      mkdirSync(dirname(SNAPSHOT), { recursive: true });
      writeFileSync(SNAPSHOT, `${JSON.stringify(actual, null, 2)}\n`);
    }
    expect(existsSync(SNAPSHOT), 'snapshot file is missing; run with UPDATE_SNAPSHOTS=1').to.eq(true);
    expect(actual).to.deep.eq(JSON.parse(readFileSync(SNAPSHOT, 'utf8')));
  });
});
