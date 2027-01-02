import 'mocha';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect } from 'chai';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';
import type { FilterableOperators } from '@spinajs/orm-http';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CONFIG, seed } from './fixture.js';

describe('custom fields in a list route', function () {
  this.timeout(60000);

  let app: TestApp;
  let server: HttpServer;
  before(async () => {
    const provider = (name: string, basePath: string) => ({ service: 'fsNative', name, basePath });
    const temp = join(tmpdir(), 'spinajs-custom-fields-http');
    app = await createTestApp({
      config: {
        ...CONFIG,
        system: { dirs: { controllers: [resolve('test/controllers')] } },
        http: { port: 0 },
        fs: { defaultProvider: 'fs-temp', providers: [provider('fs-temp', temp), provider('__fs_controller_cache__', temp), provider('__fs_http_response_templates__', resolve('../http/src/views/responses'))] },
      },
    });
    await migrateTestDatabase(app.container);
    await seed(app);
    await app.resolve(fsService);
    await app.resolve(Controllers);
    server = await app.resolve(HttpServer);
    await server.start();
  });
  after(async () => {
    await server?.stop();
    await app.dispose();
  });

  const get = (Column: string, Operator: FilterableOperators, Value: unknown) => {
    const filter = encodeURIComponent(JSON.stringify({ filters: [{ Column, Operator, Value }] }));
    return fetch(`http://127.0.0.1:${(server.Server.address() as AddressInfo).port}/customers?filter=${filter}`, { headers: { Accept: 'application/json' } });
  };

  it('filters by a custom field and answers meta', async () => {
    const response = await get('meta.rate', 'gt', 50);
    expect(response.status).to.eq(200);
    expect(await response.json()).to.deep.include({ total: 1, rows: [{ Id: 3, Name: 'cord', meta: { rate: 100, due: '2027-01-31', note: 'later' } }] });
  });

  it('answers 400 for a wrong value and for a field that is not filterable', async () => {
    expect((await get('meta.rate', 'gt', 'high')).status).to.eq(400);
    expect((await get('meta.secret', 'eq', 'call')).status).to.eq(400);
  });
});
