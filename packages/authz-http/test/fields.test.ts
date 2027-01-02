import 'mocha';
import { expect } from 'chai';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DI } from '@spinajs/di';
import { attachRowFields, authzStorage } from '@spinajs/authz';
import type { DecisionRequest } from '@spinajs/authz';
import { BaseController, BasePath, BasePolicy, Body, BodyField, ExportRequest, ExportResponse, FormField, Get, Ok, Patch, Policy, Req } from '@spinajs/http';
import type { IExportRequest, Request } from '@spinajs/http';
import { TabularRenderer } from '@spinajs/templates';
import type { ITabularColumn } from '@spinajs/templates';
import type { ScriptedVote } from '@spinajs/authz-testing';

import { Access, AuthzFieldTransformer, UnfilteredInput, fromParam } from '../src/index.js';
import { startApp, stopApp } from './support/app.js';
import type { TestApp } from './support/app.js';
import { createDomain } from './support/domain.js';
import type { TestDomain } from './support/domain.js';
import { registerHeaderSource } from './support/principals.js';

const D = 'fld';
const ROW = { id: 'u1', name: 'N', email: 'e@example.com', salary: 9, Password: 'hash', address: { city: 'C', zip: 'Z' } };
const USER = fromParam('id', 'user');

const script = { read: ['id', 'name', 'email', 'address.city'] as string[], write: ['name', 'address.city'] as string[] };

const votes = (req: DecisionRequest): ScriptedVote => {
  if (req.principal.id !== 'alice') return {};
  if (req.permission === 'user:read') return { permitWhen: { op: 'true' }, fields: { read: script.read } };
  if (req.permission === 'user:update') return { permitWhen: { op: 'true' }, fields: { write: script.write } };
  return { permitWhen: { op: 'true' } };
};

let rowsFlag: boolean | undefined;

type Row = Readonly<Record<string, unknown>>;

class CsvTestRenderer extends TabularRenderer {
  public get MediaType() {
    return 'text/csv';
  }

  public get Extension() {
    return '.csv';
  }

  public renderRows(columns: readonly ITabularColumn[], rows: AsyncIterable<Row>, out: Writable): Promise<void> {
    return pipeline(this.lines(columns, rows), out);
  }

  private async *lines(columns: readonly ITabularColumn[], rows: AsyncIterable<Row>) {
    yield columns.map((c) => c.key).join(',') + '\n';
    for await (const row of rows) yield columns.map((c) => this.cell(c, row) ?? '').map(String).join(',') + '\n';
  }
}

// every column of the row, and a cell computed from two of them
const COLUMNS: ITabularColumn[] = [{ key: 'id' }, { key: 'name' }, { key: 'salary' }, { key: 'Password' }, { key: 'label', value: (row) => [row.name, row.salary].map(String).join(':') }];
const FLAT = { id: 'u1', name: 'N', salary: 9, Password: 'hash' };

async function* stream(rows: readonly Row[]): AsyncGenerator<Row> {
  yield* rows;
}

const listed = (rows: readonly Row[], exported?: IExportRequest) => (exported ? new ExportResponse(stream(rows), COLUMNS, exported, 'users') : new Ok(rows));

class Passes extends BasePolicy {
  public isEnabled() {
    return true;
  }
  public async execute() {}
}

@BasePath('fld')
class FieldRoutes extends BaseController {
  @Get('users/:id')
  @Access('user:read', { domain: D, resource: USER, fields: 'filter' })
  public read() {
    return new Ok(structuredClone(ROW));
  }

  @Get('raw/:id')
  @Access('user:read', { domain: D, resource: USER })
  public raw() {
    return new Ok(structuredClone(ROW));
  }

  @Get('list')
  @Access('user:read', { domain: D, fields: 'filter' })
  public list() {
    return new Ok([structuredClone(ROW), Promise.resolve(structuredClone(ROW))]);
  }

