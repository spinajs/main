import { expect } from 'chai';
import type { ParamWire } from '@spinajs/manifest';
import { ContentDigestArg, ExportRequestArg, ParameterType, RequestStreamArg } from '@spinajs/http';
import { createContext } from '../../src/context.js';
import { extractControllers } from '../../src/extractors/controllers.js';
import { fixtureProgram } from '../helpers/fixture-programs.js';
import { PARAM_KINDS } from '../../src/extractors/controllers.js';
import { hasWireRule } from '../../src/extractors/wire.js';

describe('route argument wire format', () => {
  const unit = fixtureProgram('unit');
  const ctx = createContext(unit, 'unit', 'test/fixtures/unit');
  const [wire] = extractControllers(ctx, unit.sourceFiles.find((f) => f.fileName.endsWith('route-wire.ts'))!);
  const wireOf = (handler: string): Record<string, ParamWire | undefined> =>
    Object.fromEntries(wire.routes.find((r) => r.handler === handler)!.params.map((p) => [p.name, p.wire]));

  it('@Query: a primitive, literal union, enum or hydrated DateTime is a value, anything else is JSON under the parameter name', () => {
    expect(wireOf('query')).to.deep.equal({
      query: { in: 'query', name: 'query', shape: 'json' },
      dto: { in: 'query', name: 'dto', shape: 'json' },
      page: { in: 'query', name: 'page', shape: 'value' },
      verbose: { in: 'query', name: 'verbose', shape: 'value' },
      color: { in: 'query', name: 'color', shape: 'value' },
      mode: { in: 'query', name: 'mode', shape: 'value' },
      mixed: { in: 'query', name: 'mixed', shape: 'json' },
      ids: { in: 'query', name: 'ids', shape: 'json' },
      at: { in: 'query', name: 'at', shape: 'value' },
      h: { in: 'query', name: 'h', shape: 'value' },
    });
  });

  it('reports a custom hydrator as undecided instead of guessing silently', () => {
    expect(ctx.diagnostics.filter((d) => d.code === 'CMP005').map((d) => d.message)).to.deep.equal([
      'h is converted by CustomHydrator, which receives the raw string; the manifest records it as a plain value',
    ]);
  });

  it('whole-container arguments carry no name', () => {
    expect(wireOf('fields')).to.deep.equal({
      q: { in: 'query', shape: 'whole' },
      p: { in: 'path', shape: 'whole' },
      h: { in: 'header', shape: 'whole' },
      b: { in: 'body', shape: 'whole' },
      raw: { in: 'body', shape: 'whole' },
      xml: { in: 'body', shape: 'whole' },
      form: { in: 'multipart', shape: 'whole' },
    });
  });

  it('records the options of @BodyField, as of @Body', () => {
    const body = wire.routes.find((r) => r.handler === 'fields')!.params.find((p) => p.name === 'b');
    expect(body?.options).to.deep.equal({ required: true });
  });

  it('url params follow the type rule; @PKey and @Uuid can move to another location', () => {
    expect(wireOf('params')).to.deep.equal({
      id: { in: 'path', name: 'id', shape: 'value' },
      p: { in: 'path', name: 'p', shape: 'json' },
      key: { in: 'path', name: 'key', shape: 'value' },
      uuid: { in: 'query', name: 'uuid', shape: 'value' },
    });
  });

  it('a header is keyed by the decorator argument, lower-cased, else by the parameter name', () => {
    expect(wireOf('headers')).to.deep.equal({
      tenant: { in: 'header', name: 'x-tenant', shape: 'value' },
      token: { in: 'header', name: 'token', shape: 'value' },
      json: { in: 'header', name: 'x-json', shape: 'json' },
      session: { in: 'cookie', name: 'session', shape: 'value' },
    });
  });

  it('@Body: a single object body is the whole body; several or a primitive are fields', () => {
    expect(wireOf('one')).to.deep.equal({ body: { in: 'body', shape: 'whole' } });
    expect(wireOf('two')).to.deep.equal({ a: { in: 'body', name: 'a', shape: 'field' }, b: { in: 'body', name: 'b', shape: 'field' } });
    expect(wireOf('prim')).to.deep.equal({ email: { in: 'body', name: 'email', shape: 'field' } });
  });

  it('@Body: a single value-hydrated argument (DateTime, a hydrator with static ReadsValue = true) is a field, as FromBody reads it', () => {
    expect(wireOf('dateBody')).to.deep.equal({ at: { in: 'body', name: 'at', shape: 'field' } });
    expect(wireOf('valueBody')).to.deep.equal({ price: { in: 'body', name: 'price', shape: 'field' } });
    expect(wireOf('inheritedValueBody')).to.deep.equal({ s: { in: 'body', name: 's', shape: 'field' } });
    expect(wireOf('overriddenValueBody')).to.deep.equal({ s: { in: 'body', shape: 'whole' } });
    expect(wireOf('emittedValueBody')).to.deep.equal({ s: { in: 'body', name: 's', shape: 'field' } });
    expect(wireOf('sourceValueBody')).to.deep.equal({ c: { in: 'body', name: 'c', shape: 'field' } });
    expect(wireOf('inheritedHydratorBody')).to.deep.equal({ u: { in: 'body', name: 'u', shape: 'field' } });
    expect(wireOf('hydratedBody')).to.deep.equal({ h: { in: 'body', shape: 'whole' } });
  });

  it('@Body counts every FromBody argument, @PKey and @Uuid(ParameterType.FromBody) included, as FromBody.extract does', () => {
    expect(wireOf('keyedBody')).to.deep.equal({
      dto: { in: 'body', name: 'dto', shape: 'field' },
      id: { in: 'body', name: 'id', shape: 'field' },
      uuid: { in: 'body', name: 'uuid', shape: 'field' },
    });
  });

  it('files and form fields are multipart parts under the parameter name', () => {
    expect(wireOf('files')).to.deep.equal({
      avatar: { in: 'multipart', name: 'avatar', shape: 'value' },
      photos: { in: 'multipart', name: 'photos', shape: 'value', multiple: true },
      csv: { in: 'multipart', name: 'csv', shape: 'value' },
      json: { in: 'multipart', name: 'json', shape: 'value' },
      title: { in: 'multipart', name: 'title', shape: 'value' },
      tags: { in: 'multipart', name: 'tags', shape: 'value', multiple: true },
      meta: { in: 'multipart', name: 'meta', shape: 'json' },
    });
  });

  it('a file argument of an array type takes every part under its name', () => {
    expect(wireOf('fileArrays')).to.deep.equal({
      many: { in: 'multipart', name: 'many', shape: 'value', multiple: true },
      jsons: { in: 'multipart', name: 'jsons', shape: 'value', multiple: true },
    });
  });

  it('a built-in constructor such as Date is a plain value: the server hands over the raw string', () => {
    expect(wireOf('dates')).to.deep.equal({
      since: { in: 'query', name: 'since', shape: 'value' },
      at: { in: 'header', name: 'x-at', shape: 'value' },
      tags: { in: 'query', name: 'tags', shape: 'value' },
    });
  });

  it('a url param named _x binds the :x placeholder when only that one is in the path', () => {
    expect(wireOf('under')).to.deep.equal({ _id: { in: 'path', name: 'id', shape: 'value' }, _key: { in: 'path', name: '_key', shape: 'value' } });
  });

  it('every parameter decorator has a wire rule or is listed as not sent', () => {
    expect(Object.keys(PARAM_KINDS).filter((d) => !hasWireRule(d))).to.deep.equal([]);
  });

  it('injected and user-agent arguments are not sent', () => {
    const none = { in: 'none', shape: 'whole' };
    expect(wireOf('injected')).to.deep.equal({ svc: none, req: none, res: none, ip: none, ua: none });
  });

  it('records as kind the ParameterType the runtime registers each argument under', () => {
    const kindsOf = (handler: string): Record<string, string> => Object.fromEntries(wire.routes.find((r) => r.handler === handler)!.params.map((p) => [p.name, p.kind]));
    expect(kindsOf('fields')).to.include({ xml: 'FromXmlRouteArgs', raw: 'RawBodyRouteArgs', q: 'QueryFieldRouteArgs' });
    expect(kindsOf('injected')).to.deep.equal({ svc: 'FromDi', req: 'ArgAsRequest', res: 'ArgAsResponse', ip: 'IpRouteArgs', ua: 'UserAgentRouteArgs' });
    expect(kindsOf('params')).to.include({ key: 'FromParams', uuid: 'FromQuery' });
    expect(kindsOf('keyedBody')).to.deep.equal({ dto: 'FromBody', id: 'FromBody', uuid: 'FromBody' });
    expect(kindsOf('models')).to.deep.equal({ id: 'FromDbModel', q: 'FromDbModel', body: 'AsDbModel' });
  });

  it('every default kind is an http ParameterType value, an http route-arg type or an orm-http route-arg type', () => {
    const runtime = new Set<unknown>([...Object.values(ParameterType), RequestStreamArg.name, ContentDigestArg.name, ExportRequestArg.name, 'AsDbModel', 'FromDbModel']);
    expect(Object.entries(PARAM_KINDS).filter(([, kind]) => !runtime.has(kind))).to.deep.equal([]);
  });

  it('orm-http @FromModel reads a key, @AsModel a body like @Body', () => {
    expect(wireOf('models')).to.deep.equal({
      id: { in: 'path', name: 'id', shape: 'value' },
      q: { in: 'query', name: 'postId', shape: 'value' },
      body: { in: 'body', shape: 'whole' },
    });
    expect(wireOf('asModels')).to.deep.equal({
      a: { in: 'body', name: 'first', shape: 'field' },
      b: { in: 'body', name: 'b', shape: 'field' },
      c: { in: 'header', name: 'h', shape: 'json' },
    });
  });

  it('reads one value of the body through a value class or a hydrator without a name', () => {
    const [unnamed] = extractControllers(ctx, unit.sourceFiles.find((f) => f.fileName.endsWith('/unnamed-values.ts'))!);
    expect(unnamed.routes.map((r) => r.params[0].wire)).to.deep.equal([
      { in: 'body', name: 'price', shape: 'field' },
      { in: 'body', name: 'price', shape: 'field' },
      { in: 'body', name: 'price', shape: 'field' },
    ]);
  });
});
