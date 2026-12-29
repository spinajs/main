import 'mocha';
import { promises as dns } from 'node:dns';
import * as fs from 'node:fs';
import { createServer, RequestListener, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidOption } from '@spinajs/exceptions';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log';
import { InterceptResolutionAction, Page } from 'puppeteer';

import { PuppeteerRenderer, IPuppeteerRendererOptions } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>';

class AddressTestRenderer extends PuppeteerRenderer {
  public intercepted?: boolean;
  public loadedImages?: number;
  /** Runs on the new page, before the renderer sets it up. */
  public onNewPage?: (page: Page) => void;
  /** Keeps the page open until it settles. */
  public hold?: Promise<void>;

  protected Options: IPuppeteerRendererOptions = {
    static: { portRange: [] },
    args: { headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] },
    renderDurationWarning: 60000,
    navigationTimeout: 15000,
    renderTimeout: 15000,
    debug: { close: true },
  };

  public get Type() {
    return 'puppeteer-address-test';
  }

  public get Extension() {
    return '.address-test';
  }

  public block(addresses: string[] | undefined): void {
    this.Options.blockedAddresses = addresses;
  }

  protected configurePageTimeouts(page: Page): void {
    super.configurePageTimeouts(page);
    page.on('request', (request) => {
      this.intercepted = request.interceptResolutionState().action !== InterceptResolutionAction.Disabled;
    });
    this.onNewPage?.(page);
  }

  protected async performRender(page: Page): Promise<void> {
    await this.hold;
    this.loadedImages = await page.evaluate(() => Array.from(document.images).filter((image) => image.naturalWidth > 0).length);
  }
}

