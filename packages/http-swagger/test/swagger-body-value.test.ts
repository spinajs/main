import 'mocha';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import { ArgHydrator, FromBody, Hydrator, ParameterType, RouteType } from '@spinajs/http';
import type { SchemaProvider } from '@spinajs/validation';
import type { IRoute, IRouteParameter } from '@spinajs/http';
import { OpenApiBuilder } from '../src/openapi-builder.js';
import type { IOpenApiSchema } from '../src/interfaces.js';

type AddedController = Parameters<OpenApiBuilder['addController']>[0];

/** Built without the DI container, which injects the schema providers a named type is looked up in and the body handler. */
class Builder extends OpenApiBuilder {
  protected override SchemaProviders: SchemaProvider[] = [];

  constructor(
    config: ConstructorParameters<typeof OpenApiBuilder>[0],
    protected override BodyArg: FromBody = new FromBody(),
  ) {
    super(config);
  }
}

/** An application's own body handler, registered `.as(FromBody)`, that reads every lone `@Body()` as one value. */
class EveryValueFromBody extends FromBody {
  public override readsValue(): boolean {
    return true;
  }
}

class CentsHydrator extends ArgHydrator {
  public static override readonly ReadsValue = true;

  public hydrate(input: unknown): Promise<unknown> {
    return Promise.resolve(input);
  }
}

@Hydrator(CentsHydrator)
class Cents {}

class OrderHydrator extends ArgHydrator {
  public hydrate(input: unknown): Promise<unknown> {
    return Promise.resolve(input);
  }
}

@Hydrator(OrderHydrator)
class Order {}

/** The JSON request body schema of a route whose only argument is `@Body(options) <name>: <type>`, or another body decorator. */
function bodySchema(RuntimeType: unknown, Name: string, Options?: { required?: boolean }, Type: ParameterType = ParameterType.FromBody, bodyArg?: FromBody): IOpenApiSchema | undefined {
  const param: IRouteParameter = { Index: 0, Type, Name, RuntimeType, Options };
  const route: IRoute = {
    Path: 'orders',
    Type: RouteType.POST,
    InternalType: RouteType.POST,
    Method: 'create',
    Parameters: new Map([[0, param]]),
    Middlewares: [],
    Policies: [],
    Options: {},
    Schema: null,
  };
  // A controller instance is built by the DI container; the builder reads only these fields.
  const controller = { name: 'OrdersController', instance: { Descriptor: { BasePath: 'orders', Routes: new Map([['create', route]]), Policies: [] } } } as unknown as AddedController;
  const builder = new Builder({ enabled: true, title: 't', version: '1' }, bodyArg);
  builder.addController(controller, { className: 'OrdersController', methods: { create: { params: {} } } });
  return builder.build().paths['/orders/orders'].post.requestBody?.content['application/json'].schema;
}

describe('Swagger: the only @Body() argument read as one value', function () {
  it('documents a lone @Body() date as the field of its name, as FromBody reads it', () => {
    const schema = bodySchema(DateTime, 'at');

    expect(schema?.type).to.eq('object');
    expect(Object.keys(schema?.properties ?? {})).to.deep.eq(['at']);
    expect(schema?.required).to.eq(undefined);
  });

  it('requires the field of a @Body({ required: true }) date', () => {
    expect(bodySchema(DateTime, 'at', { required: true })?.required).to.deep.eq(['at']);
  });

  it('documents a type whose hydrator declares ReadsValue as the field of its name', () => {
    expect(Object.keys(bodySchema(Cents, 'price')?.properties ?? {})).to.deep.eq(['price']);
  });

  it('keeps documenting a lone @BodyField() date as the whole body, as BodyField passes it', () => {
    expect(bodySchema(DateTime, 'at', undefined, ParameterType.BodyField)).to.not.have.nested.property('properties.at');
  });

  it('keeps documenting any other hydrated type as the whole body', () => {
    expect(bodySchema(Order, 'order')).to.not.have.nested.property('properties.order');
  });

  it("asks the application's FromBody handler, as the request does", () => {
    expect(Object.keys(bodySchema(Order, 'order', undefined, ParameterType.FromBody, new EveryValueFromBody())?.properties ?? {})).to.deep.eq(['order']);
  });
});
