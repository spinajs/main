import 'mocha';
import { expect } from 'chai';
import { FromBody, IRoute, IRouteParameter, ParameterType, RouteType } from '@spinajs/http';
import { OpenApiBuilder } from '../src/openapi-builder.js';
import type { IMethodDocumentation, ISwaggerCacheEntry } from '../src/interfaces.js';

/** Built without the DI container, which injects the body handler. */
class Builder extends OpenApiBuilder {
  protected override BodyArg: FromBody = new FromBody();
}

/** The 400 an operation gets because RouteArgs refuses an argument, built on a directly constructed builder. */
describe('Swagger implied 400 of an operation that reads arguments', function () {
  const CONTROLLER = 'ImpliedController';

  const param = (Index: number, Type: string, Name: string, Options?: unknown): IRouteParameter => ({ Index, Type, Name, RuntimeType: String, Options }) as IRouteParameter;

  function build(routes: Array<{ method: string; type?: RouteType; params: IRouteParameter[]; doc?: Partial<IMethodDocumentation> }>) {
    const descriptorRoutes = new Map<string, IRoute>(
      routes.map((r) => [
        r.method,
        {
          Path: r.method,
          InternalType: r.type ?? RouteType.POST,
          Type: r.type ?? RouteType.POST,
          Method: r.method,
          Parameters: new Map(r.params.map((p) => [p.Index, p])),
          Middlewares: [],
          Policies: [],
          Options: {},
          Schema: null,
        },
      ]),
    );
    const controller = { name: CONTROLLER, instance: { Descriptor: { BasePath: 'implied', Routes: descriptorRoutes, Policies: [] } } } as unknown as Parameters<OpenApiBuilder['addController']>[0];
    const methods: Record<string, IMethodDocumentation> = {};
    for (const r of routes) if (r.doc) methods[r.method] = { params: {}, ...r.doc };
    const docCache: ISwaggerCacheEntry = { className: CONTROLLER, methods };
    const builder = new Builder({ enabled: true, title: 'implied', version: '1.0.0' });
    builder.addController(controller, docCache);
    return builder.build() as unknown as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
      components: { responses: Record<string, { description: string }> };
    };
  }

  it('lets a later JSDoc @response 400 text describe the BadRequest component an earlier route registered by implication', () => {
    const spec = build([
      { method: 'first', params: [param(0, ParameterType.FromBody, 'name')] },
      { method: 'second', params: [param(0, ParameterType.FromBody, 'name')], doc: { responses: { '400': { description: 'Custom text' } } } },
    ]);

    expect(spec.paths['/implied/first'].post.responses['400']).to.deep.equal({ $ref: '#/components/responses/BadRequest' });
    expect(spec.paths['/implied/second'].post.responses['400']).to.deep.equal({ $ref: '#/components/responses/BadRequest' });
    expect(spec.components.responses.BadRequest.description).to.equal('Custom text');
  });

  it('keeps the first JSDoc @response 400 text over a later one', () => {
    const spec = build([
      { method: 'first', params: [], doc: { responses: { '400': { description: 'First text' } } } },
      { method: 'second', params: [], doc: { responses: { '400': { description: 'Second text' } } } },
    ]);

    expect(spec.components.responses.BadRequest.description).to.equal('First text');
  });

  it('adds no 400 for @UserAgent() and @Referer(), which RouteArgs never refuses', () => {
    const spec = build([{ method: 'agent', type: RouteType.GET, params: [param(0, ParameterType.UserAgent, 'agent'), param(1, ParameterType.Referer, 'referer')] }]);

    expect(spec.paths['/implied/agent'].get.responses).to.not.have.property('400');
  });

  it('adds the 400 for a @FromModel key read from the body', () => {
    const spec = build([{ method: 'byBody', params: [param(0, 'FromDbModel', 'slide', { paramType: ParameterType.FromBody, paramField: 'slideId' })] }]);

    expect(spec.paths['/implied/byBody'].post.responses['400']).to.deep.equal({ $ref: '#/components/responses/BadRequest' });
  });
});
