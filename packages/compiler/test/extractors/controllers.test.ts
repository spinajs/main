import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractControllers } from '../../src/extractors/controllers.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('extractControllers', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/pkg-basic/tsconfig.json');
  const ctx = createContext(loaded, 'pkg-basic', 'test/fixtures/pkg-basic');
  const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('controller.ts'))!;
  const [users] = extractControllers(ctx, file);
  const route = (h: string) => users.routes.find((r) => r.handler === h)!;

  it('controller shell', () => {
    expect(users).to.deep.include({ id: 'pkg-basic:UsersController', className: 'UsersController', basePath: 'users', policies: [[{ type: 'AdminPolicy', options: ['strict'] }]], middlewares: [{ type: 'Audit', options: [] }] });
    expect(users.source).to.deep.equal({ file: 'src/controller.ts', line: 11, col: 1, package: 'pkg-basic' });
    expect(users.routes.map((r) => r.handler)).to.deep.equal(['get', 'create', 'remove', 'list', 'events', 'ping']);
    expect(users).to.not.have.property('access');
    expect(users).to.not.have.property('allowAnonymous');
  });
  it('GET :id with path and query params, Access, doc', () => {
    const r = route('get');
    expect(r).to.deep.include({ method: 'get', path: ':id', fullPath: '/users/:id', access: ['user:read'], policies: [[{ type: 'AccessPolicy', options: ['route'] }]] });
    expect(r.middlewares).to.deep.equal([{ type: 'AuthzFieldsMiddleware', options: [] }]);
    expect(r.params).to.deep.equal([
      { index: 0, name: 'id', kind: 'FromParams', runtimeType: { text: 'number', schema: 'spinajs/pkg-basic/UsersController_get_id', ref: { package: 'global', file: '', export: 'Number' } }, required: true, wire: { in: 'path', name: 'id', shape: 'value' } },
      { index: 1, name: 'verbose', kind: 'FromQuery', runtimeType: { text: 'boolean', schema: 'spinajs/pkg-basic/UsersController_get_verbose', ref: { package: 'global', file: '', export: 'Boolean' } }, required: false, wire: { in: 'query', name: 'verbose', shape: 'value' } },
    ]);
    expect(r.returnType).to.deep.equal({ text: 'UserDto', schema: 'spinajs/pkg-basic/UserDto' });
    expect(r.doc).to.deep.equal({ summary: 'Get one user', tags: ['users'], responses: [{ status: 404, description: 'not found' }] });
  });
  it('POST with required body, several permissions and options', () => {
    const r = route('create');
    expect(r.params[0]).to.deep.equal({ index: 0, name: 'body', kind: 'FromBody', runtimeType: { text: 'CreateUserDto', schema: 'spinajs/pkg-basic/CreateUserDto', ref: { package: 'pkg-basic', file: 'src/dto.ts', export: 'CreateUserDto' } }, required: true, options: { required: true }, wire: { in: 'body', shape: 'whole' } });
    expect(r.access).to.deep.equal(['user:create', 'user:update']);
    expect(r.middlewares).to.deep.equal([{ type: 'AuthzFieldsMiddleware', options: [] }]);
    expect(r.fullPath).to.equal('/users/create');
  });
  it('DELETE with inline schema hoisted, anonymous, policy group with config key', () => {
    const r = route('remove');
    expect(r.allowAnonymous).to.be.true;
    expect(r.policies).to.deep.equal([[{ type: 'AdminPolicy', options: [] }, { type: 'policies.admin', options: [] }]]);
    expect(r.params[0].schema).to.equal('spinajs/pkg-basic/UsersController.remove.id');
    expect(ctx.schemas['spinajs/pkg-basic/UsersController.remove.id']).to.deep.equal({ type: 'number', minimum: 1 });
    expect(r.returnType).to.deep.equal({ text: 'void' });
  });
  it('records derived schemas for body, query params and the response', () => {
    const body = route('create').params.find((p) => p.kind === 'FromBody')!;
    expect(body.runtimeType.schema).to.equal('spinajs/pkg-basic/CreateUserDto');
    expect(ctx.schemaRegistry.get('spinajs/pkg-basic/CreateUserDto')).to.deep.include({ type: 'object' });
    const list = route('list');
    expect(list.returnType.text).to.equal('UserDto[]');
    expect(list.returnType.schema).to.equal('spinajs/pkg-basic/UsersController_list_Response');
    expect(ctx.schemaRegistry.get('spinajs/pkg-basic/UsersController_list_Response')).to.deep.equal({
      $id: 'spinajs/pkg-basic/UsersController_list_Response',
      type: 'array',
      items: { $ref: 'spinajs/pkg-basic/UserDto' },
    });
  });
  it('leaves schema unset for void responses and bare wrappers', () => {
    expect(route('remove').returnType).to.deep.equal({ text: 'void' });
    expect(route('ping').returnType).to.deep.equal({ text: 'Ok' });
  });
  it('class-level Access and AllowAnonymous land on the controller, not the route', () => {
    const unit = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
    const unitCtx = createContext(unit, 'unit', 'test/fixtures/unit');
    const [open] = extractControllers(unitCtx, unit.sourceFiles.find((f) => f.fileName.endsWith('class-access.ts'))!);
    expect(open.access).to.deep.equal(['admin:all']);
    expect(open.allowAnonymous).to.be.true;
    expect(open.policies).to.deep.equal([[{ type: 'AccessPolicy', options: ['class'] }]]);
    expect(open.routes[0]).to.not.have.property('access');
    expect(open.routes[0]).to.not.have.property('allowAnonymous');
    expect(open.routes[0].fullPath).to.equal('/open/ping');
  });
  describe('@Public', () => {
    const unit = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
    const unitCtx = createContext(unit, 'unit', 'test/fixtures/unit');
    const extract = (name: string) => extractControllers(unitCtx, unit.sourceFiles.find((f) => f.fileName.endsWith(name))!);

    it('records the reason of a class decorator, found through an import alias', () => {
      const [probe] = extract('public-marker.ts');
      expect(probe.public).to.equal('infrastructure probes');
      expect(probe.routes[0]).to.not.have.property('public');
    });
    it('records the reason of a method decorator on the route only', () => {
      const [, mixed] = extract('public-marker.ts');
      expect(mixed).to.not.have.property('public');
      expect(mixed.routes.find((r) => r.handler === 'login')!.public).to.equal('credentials are the guard');
      expect(mixed.routes.find((r) => r.handler === 'other')).to.not.have.property('public');
    });
    it('ignores a Public that does not resolve to @spinajs/http', () => {
      const [fake] = extract('public-lookalike.ts');
      expect(fake).to.not.have.property('public');
      expect(fake.routes[0]).to.not.have.property('public');
    });
  });
  it('records the @security tag of a route as its security requirements', () => {
    const unit = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
    const [session] = extractControllers(createContext(unit, 'unit', 'test/fixtures/unit'), unit.sourceFiles.find((f) => f.fileName.endsWith('doc-security.ts'))!);
    const docOf = (handler: string) => session.routes.find((r) => r.handler === handler)!.doc;

    expect(docOf('whoami')).to.deep.equal({ description: 'Who is signed in', security: [{ cookieAuth: [] }] });
    expect(docOf('either')).to.deep.equal({ security: [{ cookieAuth: [] }, { bearerAuth: [] }] });
    expect(docOf('open')).to.deep.equal({ security: [] });
    expect(docOf('blank')).to.equal(undefined);
  });
  describe('@Deprecated', () => {
    const unit = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
    const unitCtx = createContext(unit, 'unit', 'test/fixtures/unit');
    const [legacy, partly, lookalike] = extractControllers(unitCtx, unit.sourceFiles.find((f) => f.fileName.endsWith('deprecated-marker.ts'))!);

    it('marks every route of a class decorator deprecated, found through an import alias', () => {
      expect(legacy.routes[0].doc).to.deep.equal({ deprecated: true });
    });
    it('marks a decorated route only, next to its own doc', () => {
      expect(partly.routes.find((r) => r.handler === 'old')!.doc).to.deep.equal({ deprecated: true });
      expect(partly.routes.find((r) => r.handler === 'current')!.doc).to.deep.equal({ description: 'Still served.' });
    });
    it('ignores a Deprecated that does not resolve to @spinajs/http', () => {
      expect(lookalike.routes[0]).to.not.have.property('doc');
    });
  });
});
