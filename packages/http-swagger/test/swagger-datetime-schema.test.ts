import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { FromBody, ParameterType, RouteType } from '@spinajs/http';
import type { IRoute, IRouteParameter } from '@spinajs/http';
import type { SchemaProvider } from '@spinajs/validation';
import { OpenApiBuilder } from '../src/openapi-builder.js';
import type { IMethodDocumentation, IOpenApiOperation } from '../src/interfaces.js';

type AddedController = Parameters<OpenApiBuilder['addController']>[0];

/** Built without the DI container, which injects the schema providers a named type is looked up in and the body handler. */
class Builder extends OpenApiBuilder {
  protected override SchemaProviders: SchemaProvider[] = [];
  protected override BodyArg = new FromBody();
}

const DATE_TIME = { type: 'string', format: 'date-time' };

function param(Index: number, Type: ParameterType, Name: string, RuntimeType: unknown): IRouteParameter {
  return { Index, Type, Name, RuntimeType };
}

/** The operation of `POST /events/<path>` with these arguments and this documentation. */
function operation(params: IRouteParameter[], doc: Partial<IMethodDocumentation> = {}, path = 'events'): IOpenApiOperation | undefined {
  const route: IRoute = {
    Path: path,
    Type: RouteType.POST,
    InternalType: RouteType.POST,
    Method: 'create',
    Parameters: new Map(params.map((p) => [p.Index, p])),
    Middlewares: [],
    Policies: [],
    Options: {},
    Schema: null,
  };
  // A controller instance is built by the DI container; the builder reads only these fields.
  const controller = { name: 'EventsController', instance: { Descriptor: { BasePath: 'events', Routes: new Map([['create', route]]), Policies: [] } } } as unknown as AddedController;
  const builder = new Builder({ enabled: true, title: 't', version: '1' });
  builder.addController(controller, { className: 'EventsController', methods: { create: { params: {}, ...doc } } });
  return Object.values(builder.build().paths)[0]?.post;
}

describe('Swagger: DateTime documented as a date-time string', function () {
  it('documents a DateTime query argument', () => {
    const op = operation([param(0, ParameterType.FromQuery, 'since', DateTime)]);

    expect(op?.parameters?.[0].schema).to.deep.eq(DATE_TIME);
  });

  it('documents a query argument a @param {DateTime} tag types', () => {
    const op = operation([param(0, ParameterType.FromQuery, 'since', String)], { params: { since: { name: 'since', type: 'DateTime' } } });

    expect(op?.parameters?.[0].schema).to.deep.eq(DATE_TIME);
  });

  it('documents a DateTime path argument', () => {
    const op = operation([param(0, ParameterType.FromParams, 'at', DateTime)], {}, 'events/:at');

    expect(op?.parameters?.[0].schema).to.deep.eq(DATE_TIME);
  });

  it('documents a DateTime body field, beside another body argument and alone', () => {
    const both = operation([param(0, ParameterType.FromBody, 'at', DateTime), param(1, ParameterType.FromBody, 'note', String)]);
    const alone = operation([param(0, ParameterType.FromBody, 'at', DateTime)]);

    expect(both?.requestBody?.content['application/json'].schema?.properties?.at).to.deep.include(DATE_TIME);
    expect(alone?.requestBody?.content['application/json'].schema?.properties?.at).to.deep.eq(DATE_TIME);
  });

  it('documents a @returns {DateTime} tag and a declared DateTime return type', () => {
    const tagged = operation([], { returns: { type: 'DateTime' } });
    const declared = operation([], { returns: { schema: { type: 'object', description: 'DateTime' } } });

    expect(tagged?.responses['200'].content?.['application/json'].schema).to.deep.eq(DATE_TIME);
    expect(declared?.responses['200'].content?.['application/json'].schema).to.deep.eq(DATE_TIME);
  });

  it('documents a DateTime property of a returned list', () => {
    const op = operation([], { returns: { schema: { type: 'array', items: { type: 'object', properties: { at: { type: 'object', description: 'DateTime' } } } } } });

    expect(op?.responses['200'].content?.['application/json'].schema?.items?.properties?.at).to.deep.eq(DATE_TIME);
  });
});
