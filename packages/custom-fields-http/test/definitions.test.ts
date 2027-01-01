import 'mocha';
import type { AddressInfo } from 'node:net';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { AuthorizationModel, AuthzService } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { PrincipalSource } from '@spinajs/authz-http';
import { FakeRbacModel, testHost, userPrincipal } from '@spinajs/authz-testing';
import { CHOICE_VALUE, CUSTOM_FIELD_KEY, CUSTOM_FIELD_TYPES, CustomFieldDefinitions } from '@spinajs/custom-fields';
import { InvalidOperation } from '@spinajs/exceptions';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import '@spinajs/intl-http';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/tenancy-http';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CHOICE_PATTERN, KEY_PATTERN, TYPE_NAMES } from '../src/dto.js';
import { Customer, serverConfig } from './fixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const COLOR = {
  key: 'color',
  type: 'enum',
  labels: { en: 'Color', pl: 'Kolor' },
  options: { choices: [{ value: 'red', labels: { en: 'Red', pl: 'Czerwony' } }, { value: 'blue', labels: { en: 'Blue' } }] },
  filterable: true,
};

/** `x-user: <id>` signs the request in, as a member of both tenants. */
class HeaderPrincipalSource extends PrincipalSource {
  public readonly name = 'test-header';
  public readonly order = 0;

  public authenticate(req: Request): Promise<Principal | null> {
    const id = req.headers['x-user'];
    return Promise.resolve(typeof id === 'string' ? userPrincipal(id, { attributes: { tenants: ['acme', 'globex'] } }) : null);
  }
}

const roles = { admin: ['custom-fields.definition:*'], reader: ['custom-fields.definition:read'] };
const ACME = { type: 'tenant', id: 'acme' };
const model = new FakeRbacModel({ roles, assignments: [...Object.keys(roles).map((role) => ({ subject: userPrincipal(role), role })), { subject: userPrincipal('acme-admin'), role: 'admin', scope: ACME }] });

function boot({ permissions, ...more }: { permissions?: object; [section: string]: unknown } = {}): Promise<TestApp> {
  const config = serverConfig();
  return createTestApp({
    config: {
      ...config,
      ...more,
      authz: { permissions: permissions ?? config.authz.permissions, models: [model.name], combine: { default: { algorithm: 'deny-overrides', models: [model.name] } } },
      intl: { defaultLocale: 'en', queryParameter: 'lang' },
    },
    register: (container) => {
      container.register(HeaderPrincipalSource).as(PrincipalSource);
      container.register(testHost.named(model.name, testHost.instance(model))).as(AuthorizationModel);
    },
  });
}

const ROUTES: [string, string, unknown?][] = [
  ['GET', 'cfx_customers'],
  ['POST', 'cfx_customers', COLOR],
  ['PATCH', 'cfx_customers/color', { required: true }],
  ['DELETE', 'cfx_customers/color'],
];
const WRITES = ROUTES.slice(1);

/** Serves a new app for each test of the describe. */
function useServer(config?: Record<string, unknown>) {
  let app: TestApp;
  let server: HttpServer;
  beforeEach(async () => {
    app = await boot(config);
    await migrateTestDatabase(app.container);
    await app.resolve(fsService);
    await app.resolve(Controllers);
    server = await app.resolve(HttpServer);
    await server.start();
  });
  afterEach(async () => {
    await server.stop();
    await app.dispose();
  });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { 'x-user': 'admin' }) => {
    const response = await fetch(`http://127.0.0.1:${(server.Server.address() as AddressInfo).port}/custom-fields/${path}`, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: (text === '' ? undefined : JSON.parse(text)) as unknown };
  };
  return { call, service: () => app.resolve(CustomFieldDefinitions) };
}