  @Get('rows')
  @Access('user:read', { domain: D, fields: 'filter-rows' })
  public rows() {
    rowsFlag = authzStorage().getStore()?.AuthzRowFields;
    return new Ok([attachRowFields(structuredClone(ROW), ['id', 'salary', 'Password']), structuredClone(ROW)]);
  }

  @Get('exported')
  @Access('user:read', { domain: D, fields: 'filter' })
  public exported(@ExportRequest() exported?: IExportRequest) {
    return listed([FLAT, { ...FLAT, id: 'u2' }], exported);
  }

  @Get('exported-rows')
  @Access('user:read', { domain: D, fields: 'filter-rows' })
  public exportedRows(@ExportRequest() exported?: IExportRequest) {
    return listed([attachRowFields({ ...FLAT }, ['id', 'salary', 'Password']), FLAT], exported);
  }

  @Get('alt-exported')
  @Access('user:read', { domain: D, fields: 'filter' })
  @Policy(Passes)
  public alternativeExported(@ExportRequest() exported?: IExportRequest) {
    return listed([FLAT], exported);
  }

  @Patch('users/:id')
  @Access('user:update', { domain: D, resource: USER })
  public update(@Body() body: object) {
    return new Ok({ body });
  }

  @Patch('users/:id/fields')
  @Access('user:update', { domain: D, resource: USER })
  public updateFields(@Body() name: string, @Body() salary: number) {
    return new Ok({ name: name ?? null, salary: salary ?? null });
  }

  @Patch('multi/:id')
  @Access('user:update', { domain: D, resource: USER })
  public multi(@Body() name: string, @Body() roles: string[], @Body() user: object) {
    return new Ok({ name: name ?? null, roles: roles ?? null, user: user ?? null });
  }

  @Patch('form-roles/:id')
  @Access('user:update', { domain: D, resource: USER })
  public formRoles(@FormField() name: string, @FormField() roles: string[]) {
    return new Ok({ name: name ?? null, roles: roles ?? null });
  }

  @Patch('whole/:id')
  @Access('user:update', { domain: D, resource: USER })
  public whole(@BodyField() all: object, @Body() name: string) {
    return new Ok({ all, name: name ?? null });
  }

  @Patch('roles/:id')
  @Access('user:update', { domain: D, resource: USER })
  public roles(@Body() roles: string[]) {
    return new Ok({ roles: roles ?? null });
  }

  @Patch('field/:id')
  @Access('user:update', { domain: D, resource: USER })
  public bodyField(@BodyField() body: object) {
    return new Ok({ body });
  }

  @Patch('admin/:id')
  @Access('user:update', { domain: D, resource: USER })
  @UnfilteredInput('admins set passwords')
  public admin(@Body() body: object) {
    return new Ok({ body });
  }

  @Patch('open/:id')
  public open(@Body() body: object) {
    return new Ok({ body });
  }

  @Get('alt/:id')
  @Access('user:read', { domain: D, resource: USER, fields: 'filter' })
  @Policy(Passes)
  public alternative() {
    return new Ok(structuredClone(ROW));
  }

  @Get('alt-raw/:id')
  @Access('user:read', { domain: D, resource: USER })
  @Policy(Passes)
  public alternativeRaw() {
    return new Ok(structuredClone(ROW));
  }

  @Patch('alt/:id')
  @Access('user:update', { domain: D, resource: USER })
  @Policy(Passes)
  public alternativeWrite(@Body() body: object) {
    return new Ok({ body });
  }

  @Get('transform')
  @Access('user:read', { domain: D })
  public async transform(@Req() req: Request) {
    const transformer = (await DI.resolve(AuthzFieldTransformer)) as AuthzFieldTransformer;
    return new Ok(transformer.transform(structuredClone(ROW), req));
  }
}

