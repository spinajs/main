import 'mocha';
import { expect } from 'chai';
import { resolve } from 'node:path';
import { analyzePackage } from '@spinajs/compiler';
import { MANIFEST, MANIFEST_SETTINGS } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { Controllers } from '@spinajs/http';
import { TabularRenderer } from '@spinajs/templates';
import { createTestApp, testManifest, withManifest } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { SwaggerService } from '../src/index.js';
import type { IOpenApiDocument } from '../src/index.js';
import { TestConfiguration, dir } from './common.js';

class CsvRenderer extends TabularRenderer {
  public get MediaType() {
    return 'text/csv';
  }

  public get Extension() {
    return '.csv';
  }

  public renderRows(): Promise<void> {
    return Promise.resolve();
  }
}

/** A format an application adds itself. */
class OdsRenderer extends CsvRenderer {
  public override get MediaType() {
    return 'application/vnd.oasis.opendocument.spreadsheet';
  }

  public override get Extension() {
    return '.ods';
  }
}

class PagedListConfiguration extends TestConfiguration {
  public async load(): Promise<void> {
    await super.load();
    this.set('system.dirs.controllers', [dir('./support/paged-list')]);
  }
}

function appWith(...renderers: (typeof CsvRenderer)[]): Promise<TestApp> {
  return createTestApp({
    configuration: PagedListConfiguration,
    register: (container) => {
      // without a manifest of its own this app would get the controller listing of an earlier suite
      withManifest(testManifest(), 'off')(container);
      for (const renderer of renderers) container.register(renderer).as(TabularRenderer);
    },
    resolve: [fsService, Controllers],
  });
}

const documentOf = async (app: TestApp): Promise<IOpenApiDocument> => (await app.resolve(SwaggerService)).buildSpec();

/** The document of the same app built from the manifest the compiler writes for its controller. */
async function manifestDocumentOf(app: TestApp): Promise<IOpenApiDocument> {
  const fragment = await analyzePackage({ tsconfig: resolve(process.cwd(), 'tsconfig.json'), packageRoot: process.cwd(), schemaDerivation: false });
  app.container.uncache(MANIFEST.key);
  app.container.uncache(MANIFEST_SETTINGS.key);
  withManifest(testManifest({ controllers: fragment.controllers.filter((c) => c.className === 'PagedListController'), schemas: fragment.schemas }))(app.container);
  return documentOf(app);
}

describe('Swagger: paged lists and exports', function () {
  this.timeout(120000);

  let doc: IOpenApiDocument;
  let fromManifest: IOpenApiDocument;
  const get = (route: string, from = doc) => from.paths[`/paged/${route}`].get;

  before(async () => {
    const app = await appWith(CsvRenderer, OdsRenderer);
    doc = await documentOf(app);
    fromManifest = await manifestDocumentOf(app);
    await app.dispose();
  });

  it('documents the offset paging headers on a @Paged route', () => {
    const headers = get('orders').responses['200'].headers;
    expect(headers).to.have.all.keys('X-Total-Count', 'Content-Range', 'Link');
    expect(headers?.['X-Total-Count'].schema).to.deep.equal({ type: 'integer' });
  });

  it('documents only Link on a cursor list', () => {
    expect(get('feed').responses['200'].headers).to.have.all.keys('Link');
  });

  it('documents the search text as the only parameter of an export route', () => {
    expect(get('orders').parameters).to.have.length(1);
    expect(get('orders').parameters?.[0]).to.deep.include({ name: 'search', in: 'query', required: false, schema: { type: 'string', maxLength: 200 } });
  });

  it('offers the media type of every registered renderer next to the JSON reply', () => {
    expect(get('orders').responses['200'].content).to.deep.equal({
      'application/json': { schema: { type: 'array', items: { type: 'object' } } },
      'text/csv': { schema: { type: 'string' } },
      'application/vnd.oasis.opendocument.spreadsheet': { schema: { type: 'string', format: 'binary' } },
    });
  });

  it('offers the types a route names, as far as a renderer writes them', () => {
    expect(get('totals').responses['200'].content).to.deep.equal({ 'application/json': {}, 'text/csv': { schema: { type: 'string' } } });
  });

  it('keeps the example a route gives of its file', () => {
    expect(get('described').responses['200'].content?.['text/csv'].examples?.example_1.value).to.equal('Id,Name');
  });

  it('documents the 406 and the 400 of an export route', () => {
    for (const route of ['orders', 'totals']) {
      expect(get(route).responses['406'], route).to.deep.equal({ description: 'The Accept header names no type this route answers' });
      expect(get(route).responses['400'], route).to.deep.equal({ $ref: '#/components/responses/BadRequest' });
    }
    expect(get('feed').responses).to.have.all.keys('200');
  });

  it('documents the plain reply alone in an app without a renderer, which never exports', async () => {
    const app = await appWith();
    const plain = await documentOf(app);
    await app.dispose();
    expect(get('totals', plain).responses).to.deep.equal({ '200': { description: 'Successful response' } });
  });

  for (const route of ['orders', 'feed', 'totals', 'described']) {
    it(`documents ${route} the same from the manifest`, () => {
      const answers = (from: IOpenApiDocument) => {
        const { responses, parameters = [] } = get(route, from);
        const { headers, content = {} } = responses['200'];
        const schemas = Object.entries(content).map(([type, body]) => [type, type === 'application/json' ? 'rows' : body.schema]);
        return { statuses: Object.keys(responses), headers, schemas: Object.fromEntries(schemas), notAcceptable: responses['406'], parameters: parameters.map((p) => p.name) };
      };
      expect(fromManifest.openapi).to.equal('3.1.0');
      expect(answers(fromManifest)).to.deep.equal(answers(doc));
    });
  }
});
