import 'mocha';
import { expect } from 'chai';
import { fsService } from '@spinajs/fs';
import { Controllers } from '@spinajs/http';
import { TabularRenderer } from '@spinajs/templates';
import { createTestApp, testManifest, withManifest } from '@spinajs/testing';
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

async function documentWith(...renderers: (typeof CsvRenderer)[]): Promise<IOpenApiDocument> {
  const app = await createTestApp({
    configuration: PagedListConfiguration,
    register: (container) => {
      // without a manifest of its own this app would get the controller listing of an earlier suite
      withManifest(testManifest(), 'off')(container);
      for (const renderer of renderers) container.register(renderer).as(TabularRenderer);
    },
    resolve: [fsService, Controllers],
  });
  try {
    return await (await app.resolve(SwaggerService)).buildSpec();
  } finally {
    await app.dispose();
  }
}

describe('Swagger: paged lists and exports', function () {
  this.timeout(30000);

  let doc: IOpenApiDocument;
  const get = (route: string, from = doc) => from.paths[`/paged/${route}`].get;

  before(async () => {
    doc = await documentWith(CsvRenderer, OdsRenderer);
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
    const totals = get('totals', await documentWith());
    expect(totals.responses).to.deep.equal({ '200': { description: 'Successful response' } });
  });
});