describe('custom field definitions over HTTP', function () {
  this.timeout(60000);

  const { call, service } = useServer();

  it('defines a field and answers what a form and a list need, in the language of the request', async () => {
    const english = {
      ...{ key: 'color', type: 'enum', label: 'Color', labels: COLOR.labels },
      choices: [
        { value: 'red', label: 'Red' },
        { value: 'blue', label: 'Blue' },
      ],
      options: COLOR.options,
      ...{ required: false, default: null, filterable: true, sortable: false, searchable: false, position: 1 },
      ...{ column: 'meta.color', operators: ['eq', 'neq', 'in', 'nin', 'isnull', 'notnull'] },
    };
    expect(await call('POST', 'cfx_customers', COLOR)).to.deep.eq({ status: 200, body: english });
    expect(await call('GET', 'cfx_customers', undefined, { 'x-user': 'reader' })).to.deep.eq({ status: 200, body: [english] });

    const [red, blue] = english.choices;
    const polish = { ...english, label: 'Kolor', choices: [{ ...red, label: 'Czerwony' }, blue] };
    expect(await call('GET', 'cfx_customers?lang=pl')).to.deep.eq({ status: 200, body: [polish] });
  });

  it('answers the options of a field, the first label without one in a known language, and the fields in order', async () => {
    await call('POST', 'cfx_customers', { key: 'size', type: 'integer', labels: { de: 'Maße' }, options: { min: 1, max: 5 }, default: 3, position: 2 });
    await call('POST', 'cfx_customers', { key: 'note', type: 'text', labels: { en: 'Note' }, position: 1 });
    const { body } = await call('GET', 'cfx_customers?lang=pl');
    expect(body).to.have.length(2);
    expect(body).to.have.nested.property('[0].key', 'note');
    expect(body).to.have.deep.nested.property('[0].operators', []);
    expect(body).to.have.nested.property('[1]').that.deep.includes({ key: 'size', label: 'Maße', default: 3, options: { min: 1, max: 5 } });
  });

  it('renames and removes a field', async () => {
    await call('POST', 'cfx_customers', COLOR);
    const renamed = await call('PATCH', 'cfx_customers/color', { key: 'paint', required: true });
    expect(renamed).to.have.property('status', 200);
    expect(renamed.body).to.deep.include({ key: 'paint', required: true, column: 'meta.paint', labels: COLOR.labels });
    expect(await call('DELETE', 'cfx_customers/paint')).to.have.property('status', 200);
    expect(await call('GET', 'cfx_customers')).to.deep.eq({ status: 200, body: [] });
  });

  it('answers 409 for a taken key, and for a new type that cannot read the values until it is forced', async () => {
    await call('POST', 'cfx_customers', COLOR);
    expect(await call('POST', 'cfx_customers', COLOR)).to.have.property('status', 409);

    await Customer.insert({ Id: 1, Name: 'acme' });
    await (await Customer.getOrFail(1)).customFields().stage({ color: 'red' }).save();
    const change = { type: 'boolean', options: {} };
    const refused = await call('PATCH', 'cfx_customers/color', change);
    expect(refused.status).to.eq(409);
    expect(refused.body).to.have.property('code', 'custom-fields.values-unreadable');
    expect(await call('PATCH', 'cfx_customers/color', { ...change, force: true })).to.have.nested.property('body.type', 'boolean');
  });

  it('takes its own answer back as a change', async () => {
    await call('POST', 'cfx_customers', { key: 'note', type: 'string', labels: { en: 'Note' } });
    const { body } = await call('GET', 'cfx_customers');
    const [view] = body as Record<string, unknown>[];
    const labels = { en: 'Remark' };
    const changed = { ...view, label: 'Remark', labels };
    expect(await call('PATCH', 'cfx_customers/note', { ...view, labels })).to.deep.eq({ status: 200, body: changed });
    expect(await call('GET', 'cfx_customers')).to.deep.eq({ status: 200, body: [changed] });
  });

  it('does not call another failure of a change unreadable values', async () => {
    const definitions = await service();
    definitions.change = () => Promise.reject(new InvalidOperation('two models use one entity'));
    const { status, body } = await call('PATCH', 'cfx_customers/color', { required: true });
    expect(status).to.eq(500);
    expect(body).not.to.have.property('code');
  });

  it('answers 404 for an entity that no model uses and for an unknown field', async () => {
    for (const [method, path, body] of ROUTES) {
      expect(await call(method, path.replace('cfx_customers', 'nope'), body), method).to.have.property('status', 404);
    }
    expect(await call('PATCH', 'cfx_customers/nope', { required: true })).to.have.property('status', 404);
    expect(await call('DELETE', 'cfx_customers/nope')).to.have.property('status', 404);
  });

  it('answers 400 for a body that is no definition', async () => {
    const { key: _key, ...keyless } = COLOR;
    const { type: _type, ...typeless } = COLOR;
    const { labels: _labels, ...unlabelled } = COLOR;
    const bad = [undefined, {}, keyless, typeless, unlabelled, { ...COLOR, type: 'color' }, { ...COLOR, labels: {} }, { ...COLOR, key: 'Color' }, { ...COLOR, options: { choices: [{ value: 'red' }] } }, { ...COLOR, options: {} }, { ...COLOR, position: -1 }, { ...COLOR, position: 2 ** 31 }, { ...COLOR, options: { ...COLOR.options, colour: 1 } }];
    for (const body of bad) expect(await call('POST', 'cfx_customers', body), JSON.stringify(body)).to.have.property('status', 400);

    await call('POST', 'cfx_customers', COLOR);
    for (const body of [{ labels: 'Color' }, { type: 'color' }, { force: 'maybe' }, { type: 'text', sortable: true }]) {
      expect(await call('PATCH', 'cfx_customers/color', body), JSON.stringify(body)).to.have.property('status', 400);
    }
  });

  it('answers 401 without a principal and 403 without the permission', async () => {
    for (const [method, path, body] of ROUTES) {
      expect(await call(method, path, body, {}), method).to.have.property('status', 401);
      expect(await call(method, path, body, { 'x-user': 'nobody' }), method).to.have.property('status', 403);
    }
    for (const [method, path, body] of WRITES) {
      expect(await call(method, path, body, { 'x-user': 'reader' }), method).to.have.property('status', 403);
    }
  });

  it('refuses a write that another site sends', async () => {
    for (const [method, path, body] of WRITES) {
      expect(await call(method, path, body, { 'x-user': 'admin', 'Sec-Fetch-Site': 'cross-site' }), method).to.have.property('status', 403);
    }
    expect(await call('GET', 'cfx_customers')).to.deep.eq({ status: 200, body: [] });
  });
});

