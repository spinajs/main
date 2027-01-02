import 'mocha';
import { expect } from 'chai';
import { ConfigVar } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { Controllers, HttpServer } from '@spinajs/http';
import { fsService } from '@spinajs/fs';
import { createTestApp, type TestApp } from '@spinajs/testing';
import { TestConfiguration, req } from './common.js';
import { AUTHZ_ANONYMOUS, SIGNED_IN } from './support/test-principal.js';
import { SwaggerService } from '../src/index.js';
import type { IOpenApiDocument } from '../src/index.js';

const operations = (spec: IOpenApiDocument) => Object.values(spec.paths).flatMap((item) => Object.values(item));
const accessKeys = (spec: IOpenApiDocument) => operations(spec).flatMap((op) => Object.keys(op).filter((k) => k.startsWith('x-authz-')));
const accessLines = (spec: IOpenApiDocument) => operations(spec).filter((op) => (op.description ?? '').includes('**Access:**'));

async function fetchSpec(headers: Record<string, string> = {}) {
  let request = req().get('docs/swagger.json').set('Accept', 'application/json');
  for (const [name, value] of Object.entries(headers)) request = request.set(name, value);
  const res = await request.send();
  return { res, spec: JSON.parse(res.text) as IOpenApiDocument };
}

class LazySchemeConfiguration extends TestConfiguration {
  // Through onLoad(), so the ConfigVar is wrapped as in an app.
  protected onLoad(): IConfigLike {
    const base = super.onLoad();
    const http = base.http as { swagger: object };
    const securitySchemes = { cookieAuth: { type: 'apiKey', in: 'cookie', name: new ConfigVar(() => 'sid') } };
    return { ...base, http: { ...http, swagger: { ...http.swagger, securitySchemes } } };
  }
}

describe('Swagger document per audience', function () {
  this.timeout(30000);

  let app: TestApp;

  before(async () => {
    app = await createTestApp({ configuration: LazySchemeConfiguration, resolve: [fsService, Controllers] });
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    await (await app.resolve(HttpServer)).stop();
    await app.dispose();
  });

  beforeEach(async () => {
    (await app.resolve(SwaggerService)).invalidate();
  });

  it('gives an anonymous caller no x-authz-* and no access line, but keeps 401/403', async () => {
    const { res, spec } = await fetchSpec();
    expect(res).to.have.status(200);
    expect(accessKeys(spec)).to.deep.equal([]);
    expect(accessLines(spec)).to.deep.equal([]);
    expect(spec.paths['/access/inherited'].get.responses['401']).to.deep.equal({ $ref: '#/components/responses/Unauthorized' });
  });

  it('gives an anonymous caller a security scheme whose value is a ConfigVar', async () => {
    const { res, spec } = await fetchSpec();
    expect(res).to.have.status(200);
    expect(spec.components?.securitySchemes?.cookieAuth.name).to.equal('sid');
  });

  it('marks the document no-store for every caller', async () => {
    for (const headers of [undefined, { [SIGNED_IN]: 'u1' }]) {
      expect((await fetchSpec(headers)).res).to.have.header('cache-control', 'no-store');
    }
  });

  it("treats authz-http's anonymous principal as anonymous", async () => {
    const { spec } = await fetchSpec({ [AUTHZ_ANONYMOUS]: '1', [SIGNED_IN]: 'u1' });
    expect(accessKeys(spec)).to.deep.equal([]);
  });

  it('gives a signed-in caller the full document', async () => {
    const { spec } = await fetchSpec({ [SIGNED_IN]: 'u1' });
    expect(spec.paths['/access/inherited'].get['x-authz-permission']).to.deep.equal(['test:read']);
    expect(accessLines(spec)).to.not.be.empty;
  });

  it('never serves the full document to anonymous after a signed-in build, nor the reverse', async () => {
    await fetchSpec({ [SIGNED_IN]: 'u1' });
    expect(accessKeys((await fetchSpec()).spec)).to.deep.equal([]);
    expect(accessKeys((await fetchSpec({ [SIGNED_IN]: 'u1' })).spec)).to.not.be.empty;
  });

  it('answers each caller its own document when both arrive during the first build', async () => {
    const [anonymous, signedIn] = await Promise.all([fetchSpec(), fetchSpec({ [SIGNED_IN]: 'u1' })]);
    expect(accessKeys(anonymous.spec)).to.deep.equal([]);
    expect(accessKeys(signedIn.spec)).to.not.be.empty;
  });

  it('derives the anonymous copy once per full document and drops it on invalidate()', async () => {
    const swagger = await app.resolve(SwaggerService);
    const first = await swagger.specFor('anonymous');
    expect(await swagger.specFor('anonymous')).to.equal(first);
    expect(JSON.stringify(await swagger.getSpec())).to.contain('"x-authz-permission"');
    swagger.invalidate();
    expect(await swagger.specFor('anonymous')).to.not.equal(first);
  });
});
