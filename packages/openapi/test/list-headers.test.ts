import 'mocha';
import { expect } from 'chai';
import { createConfig, lintFromString } from '@redocly/openapi-core';
import { PagedMiddleware, PROBLEM_DETAILS_SCHEMA } from '@spinajs/http';
import type { PagedBy } from '@spinajs/http';
import type { Manifest, ParamEntry, RouteEntry, RoutePagination } from '@spinajs/manifest';
import type { OpenAPIV3_1 } from 'openapi-types';
import { manifestToOpenApi } from '../src/index.js';
import { appBasicManifest } from './support/fixture.js';

const options = { title: 'app-basic', version: '1.0.0', errorSchema: PROBLEM_DETAILS_SCHEMA };
const PATH = '/users/list';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const exported = (param: Pick<ParamEntry, 'options'> = {}): ParamEntry => ({
  index: 1,
  name: 'exported',
  kind: 'ExportRequestArg',
  runtimeType: { text: 'IExportRequest' },
  required: false,
  wire: { in: 'none', shape: 'whole' },
  ...param,
});

/** The headers `PagedMiddleware` documents, as OpenAPI writes them. */
const headersOf = (by: PagedBy) => Object.fromEntries(Object.entries(new PagedMiddleware(by).documentation().headers ?? {}).map(([name, { description, type }]) => [name, { description, schema: { type } }]));

describe('manifestToOpenApi: list headers and exports', () => {
  let manifest: Manifest;

  before(async () => {
    manifest = await appBasicManifest();
  });

  /** A copy of the manifest with `change` applied to `GET /users/list`, which answers `UserDto[]`. */
  function withList(change: (route: RouteEntry) => void): Manifest {
    const copy = structuredClone(manifest);
    const route = copy.controllers.flatMap((c) => c.routes).find((r) => r.fullPath === PATH);
    if (!route) throw new Error(`app-basic has no route ${PATH}`);
    change(route);
    return copy;
  }

  function responsesOf(change: (route: RouteEntry) => void, exportTypes?: string[]) {
    const responses = manifestToOpenApi(withList(change), { ...options, exportTypes }).paths?.[PATH]?.get?.responses;
    return responses as Record<string, OpenAPIV3_1.ResponseObject>;
  }

  const paged = (pagination: Pick<RoutePagination, 'kind' | 'wire'>) => (route: RouteEntry) => {
    route.pagination = { ...pagination, item: { text: 'UserDto' } };
  };

  const exporting = (param?: Pick<ParamEntry, 'options'>) => (route: RouteEntry) => {
    route.params.push(exported(param));
  };

  for (const kind of ['offset', 'cursor'] as const) {
    it(`documents the ${kind} paging headers in the words of @spinajs/http`, () => {
      expect(responsesOf(paged({ kind, wire: 'headers' }))['200'].headers).to.deep.equal(headersOf(kind));
    });
  }

  it('adds no header to a page that travels in the body', () => {
    expect(responsesOf(paged({ kind: 'offset' }))['200']).to.not.have.property('headers');
  });

  it('offers the types on offer next to the JSON reply, with the 406 and the 400 of an export', () => {
    const plain = responsesOf(() => undefined);
    const responses = responsesOf(exporting(), ['text/csv', XLSX]);
    expect(responses['200'].content).to.deep.equal({
      ...plain['200'].content,
      'text/csv': { schema: { type: 'string' } },
      [XLSX]: { schema: { type: 'string', format: 'binary' } },
    });
    expect(responses['406']).to.deep.equal({ description: 'The Accept header names no type this route answers' });
    expect(responses['400'].description).to.contain('http.export.maxRows');
    expect(responses['400'].content).to.have.all.keys('application/problem+json');
  });

  it('offers of the types a route names only those on offer', () => {
    const content = responsesOf(exporting({ options: { types: ['text/csv', 'application/pdf'] } }), ['text/csv', XLSX])['200'].content;
    expect(content).to.have.all.keys('application/json', 'text/csv');
  });

  it('offers the types a route names when nobody says what is on offer', () => {
    expect(responsesOf(exporting({ options: { types: ['text/csv'] } }))['200'].content).to.have.all.keys('application/json', 'text/csv');
  });

  it('counts a list of types the build read only in part as no list', () => {
    const partly = exporting({ options: { types: [null, 'text/csv'] } });
    expect(responsesOf(partly)).to.deep.equal(responsesOf(exporting()));
    expect(responsesOf(partly, ['text/csv', XLSX])['200'].content).to.have.all.keys('application/json', 'text/csv', XLSX);
  });

  it('documents no JSON body on a route that answers only a file', () => {
    const fileOnly = (route: RouteEntry) => {
      exporting()(route);
      route.returnType = { text: 'ExportResponse' };
    };
    expect(responsesOf(fileOnly, ['text/csv'])['200'].content).to.deep.equal({ 'text/csv': { schema: { type: 'string' } } });
  });

  it('adds nothing to a route that has no type to export', () => {
    const plain = responsesOf(() => undefined);
    expect(responsesOf(exporting())).to.deep.equal(plain);
    expect(responsesOf(exporting(), [])).to.deep.equal(plain);
    expect(responsesOf(exporting({ options: { types: ['application/pdf'] } }), ['text/csv'])).to.deep.equal(plain);
  });

  it('keeps the 400 and the 406 the route documents itself', () => {
    const responses = responsesOf(
      (route) => {
        exporting()(route);
        route.doc = { ...route.doc, responses: [{ status: 400, description: 'Bad filter' }, { status: 406, description: 'No such format' }] };
      },
      ['text/csv'],
    );
    expect(responses['400'].description).to.equal('Bad filter');
    expect(responses['406'].description).to.equal('No such format');
  });

  it('lints clean', async () => {
    const source = withList((route) => {
      paged({ kind: 'offset', wire: 'headers' })(route);
      exporting()(route);
    });
    const document = manifestToOpenApi(source, { ...options, exportTypes: ['text/csv', XLSX] });
    const config = await createConfig({ extends: ['minimal'] });
    const problems = await lintFromString({ source: JSON.stringify(document), absoluteRef: 'x.openapi.json', config });
    expect(problems.filter((p) => p.severity === 'error').map((p) => p.message)).to.deep.equal([]);
  });
});
