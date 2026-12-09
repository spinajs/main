import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { FromBody, ParameterType, RouteType } from '@spinajs/http';
import { SchemaProvider } from '@spinajs/validation';
import type { IRoute, IRouteParameter } from '@spinajs/http';
import { OpenApiBuilder } from '../src/openapi-builder.js';
import type { IOpenApiSchema } from '../src/interfaces.js';

type AddedController = Parameters<OpenApiBuilder['addController']>[0];

const SCHEMAS: Record<string, Record<string, unknown>> = {
  Order: { type: 'object', properties: { id: { type: 'integer' } } },
  Note: { type: 'object', properties: { text: { type: 'string' } } },
};

class FakeSchemaProvider extends SchemaProvider {
  public getSchema(typeName: string): Record<string, unknown> | undefined {
    return SCHEMAS[typeName];
  }
}

/** Built without the DI container, which injects the schema providers and the body handler. */
class Builder extends OpenApiBuilder {
  protected override SchemaProviders: SchemaProvider[] = [new FakeSchemaProvider()];
  protected override BodyArg: FromBody = new FromBody();
}

class Order {}
class Note {}

/** The JSON request body schema of a POST route with these arguments, in this order. */
function bodySchema(...args: { Type: ParameterType; Name: string; RuntimeType: unknown }[]): IOpenApiSchema | undefined {
  const route: IRoute = {
    Path: 'orders',
    Type: RouteType.POST,
    InternalType: RouteType.POST,
    Method: 'create',
    Parameters: new Map(args.map((arg, Index): [number, IRouteParameter] => [Index, { Index, ...arg }])),
    Middlewares: [],
    Policies: [],
    Options: {},
    Schema: null,
  };
  // A controller instance is built by the DI container; the builder reads only these fields.
  const controller = { name: 'OrdersController', instance: { Descriptor: { BasePath: 'orders', Routes: new Map([['create', route]]), Policies: [] } } } as unknown as AddedController;
  const builder = new Builder({ enabled: true, title: 't', version: '1' });
  builder.addController(controller, { className: 'OrdersController', methods: { create: { params: {} } } });
  return builder.build().paths['/orders/orders'].post.requestBody?.content['application/json'].schema;
}

describe('Swagger: the only @Body() argument next to other body arguments', function () {
  it('documents the only @Body() as the whole body, as FromBody counts only @Body() arguments', () => {
    const schema = bodySchema({ Type: ParameterType.FromBody, Name: 'order', RuntimeType: Order }, { Type: ParameterType.BodyField, Name: 'note', RuntimeType: Note });

    expect(schema?.allOf?.[0]).to.deep.eq({ $ref: '#/components/schemas/Order' });
    expect(schema?.allOf?.[1]?.properties).to.have.keys(['note']);
    expect(schema).to.not.have.property('properties');
  });

  it('keeps two @Body() arguments as fields of their names', () => {
    const schema = bodySchema({ Type: ParameterType.FromBody, Name: 'order', RuntimeType: Order }, { Type: ParameterType.FromBody, Name: 'note', RuntimeType: Note });

    expect(schema?.properties).to.have.keys(['order', 'note']);
    expect(schema).to.not.have.property('allOf');
  });

  it('keeps the only @Body() read as one value a field of its name', () => {
    const schema = bodySchema({ Type: ParameterType.FromBody, Name: 'at', RuntimeType: DateTime }, { Type: ParameterType.BodyField, Name: 'note', RuntimeType: Note });

    expect(schema?.properties).to.have.keys(['at', 'note']);
    expect(schema).to.not.have.property('allOf');
  });
});
