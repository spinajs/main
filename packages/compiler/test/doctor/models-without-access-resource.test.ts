import 'mocha';
import { expect } from 'chai';
import { modelsWithoutAccessResource } from '../../src/doctor/rules/models-without-access-resource.js';
import { createContext } from '../../src/context.js';
import { extractControllers } from '../../src/extractors/controllers.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { fixture, controller, route, src } from './fixture.js';

const ctx = { cwd: '/fixture', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };
const invoice = { id: 'app:Invoice', className: 'Invoice', tableName: 'invoices', columns: [], relations: [], source: src('src/invoice.ts') };

describe('ORM001 models-without-access-resource', () => {
  it('reports FromDbModel params whose model is not an access resource', () => {
    const m = fixture({
      models: [invoice, { ...invoice, id: 'app:User', className: 'User', tableName: 'users', accessResource: 'user', source: src('src/user.ts') }],
      controllers: [controller({ className: 'Invoices', routes: [
        route({ handler: 'get', params: [{ index: 0, name: 'invoice', kind: 'FromDbModel', runtimeType: { text: 'Invoice' }, required: true }], source: src('src/invoices.ts', 20) }),
        route({ handler: 'owner', params: [{ index: 0, name: 'user', kind: 'FromDbModel', runtimeType: { text: 'User' }, required: true }] }),
        route({ handler: 'body', params: [{ index: 0, name: 'dto', kind: 'FromBody', runtimeType: { text: 'Invoice' }, required: true }] }),
      ] })],
    });
    expect(modelsWithoutAccessResource.run(m, ctx)).to.deep.equal([
      { code: 'ORM001', severity: 'warning', message: 'Invoice is loaded by Invoices.get (FromDbModel) but is not an @AccessResource', source: src('src/invoices.ts', 20) },
    ]);
  });

  it('reports @FromModel, which loads the model from the database, and not @AsModel, which builds it from the request', () => {
    const unit = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
    const [wire] = extractControllers(createContext(unit, 'unit', 'test/fixtures/unit'), unit.sourceFiles.find((f) => f.fileName.endsWith('route-wire.ts'))!);
    const post = { ...invoice, id: 'unit:PostModel', className: 'PostModel', tableName: 'posts' };
    const m = fixture({ models: [post], controllers: [{ ...wire, routes: wire.routes.filter((r) => r.handler === 'models' || r.handler === 'asModels') }] });
    expect(modelsWithoutAccessResource.run(m, ctx).map((d) => d.message)).to.deep.equal([
      'PostModel is loaded by WireController.models (FromDbModel) but is not an @AccessResource',
      'PostModel is loaded by WireController.models (FromDbModel) but is not an @AccessResource',
    ]);
  });

  it('unwraps array types', () => {
    const m = fixture({
      models: [invoice],
      controllers: [controller({ className: 'Invoices', routes: [
        route({ handler: 'many', params: [{ index: 0, name: 'all', kind: 'FromDbModel', runtimeType: { text: 'Array<Invoice>' }, required: true }] }),
      ] })],
    });
    expect(modelsWithoutAccessResource.run(m, ctx)).to.have.length(1);
  });

  it('finds a model by its id: a same-named model of another package neither hides it nor stands in for it', () => {
    const guarded = { ...invoice, id: 'billing:User', className: 'User', tableName: 'billing_users', accessResource: 'user', source: src('src/user.ts', 1, 'billing') };
    const plain = { ...invoice, id: 'app:User', className: 'User', tableName: 'users', source: src('src/user.ts') };
    const loads = (pkg: string, file: string) => [{ index: 0, name: 'user', kind: 'FromDbModel', runtimeType: { text: 'User', ref: { package: pkg, file, export: 'User' } }, required: true }];
    const routes = [route({ handler: 'own', params: loads('app', 'src/user.ts'), source: src('src/users.ts', 5) }), route({ handler: 'theirs', params: loads('billing', 'lib/user.js'), source: src('src/users.ts', 9) })];
    for (const models of [[plain, guarded], [guarded, plain]]) {
      const m = fixture({ models, controllers: [controller({ className: 'Users', routes })] });
      expect(modelsWithoutAccessResource.run(m, ctx)).to.deep.equal([
        { code: 'ORM001', severity: 'warning', message: 'User is loaded by Users.own (FromDbModel) but is not an @AccessResource', source: src('src/users.ts', 5) },
      ]);
    }
  });

  it("without a ref takes the route's own package, and reports nothing when two same-named models leave no way to choose", () => {
    const guarded = { ...invoice, id: 'billing:User', className: 'User', tableName: 'billing_users', accessResource: 'user', source: src('src/user.ts', 1, 'billing') };
    const plain = { ...invoice, id: 'app:User', className: 'User', tableName: 'users', source: src('src/user.ts') };
    const loads = [{ index: 0, name: 'user', kind: 'FromDbModel', runtimeType: { text: 'User' }, required: true }];
    const at = (pkg: string, line: number) => route({ handler: `in_${pkg}`, params: loads, source: src('src/users.ts', line, pkg) });
    for (const models of [[plain, guarded], [guarded, plain]]) {
      const m = fixture({ models, controllers: [controller({ className: 'Users', routes: [at('app', 5), at('billing', 9), at('other', 13)] })] });
      expect(modelsWithoutAccessResource.run(m, ctx)).to.deep.equal([
        { code: 'ORM001', severity: 'warning', message: 'User is loaded by Users.in_app (FromDbModel) but is not an @AccessResource', source: src('src/users.ts', 5) },
      ]);
    }
  });

  it("with a reference, looks in that package only: no finding when it lists no model of that name", () => {
    const plain = { ...invoice, id: 'app:User', className: 'User', tableName: 'users', source: src('src/user.ts') };
    const loads = [{ index: 0, name: 'user', kind: 'FromDbModel', runtimeType: { text: 'User', ref: { package: 'vendor', file: 'lib/user.js', export: 'User' } }, required: true }];
    const m = fixture({ models: [plain], controllers: [controller({ className: 'Users', routes: [route({ handler: 'vendor', params: loads, source: src('src/users.ts', 5) })] })] });
    expect(modelsWithoutAccessResource.run(m, ctx)).to.deep.equal([]);
  });

  it("without a reference and without a model in the route's package, takes the only model of that name", () => {
    const plain = { ...invoice, id: 'billing:User', className: 'User', tableName: 'users', source: src('src/user.ts', 1, 'billing') };
    const loads = [{ index: 0, name: 'user', kind: 'FromDbModel', runtimeType: { text: 'User' }, required: true }];
    const m = fixture({ models: [plain], controllers: [controller({ className: 'Users', routes: [route({ handler: 'other', params: loads, source: src('src/users.ts', 5, 'other') })] })] });
    expect(modelsWithoutAccessResource.run(m, ctx).map((d) => d.message)).to.deep.equal(['User is loaded by Users.other (FromDbModel) but is not an @AccessResource']);
  });
});
