import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { FromBody, ParameterType, RouteType } from '@spinajs/http';
import { SchemaProvider } from '@spinajs/validation';
import type { IRoute, IRouteParameter } from '@spinajs/http';
import { OpenApiBuilder } from '../src/openapi-builder.js';
import type { IOpenApiDocument, IOpenApiSchema } from '../src/interfaces.js';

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

type Arg = Pick<IRouteParameter, 'Type' | 'Name' | 'RuntimeType' | 'Options'>;

/** `@AsModel('note') note: Note` of orm-http: read from `req.body.note`, whatever other body arguments the route has. */
const NOTE_KEY: Arg = { Type: 'AsDbModel', Name: 'note', RuntimeType: Note, Options: { field: 'note' } };

/** The document of a POST route with these arguments, in this order, and `@param` texts by argument name. */
function documentOf(args: Arg[], params: Record<string, { name: string; description: string }> = {}): IOpenApiDocument {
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
  builder.addController(controller, { className: 'OrdersController', methods: { create: { params } } });
  return builder.build();
}

const bodySchema = (...args: Arg[]): IOpenApiSchema | undefined => documentOf(args).paths['/orders/orders'].post.requestBody?.content['application/json'].schema;

describe('Swagger: the only @Body() argument next to other body arguments', function () {
  it('documents the only @Body() as the whole body, as FromBody counts only @Body() arguments', () => {
    const schema = bodySchema({ Type: ParameterType.FromBody, Name: 'order', RuntimeType: Order }, NOTE_KEY);

    expect(schema?.allOf?.[0]).to.deep.eq({ $ref: '#/components/schemas/Order' });
    expect(schema?.allOf?.[1]?.properties).to.have.keys(['note']);
    expect(schema).to.not.have.property('properties');
  });

  it("registers the root's component and describes the body by its @param", () => {
    const document = documentOf([{ Type: ParameterType.FromBody, Name: 'order', RuntimeType: Order }, NOTE_KEY], { order: { name: 'order', description: 'The order to place' } });

    expect(document.paths['/orders/orders'].post.requestBody?.description).to.eq('The order to place');
    expect(document.components?.schemas).to.have.property('Order');
  });

  it('documents a root that is no object alone: the other arguments cannot be sent next to it', () => {
    const schema = bodySchema({ Type: ParameterType.FromBody, Name: 'items', RuntimeType: Array }, NOTE_KEY);

    expect(schema?.type).to.eq('array');
    expect(schema).to.not.have.property('allOf');
  });

  it('keeps two @Body() arguments as fields of their names', () => {
    const schema = bodySchema({ Type: ParameterType.FromBody, Name: 'order', RuntimeType: Order }, { Type: ParameterType.FromBody, Name: 'note', RuntimeType: Note });

    expect(schema?.properties).to.have.keys(['order', 'note']);
    expect(schema).to.not.have.property('allOf');
  });

  it('keeps the only @Body() read as one value a field of its name', () => {
    const schema = bodySchema({ Type: ParameterType.FromBody, Name: 'at', RuntimeType: DateTime }, NOTE_KEY);

    expect(schema?.properties).to.have.keys(['at', 'note']);
    expect(schema).to.not.have.property('allOf');
  });
});
