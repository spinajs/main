import 'mocha';
import { expect } from 'chai';
import express from 'express';
import _ from 'lodash';
import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IConfigLike } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { Intl } from '@spinajs/intl';
import { ITabularColumn, TabularRenderer } from '@spinajs/templates';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req, TestConfiguration } from './common.js';
import { BaseController, BasePath, Controllers, ExportRequest, ExportResponse, Get, HttpServer, Ok, PagedOk, Query, offsetLinks, sendReply } from '../src/index.js';
import type { IExportRequest } from '../src/index.js';

type Row = Readonly<Record<string, unknown>>;

class CsvTestRenderer extends TabularRenderer {
  public get MediaType() {
    return 'text/csv';
  }

  public get Extension() {
    return '.csv';
  }

  public async renderRows(columns: readonly ITabularColumn[], rows: AsyncIterable<Row>, out: Writable): Promise<void> {
    await pipeline(Readable.from(this.lines(columns, rows)), out);
  }

  private async *lines(columns: readonly ITabularColumn[], rows: AsyncIterable<Row>) {
    yield columns.map((c) => c.label ?? c.key).join(',') + '\n';
    for await (const row of rows) yield columns.map((c) => String(this.cell(c, row))).join(',') + '\n';
  }
}

class ExportConfiguration extends TestConfiguration {
  protected onLoad(): IConfigLike {
    return _.merge(super.onLoad(), { http: { AcceptHeaders: 1, export: { maxRows: 2 } } });
  }
}

const COLUMNS: ITabularColumn[] = [{ key: 'Id' }, { key: 'Name', label: 'Full name' }];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Names of the sources whose iterator was closed. */
const closed: string[] = [];

async function* source(name: string, count: number, failure?: { at: number; error: Error }): AsyncGenerator<Row> {
  try {
    for (let id = 1; id <= count; id++) {
      await Promise.resolve();
      if (id === failure?.at) throw failure.error;
      yield { Id: id, Name: `${name}${id}` };
    }
  } finally {
    closed.push(name);
  }
}

interface ITenantStore {
  tenant?: string;
}

const tenants = () => DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<ITenantStore>;

/** Read like a model with a tenant scope: the scope is taken when a statement runs, and no scope reads every tenant. */
async function* tenantRows(): AsyncGenerator<Row> {
  for (const batch of [1, 2]) {
    await wait(5);
    const tenant = tenants().getStore()?.tenant;
    for (const owner of ['acme', 'globex']) {
      if (tenant === undefined || tenant === owner) yield { Id: batch, Name: owner };
    }
  }
}

const servers: http.Server[] = [];

/** `GET /` answering `reply` through the reply pipeline, and how sending it ended: `sent`, or the error. */
async function serving(reply: ExportResponse) {
  let settle!: (outcome: unknown) => void;
  const outcome = new Promise<unknown>((resolve) => (settle = resolve));
  const server = express()
    .get('/', (rq, rs) => void sendReply(rq, rs, reply).then(() => settle('sent'), settle))
    .listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return { url, outcome };
}

@BasePath('exports')
class ExportsController extends BaseController {
  @Get('orders')
  public orders(@ExportRequest() exported?: IExportRequest) {
    return exported ? new ExportResponse(source('orders', 3), COLUMNS, exported, 'orders') : new PagedOk([{ Id: 1 }], { total: 1, offset: 0, limit: 50, links: offsetLinks() });
  }

  @Get('plain')
  public plain(@ExportRequest() _exported?: IExportRequest) {
    return new Ok({ plain: true });
  }

  @Get('pdf-only')
  public pdfOnly(@ExportRequest({ types: ['application/pdf'] }) exported?: IExportRequest) {
    return new Ok({ exported: exported !== undefined });
  }

  @Get('cap')
  public cap(@ExportRequest() exported?: IExportRequest) {
    return exported ? new ExportResponse(source('cap', 1), [{ key: 'cap', value: () => exported.maxRows }], exported, 'cap') : new Ok({});
  }