describe('field filters (B17 http)', function () {
  this.timeout(30000);

  let app: TestApp;
  let domain: TestDomain;
  let unregisterSource: () => void;

  let rejecting = false;

  // The filters read the fields config the domain's service booted with.
  const bootDomain = async (fields?: Record<string, unknown>) => {
    await domain?.dispose();
    domain = await createDomain(D, { permissions: { 'user:read': { fields: true }, 'user:update': { fields: true } }, model: { votes, capabilities: { fields: true } }, ...(fields ? { domain: { fields } } : {}) });
  };

  before(async () => {
    unregisterSource = registerHeaderSource();
    DI.register(CsvTestRenderer).as(TabularRenderer);
    app = await startApp({ controllers: [FieldRoutes] });
    await bootDomain();
  });

  after(async () => {
    await domain?.dispose();
    await stopApp();
    DI.unregister(CsvTestRenderer);
    unregisterSource();
  });

  afterEach(async () => {
    script.read = ['id', 'name', 'email', 'address.city'];
    script.write = ['name', 'address.city'];
    if (rejecting) await bootDomain();
    rejecting = false;
  });

  const reject = async () => {
    rejecting = true;
    await bootDomain({ write: { mode: 'reject' } });
  };

  describe('output', () => {
    it("@Access(…, { fields: 'filter' }) keeps only readable fields, nested ones included", async () => {
      const res = await app.request().get('/fld/users/u1').set('x-user', 'alice');

      expect(res.status).to.eq(200);
      expect(res.body).to.deep.eq({ id: 'u1', name: 'N', email: 'e@example.com', address: { city: 'C' } });
    });

    it('drops authz.fields.neverRead even under *', async () => {
      script.read = ['*'];
      const res = await app.request().get('/fld/users/u1').set('x-user', 'alice');

      expect(res.body).to.include({ name: 'N', salary: 9 });
      expect(res.body).to.not.have.property('Password');
    });

    it('filters every element of a list, promises resolved', async () => {
      const res = await app.request().get('/fld/list').set('x-user', 'alice');

      expect(res.body).to.have.length(2);
      for (const row of res.body) expect(row).to.not.have.property('salary');
    });

    it("fields: 'filter-rows' filters each row by its own field set, minus neverRead, and asks authz-orm for row sets", async () => {
      rowsFlag = undefined;
      const res = await app.request().get('/fld/rows').set('x-user', 'alice');

      expect(res.status).to.eq(200);
      expect(res.body).to.deep.eq([
        { id: 'u1', salary: 9 },
        { id: 'u1', name: 'N', email: 'e@example.com', address: { city: 'C' } },
      ]);
      expect(rowsFlag).to.eq(true);
    });

    it("leaves the response alone without fields: 'filter'", async () => {
      const res = await app.request().get('/fld/raw/u1').set('x-user', 'alice');

      expect(res.body).to.have.property('salary', 9);
    });

    it('drops neverRead from a response another policy group admitted', async () => {
      const res = await app.request().get('/fld/alt/u1').set('x-user', 'carol');

      expect(res.status).to.eq(200);
      expect(res.body).to.have.property('salary', 9);
      expect(res.body).to.not.have.property('Password');
    });

    it('x-data-transform: authz-fields drops neverRead for a caller without a login that another policy group admitted', async () => {
      const res = await app.request().get('/fld/alt-raw/u1').set('x-data-transform', 'authz-fields');

      expect(res.status).to.eq(200);
      expect(res.body).to.have.property('salary', 9);
      expect(res.body).to.not.have.property('Password');
    });

    it('AuthzFieldTransformer applies the same filter to data it is given', async () => {
      const res = await app.request().get('/fld/transform').set('x-user', 'alice');

      expect(res.body).to.not.have.property('salary');
      expect(res.body).to.have.property('name', 'N');
    });
  });

  describe('output of an export', () => {
    /** The filled cells of each line, which JSON has as the fields of each row. */
    const exported = async (path: string, user = 'alice') => {
      const res = await app.request().get(`/fld/${path}`).set('x-user', user).set('Accept', 'text/csv, application/json;q=0.5').buffer(true);
      expect([res.status, res.type], res.text).to.deep.eq([200, 'text/csv']);
      const [head, ...lines]: string[][] = res.text.trimEnd().split('\n').map((line) => line.split(','));
      return lines.map((cells): Row => Object.fromEntries(head.map((key, i) => [key, cells[i]] as const).filter(([, cell]) => cell !== '')));
    };
    const json = async (path: string, user = 'alice'): Promise<Row[]> => {
      const rows: Row[] = (await app.request().get(`/fld/${path}`).set('x-user', user)).body;
      return rows;
    };

    it('writes the granted fields only, as JSON does, and computes a cell from them', async () => {
      script.read = ['id', 'name'];

      expect(await json('exported')).to.deep.eq([{ id: 'u1', name: 'N' }, { id: 'u2', name: 'N' }]);
      expect(await exported('exported')).to.deep.eq([{ id: 'u1', name: 'N', label: 'N:undefined' }, { id: 'u2', name: 'N', label: 'N:undefined' }]);
    });

    it('drops authz.fields.neverRead even under *, also when another policy group admitted the request', async () => {
      script.read = ['*'];
      const row = { id: 'u1', name: 'N', salary: 9 };
      const cells = { id: 'u1', name: 'N', salary: '9', label: 'N:9' };

      expect((await json('exported'))[0]).to.deep.eq(row);
      expect((await exported('exported'))[0]).to.deep.eq(cells);
      expect(await json('alt-exported', 'carol')).to.deep.eq([row]);
      expect(await exported('alt-exported', 'carol')).to.deep.eq([cells]);
    });

    it("fields: 'filter-rows' limits each line to the field set of its own row", async () => {
      script.read = ['id', 'name'];

      expect(await json('exported-rows')).to.deep.eq([{ id: 'u1', salary: 9 }, { id: 'u1', name: 'N' }]);
      expect(await exported('exported-rows')).to.deep.eq([{ id: 'u1', salary: '9', label: 'undefined:9' }, { id: 'u1', name: 'N', label: 'N:undefined' }]);
    });
  });

  describe('input', () => {
    it('strips body fields outside fields.write, nested ones included', async () => {
      const res = await app.request().patch('/fld/users/u1').set('x-user', 'alice').send({ name: 'M', salary: 10, address: { city: 'X', zip: 'Y' } });

      expect(res.status).to.eq(200);
      expect(res.body.body).to.deep.eq({ name: 'M', address: { city: 'X' } });
    });

    it("answers 400 naming the fields in 'reject' mode", async () => {
      await reject();
      const res = await app.request().patch('/fld/users/u1').set('x-user', 'alice').send({ name: 'M', salary: 10, address: { zip: 'Y' } });

      expect(res.status).to.eq(400);
      expect(res.body.fields).to.have.members(['salary', 'address.zip']);
    });

    it("lets writable input through in 'reject' mode", async () => {
      await reject();
      const res = await app.request().patch('/fld/users/u1').set('x-user', 'alice').send({ name: 'M' });

      expect(res.status).to.eq(200);
      expect(res.body.body).to.deep.eq({ name: 'M' });
    });

    it('strips authz.fields.neverRead even under write *, and 400 in reject mode', async () => {
      script.write = ['*'];
      const strip = await app.request().patch('/fld/users/u1').set('x-user', 'alice').send({ name: 'M', Password: 'new' });
      expect(strip.body.body).to.deep.eq({ name: 'M' });

      await reject();
      expect((await app.request().patch('/fld/users/u1').set('x-user', 'alice').send({ name: 'M', Password: 'new' })).status).to.eq(400);
    });

    it('checks primitive and list-of-primitive params by their name and filters record params as records', async () => {
      const send = () => app.request().patch('/fld/multi/u1').set('x-user', 'alice').send({ name: 'M', roles: ['admin'], user: { name: 'M', salary: 1, Password: 'p' } });

      const res = await send();
      expect(res.status).to.eq(200);
      expect(res.body).to.deep.eq({ name: 'M', roles: null, user: { name: 'M' } });

      await reject();
      const refused = await send();
      expect(refused.status).to.eq(400);
      // the first offending param refuses the request; http extracts params in its own order
      expect(refused.body.fields).to.satisfy((f: string[]) => f.length > 0 && f.every((x) => ['roles', 'salary', 'Password'].includes(x)));
    });

    it('a record param next to others still loses neverRead under write *', async () => {
      script.write = ['*'];
      const res = await app.request().patch('/fld/multi/u1').set('x-user', 'alice').send({ name: 'M', user: { name: 'M', Password: 'p' } });

      expect(res.body.user).to.deep.eq({ name: 'M' });
    });

    it('checks a list mixing values and records by its name', async () => {
      const send = () => app.request().patch('/fld/roles/u1').set('x-user', 'alice').send({ roles: ['admin', {}] });
      expect((await send()).body.roles).to.eq(null);

      await reject();
      expect((await send()).status).to.eq(400);
    });

    it('checks a @FormField() list by its name', async () => {
      const res = await app.request().patch('/fld/form-roles/u1').set('x-user', 'alice').field('name', 'M').field('roles', ['admin', 'root']);

      expect(res.status).to.eq(200);
      expect(res.body).to.deep.eq({ name: 'M', roles: null });
    });

    it('a whole-body arg next to another body arg keeps the record and loses neverRead', async () => {
      script.write = ['*'];
      const res = await app.request().patch('/fld/whole/u1').set('x-user', 'alice').send({ name: 'M', salary: 1, Password: 'p' });

      expect(res.status).to.eq(200);
      expect(res.body).to.deep.eq({ all: { name: 'M', salary: 1 }, name: 'M' });
    });

    it('checks a list of primitives by its name when it is the only body param too', async () => {
      const res = await app.request().patch('/fld/roles/u1').set('x-user', 'alice').send({ roles: ['admin'] });
      expect(res.body.roles).to.eq(null);

      await reject();
      expect((await app.request().patch('/fld/roles/u1').set('x-user', 'alice').send({ roles: ['admin'] })).status).to.eq(400);
    });

    it('filters @BodyField() input too', async () => {
      const res = await app.request().patch('/fld/field/u1').set('x-user', 'alice').send({ name: 'M', salary: 10 });

      expect(res.body.body).to.deep.eq({ name: 'M' });
    });

    it('leaves the input of an @UnfilteredInput route and of a route without @Access alone', async () => {
      expect((await app.request().patch('/fld/admin/u1').set('x-user', 'alice').send({ name: 'M', Password: 'p' })).body.body).to.deep.eq({ name: 'M', Password: 'p' });
      expect((await app.request().patch('/fld/open/u1').send({ name: 'M', Password: 'p' })).body.body).to.deep.eq({ name: 'M', Password: 'p' });
    });

    it('strips neverRead from a request another policy group admitted', async () => {
      const res = await app.request().patch('/fld/alt/u1').set('x-user', 'carol').send({ name: 'M', salary: 1, Password: 'p' });

      expect(res.status).to.eq(200);
      expect(res.body.body).to.deep.eq({ name: 'M', salary: 1 });
    });

    it('strips neverRead from the body of a caller without a login that another policy group admitted', async () => {
      const res = await app.request().patch('/fld/alt/u1').send({ name: 'M', Password: 'p' });

      expect(res.status).to.eq(200);
      expect(res.body).to.deep.eq({ body: { name: 'M' } });
    });

    it('checks a primitive-typed parameter by its name even when the value is an object', async () => {
      const res = await app.request().patch('/fld/users/u1/fields').set('x-user', 'alice').send({ name: 'M', salary: { a: 1 } });

      expect(res.body.salary).to.eq(null);
    });

    it('checks a named primitive body field by its name', async () => {
      const res = await app.request().patch('/fld/users/u1/fields').set('x-user', 'alice').send({ name: 'M', salary: 10 });

      expect(res.status).to.eq(200);
      expect(res.body).to.deep.eq({ name: 'M', salary: null });

      await reject();
      expect((await app.request().patch('/fld/users/u1/fields').set('x-user', 'alice').send({ name: 'M', salary: 10 })).status).to.eq(400);
    });
  });
});
