import 'mocha';
import { expect } from 'chai';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { TYPESCRIPT, runNode } from '../support/node-process.js';

const SNAPSHOT = resolve(process.cwd(), 'test', '__snapshots__', 'openapi.json');
// AuthnProbeController belongs to the test app.
const AUTHN_OPERATION = /^Authn(?!ProbeController_)/;

interface OpenApiDocument {
  paths: Record<string, Record<string, { operationId?: string }>>;
  components: { schemas: Record<string, unknown> };
}

describe('OpenAPI document of the authn routes', function () {
  this.timeout(180000);

  it('matches the committed snapshot; UPDATE_SNAPSHOTS=1 rewrites it', async () => {
    // The document @spinajs/http-swagger builds for the authn controllers.
    const { result: spec } = await runNode<OpenApiDocument>([...TYPESCRIPT, resolve(process.cwd(), 'test', 'openapi-probe.ts')]);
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