  @Get('own-cap')
  public ownCap(@ExportRequest({ maxRows: 50 }) exported?: IExportRequest) {
    return exported ? new ExportResponse(source('own-cap', 1), [{ key: 'cap', value: () => exported.maxRows }], exported, 'cap') : new Ok({});
  }

  @Get('tenant')
  public tenant(@Query() tenant: string, @ExportRequest() exported?: IExportRequest) {
    return tenants().run({ ...tenants().getStore(), tenant }, async () => {
      await wait(5);
      return new ExportResponse(tenantRows(), COLUMNS, exported!, 'tenant');
    });
  }

  @Get('first-row-fails')
  public firstRowFails(@ExportRequest() exported?: IExportRequest) {
    return new ExportResponse(source('first-row', 3, { at: 1, error: new Forbidden('orders are not yours') }), COLUMNS, exported!, 'orders', { Headers: [{ Name: 'X-Export', Value: 'yes' }] });
  }

  @Get('later-row-fails')
  public laterRowFails(@ExportRequest() exported?: IExportRequest) {
    return new ExportResponse(source('later-row', 5000, { at: 4000, error: new Error('row read failed') }), COLUMNS, exported!, 'orders');
  }
}

const get = (path: string, accept?: string) => {
  const request = req().get(`exports/${path}`);
  return (accept === undefined ? request : request.set('Accept', accept)).buffer(true);
};

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