describe('blockedAddresses', function () {
  this.timeout(30000);

  const servers: Server[] = [];
  const realLookup = dns.lookup;
  let assets: string;
  let renderer: AddressTestRenderer;
  let target: { origin: string; port: number; hits: string[] };

  async function serve(host: string, answer?: RequestListener): Promise<typeof target> {
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (answer) {
        answer(req, res);
      } else {
        res.setHeader('content-type', 'image/svg+xml');
        res.end(SVG);
      }
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, host, resolve));
    const { port } = server.address() as AddressInfo;
    return { origin: `http://${host}:${port}`, port, hits };
  }

  function stubLookup(value: (host: string) => Promise<{ address: string; family: number }[]>): void {
    Object.defineProperty(dns, 'lookup', { configurable: true, writable: true, value });
  }

  /** Every name resolves to `addresses`; the names that were asked for are returned. */
  function resolveAllTo(...addresses: string[]): string[] {
    const asked: string[] = [];
    stubLookup((host) => {
      asked.push(host);
      return Promise.resolve(addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
    });
    return asked;
  }

  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 300));

  const render = (html: string) => renderer.renderHtmlToFile(html, join(assets, 'out.address-test'), { assetBasePath: assets });

  before(async () => {
    assets = fs.mkdtempSync(join(tmpdir(), 'spinajs-address-block-'));
    fs.writeFileSync(join(assets, 'logo.svg'), SVG);
    renderer = await DI.resolve(AddressTestRenderer);
  });

  beforeEach(async () => {
    target = await serve('127.0.0.2');
    renderer.block(['127.0.0.0/8']);
    renderer.onNewPage = undefined;
    renderer.hold = undefined;
  });

  afterEach(async () => {
    Object.defineProperty(dns, 'lookup', { configurable: true, writable: true, value: realLookup });
    await Promise.all(
      servers.splice(0).map((server) => {
        server.closeAllConnections();
        return new Promise((resolve) => server.close(resolve));
      }),
    );
  });

  after(async () => {
    await renderer.dispose();
    await DI.dispose();
    await Log.clearLoggers();
    fs.rmSync(assets, { recursive: true, force: true });
  });

  it('switches interception on only for a non-empty list', async () => {
    for (const list of [undefined, []]) {
      renderer.block(list);
      await render(`<img src="${target.origin}/open.svg">`);
      expect(renderer.intercepted).to.equal(false);
      expect(renderer.loadedImages).to.equal(1);
    }

    renderer.block(['192.0.2.0/24']);
    await render(`<img src="${target.origin}/other.svg">`);
    expect(renderer.intercepted).to.equal(true);
    expect(renderer.loadedImages).to.equal(1);
    expect(target.hits).to.include('/other.svg');
  });

  it('refuses a listed address in every spelling, in an iframe and in a stylesheet', async () => {
    await render(
      `<img src="${target.origin}/image"><img src="http://0x7f000002:${target.port}/hex"><img src="http://[::ffff:127.0.0.2]:${target.port}/mapped">` +
        `<iframe src="${target.origin}/frame"></iframe><style>@import url("${target.origin}/style");</style>`,
    );

    expect(target.hits).to.deep.equal([]);
  });

  it('serves the assets of the render and data URLs while loopback is blocked, but no other loopback port', async () => {
    const other = await serve('127.0.0.1');
    await render(`<img src="logo.svg"><img src="data:image/svg+xml,${encodeURIComponent(SVG)}"><img src="${other.origin}/other.svg">`);

    expect(renderer.loadedImages).to.equal(2);
    expect(other.hits).to.deep.equal([]);
  });

  it('refuses a redirect from an allowed to a listed address', async () => {
    renderer.block(['127.0.0.2']);
    const allowed = await serve('127.0.0.1', (_req, res) => res.writeHead(302, { location: `${target.origin}/moved` }).end());
    await render(`<img src="${allowed.origin}/start">`);

    expect(allowed.hits).to.deep.equal(['/start']);
    expect(target.hits).to.deep.equal([]);
  });

  it('refuses what a script in a frame and its worker fetch', async () => {
    renderer.block(['127.0.0.2']);
    const script = `fetch('${target.origin}/fetched', { mode: 'no-cors' }).catch(() => 0).then(() => fetch('/done'))`;
    // the frame reports back; a request a worker sends as it starts can stay unanswered, so the worker only gets time
    const waiting = new Set(['/done', '/worker.js']);
    let release: () => void;
    renderer.hold = new Promise<void>((resolve) => (release = resolve)).then(settle);
    const allowed = await serve('127.0.0.1', (req, res) => {
      if (waiting.delete(req.url ?? '') && waiting.size === 0) {
        release();
      }
      const isWorker = req.url === '/worker.js';
      res.setHeader('content-type', isWorker ? 'text/javascript' : 'text/html');
      res.end(isWorker ? script : `<script>${script}; new Worker('/worker.js')</script>`);
    });
    await render(`<iframe src="${allowed.origin}/frame"></iframe>`);

    expect(allowed.hits).to.include.members(['/worker.js', '/done']);
    expect(target.hits).to.deep.equal([]);
  });

  it('refuses a name when one of its addresses is listed', async () => {
    const asked = resolveAllTo('192.0.2.1', '127.0.0.1');
    const local = await serve('127.0.0.1');
    await render(`<img src="http://localhost:${local.port}/named.svg">`);

    expect(asked).to.deep.equal(['localhost']);
    expect(local.hits).to.deep.equal([]);
  });

  it('loads a name when none of its addresses is listed', async () => {
    resolveAllTo('192.0.2.1', '2001:db8::1');
    const local = await serve('127.0.0.1');
    await render(`<img src="http://localhost:${local.port}/named.svg">`);

    expect(local.hits).to.deep.equal(['/named.svg']);
  });

  it('refuses a name that does not resolve', async () => {
    stubLookup((host) => Promise.reject(new Error(`getaddrinfo ENOTFOUND ${host}`)));
    const local = await serve('127.0.0.1');
    await render(`<img src="http://localhost:${local.port}/named.svg">`);

    expect(local.hits).to.deep.equal([]);
  });

  it('fails the render on an entry that is no address, and names it', async () => {
    for (const entry of ['10.0.0.1/8', '10.0.0.256', 'dead.beef', '::1/129']) {
      renderer.block(['127.0.0.2', entry]);
      await expect(render(`<img src="${target.origin}/image">`)).to.be.rejectedWith(InvalidOption, JSON.stringify(entry));
    }
    expect(target.hits).to.deep.equal([]);
  });

  it('refuses a listed address that another listener would continue with the same priority', async () => {
    renderer.onNewPage = (page) => page.on('request', (request) => void request.continue({}, 0));
    await render(`<img src="logo.svg"><img src="${target.origin}/image">`);

    expect(renderer.loadedImages).to.equal(1);
    expect(target.hits).to.deep.equal([]);
  });

  describe('unhandled rejections', () => {
    const rejections: unknown[] = [];
    const record = (reason: unknown) => rejections.push(reason);
    let others: NodeJS.UnhandledRejectionListener[];

    beforeEach(() => {
      rejections.length = 0;
      others = process.listeners('unhandledRejection');
      process.removeAllListeners('unhandledRejection');
      process.on('unhandledRejection', record);
    });

    afterEach(() => {
      process.off('unhandledRejection', record);
      others.forEach((listener) => process.on('unhandledRejection', listener));
    });

    it('leaves none when the page closes during a lookup', async () => {
      let opened: Page;
      renderer.onNewPage = (page) => (opened = page);
      let finishLookup: () => void = () => expect.fail('no lookup was started');
      stubLookup(async () => {
        const answered = new Promise<void>((resolve) => (finishLookup = resolve));
        void opened.close();
        await answered;
        return [{ address: '192.0.2.1', family: 4 }];
      });

      await expect(render('<img src="http://localhost:9/late.svg">')).to.be.rejected;
      finishLookup();
      await settle();

      expect(rejections).to.deep.equal([]);
    });

    it('leaves none when another listener answered the request first', async () => {
      renderer.onNewPage = (page) => page.on('request', (request) => void request.abort());
      await render(`<img src="${target.origin}/image">`);
      await settle();

      expect(rejections).to.deep.equal([]);
      expect(target.hits).to.deep.equal([]);
    });
  });
});