describe('custom field definitions in an app with tenants', function () {
  this.timeout(60000);

  const { call } = useServer({
    http: { port: 0, routes: { middlewares: ['TenantMiddleware'] } },
    tenancy: { tenants: [ACME.id, 'globex'].map((id) => ({ id, state: 'active' })), http: { resolvers: ['header'] } },
  });

  for (const tenant of ['globex', 'acme']) {
    for (const [method, path, body] of ROUTES) {
      it(`refuses ${method} in ${tenant} to a role that is held only at acme`, async () => {
        const admin = { 'x-user': 'admin', 'x-tenant': tenant };
        if (method !== 'POST') await call('POST', 'cfx_customers', COLOR, admin);
        const before = await call('GET', 'cfx_customers', undefined, admin);

        const refused = await call(method, path, body, { ...admin, 'x-user': 'acme-admin' });
        expect(refused).to.have.property('status', 403);
        expect(refused.body).to.have.property('permission', `custom-fields.definition:${method === 'GET' ? 'read' : 'write'}`);
        expect(await call('GET', 'cfx_customers', undefined, admin)).to.deep.eq(before);
      });
    }

    it(`lets a role that is held globally use every route in ${tenant}`, async () => {
      for (const [method, path, body] of [WRITES[0], ROUTES[0], ...WRITES.slice(1)]) {
        expect(await call(method, path, body, { 'x-user': 'admin', 'x-tenant': tenant }), method).to.have.property('status', 200);
      }
    });
  }
});

describe('the body schemas', () => {
  it('have the patterns and the types of the service', () => {
    expect(KEY_PATTERN).to.eq(CUSTOM_FIELD_KEY.source);
    expect(CHOICE_PATTERN).to.eq(CHOICE_VALUE.source);
    expect(TYPE_NAMES).to.deep.eq([...CUSTOM_FIELD_TYPES]);
  });
});

describe('the permissions of the definitions routes', function () {
  this.timeout(60000);

  it('come from the configuration of the package: without it the boot fails', async () => {
    const app = await boot({ permissions: {} });
    try {
      await app.resolve(fsService);
      await app.resolve(Controllers);
      await expect(app.container.resolve(AuthzService)).to.be.rejectedWith(/custom-fields\.definition:read/);
    } finally {
      await app.dispose();
    }
  });
});