describe('export by Accept', function () {
  this.timeout(15000);

  let app: TestApp | undefined;

  before(async () => {
    app = await httpApp({
      configuration: ExportConfiguration,
      register: (c) => {
        c.register(CsvTestRenderer).as(TabularRenderer);
        c.register(ExportsController).as(BaseController);
      },
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(() => {
    closed.length = 0;
  });

  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
      server.closeAllConnections();
    }
  });

  describe('negotiation', () => {
    it('answers the page for */*, for no Accept, for a browser and when the client ranks JSON higher', async () => {
      for (const accept of ['*/*', undefined, 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'text/csv;q=0.5, application/json']) {
        const res = await get('orders', accept);
        expect([res.status, res.type, res.get('x-total-count')], accept).to.deep.eq([200, 'application/json', '1']);
        expect(res.get('link'), accept).to.contain('rel="first"');
      }
    });

    it('sends every row as an attachment for Accept: text/csv', async () => {
      const res = await get('orders', 'text/csv');
      expect(res.status).to.eq(200);
      expect(res.get('content-type')).to.eq('text/csv; charset=utf-8');
      expect(res.get('content-disposition')).to.eq('attachment; filename="orders.csv"');
      expect(res.text).to.eq('Id,Full name\n1,orders1\n2,orders2\n3,orders3\n');
      expect(closed).to.deep.eq(['orders']);
    });

    it('answers HEAD with the headers of the file', async () => {
      const res = await req().head('exports/orders').set('Accept', 'text/csv');
      expect([res.status, res.get('content-disposition')]).to.deep.eq([200, 'attachment; filename="orders.csv"']);
      expect(closed).to.deep.eq(['orders']);
    });

    it('keeps the plain reply for a client that prefers text/plain', async () => {
      const res = await get('orders', 'text/plain, text/csv;q=0.5');
      expect([res.status, res.get('content-disposition')]).to.deep.eq([200, undefined]);
    });

    it('answers 406 for a type no renderer writes, and for one the route does not name', async () => {
      expect((await get('orders', XLSX)).status).to.eq(406);
      expect((await get('pdf-only', 'text/csv')).status).to.eq(406);
    });

    it('varies every reply of the route by Accept', async () => {
      for (const [path, accept] of [['orders', 'text/csv'], ['orders', '*/*'], ['orders', XLSX], ['plain', '*/*'], ['first-row-fails', 'text/csv, */*;q=0.1']]) {
        expect((await get(path, accept)).get('vary'), `${path} ${accept}`).to.match(/\bAccept\b(?!-)/);
      }
    });

    it('hands the handler the configured row cap, or the one of the route', async () => {
      expect((await get('cap', 'text/csv')).text).to.eq('cap\n2\n');
      expect((await get('own-cap', 'text/csv')).text).to.eq('cap\n50\n');
    });
  });

  describe('failures', () => {
    it('answers the error, without the headers of the file, when the first row cannot be read', async () => {
      const res = await get('first-row-fails', 'text/csv, application/json;q=0.5');
      expect([res.status, res.type]).to.deep.eq([403, 'application/problem+json']);
      expect([res.get('content-disposition'), res.get('x-export')]).to.deep.eq([undefined, undefined]);
      expect(closed).to.deep.eq(['first-row']);
    });

    it('cuts the connection when a later row cannot be read', async () => {
      const res = await get('later-row-fails', 'text/csv').then(
        () => 'complete',
        () => 'cut',
      );
      expect(res).to.eq('cut');
      expect(closed).to.deep.eq(['later-row']);
    });
  });

  it('reads the rows of the tenant the handler ran under, with two tenants exporting at once', async () => {
    const [acme, globex] = await Promise.all(['acme', 'globex'].map((tenant) => get(`tenant?tenant=${tenant}`, 'text/csv')));
    expect(acme.text).to.eq('Id,Full name\n1,acme\n2,acme\n');
    expect(globex.text).to.eq('Id,Full name\n1,globex\n2,globex\n');
  });

  it('mapRows() replaces each row before a column reads it, and the source is still closed', async () => {
    const columns: ITabularColumn[] = [...COLUMNS, { key: 'seen', value: (row) => Object.keys(row).join('+') }];
    const reply = new ExportResponse(source('mapped', 3), columns, { renderer: await DI.resolve(CsvTestRenderer), maxRows: 10 }, 'orders');
    reply.mapRows(({ Id }) => ({ Id }));
    const server = await serving(reply);

    expect(await (await fetch(server.url)).text()).to.eq('Id,Full name,seen\n1,undefined,Id\n2,undefined,Id\n3,undefined,Id\n');
    expect(closed).to.deep.eq(['mapped']);
  });

  it('closes the source of mapped rows when the client aborts the download', async () => {
    const reply = new ExportResponse(source('endless', Infinity), COLUMNS, { renderer: await DI.resolve(CsvTestRenderer), maxRows: 10 }, 'orders');
    reply.mapRows((row) => row);
    const server = await serving(reply);
    const download = http.get(server.url, (res) => res.once('data', () => download.destroy()));
    download.on('error', () => undefined);

    expect(await server.outcome).to.eq('sent');
    expect(closed).to.deep.eq(['endless']);
  });

  it('stops reading and reports no failure when the client aborts the download', async () => {
    const reply = new ExportResponse(source('endless', Infinity), COLUMNS, { renderer: await DI.resolve(CsvTestRenderer), maxRows: 10 }, 'orders');
    const server = await serving(reply);
    const download = http.get(server.url, (res) => res.once('data', () => download.destroy()));
    download.on('error', () => undefined);

    expect(await server.outcome).to.eq('sent');
    expect(closed).to.deep.eq(['endless']);
  });

  it('keeps a download name with quotes, line breaks, slashes or non-ASCII letters inside its header', async () => {
    const named = async (filename: string) => {
      const server = await serving(new ExportResponse(source('named', 1), COLUMNS, { renderer: await DI.resolve(CsvTestRenderer), maxRows: 10 }, filename));
      const res = await fetch(server.url);
      await res.text();
      expect(res.headers.get('x-injected')).to.eq(null);
      return res.headers.get('content-disposition');
    };

    expect(await named('a"; x="b\r\nX-Injected: 1')).to.eq('attachment; filename="a_; x=_b__X-Injected: 1.csv"');
    expect(await named('../2026/12\\orders')).to.eq('attachment; filename=".._2026_12_orders.csv"');
    expect(await named('zamówienia żółte')).to.contain("filename*=UTF-8''zam%C3%B3wienia%20%C5%BC%C3%B3%C5%82te.csv");
  });
});
