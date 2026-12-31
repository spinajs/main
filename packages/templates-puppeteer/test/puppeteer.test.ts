import { Templates, TemplateRenderer, IRenderProgress, RenderPhase } from '@spinajs/templates';
import { Configuration, FrameworkConfiguration, Config } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { Page } from 'puppeteer';
import { join, normalize, resolve } from 'path';
import * as fs from 'fs';
import { tmpdir } from 'os';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log';
import { PuppeteerRenderer, IPuppeteerRendererOptions, puppeteerRendererSchema } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

/**
 * Minimal concrete renderer used only to exercise the abstract PuppeteerRenderer
 * engine (local server, pooled browser, page lifecycle). It just screenshots the page.
 */
@Injectable(TemplateRenderer)
class TestPuppeteerRenderer extends PuppeteerRenderer {
  @Config('templates.puppeteerTest')
  protected Options: IPuppeteerRendererOptions;

  public loadedImages: unknown;
  public assetBasePath: string | undefined;

  public get Type() {
    return 'puppeteer-test';
  }

  public get Extension() {
    return '.png';
  }

  public get pool() {
    return this.browserPool;
  }

  protected renderContentToFile(...args: Parameters<PuppeteerRenderer['renderContentToFile']>): Promise<void> {
    this.assetBasePath = args[1].assetBasePath;
    return super.renderContentToFile(...args);
  }

  protected async performRender(page: Page, filePath: string): Promise<void> {
    this.loadedImages = await page.evaluate('[...document.images].filter((image) => image.naturalWidth > 0).length');
    await page.screenshot({ path: filePath });
  }
}

@PerInstanceCheck()
class OptionsPuppeteerRenderer extends PuppeteerRenderer {
  @Config('templates.puppeteerTest')
  protected Options: IPuppeteerRendererOptions;

  constructor(protected renderOptions: { scale: number }) {
    super();
  }

  public get Type() {
    return 'puppeteer-options-test';
  }

  public get Extension() {
    return '.options-test';
  }

  protected get instanceOptions() {
    return this.renderOptions;
  }

  protected async performRender(): Promise<void> {}
}

export class ConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      logger: {
        targets: [
          {
            name: 'Empty',
            type: 'BlackHoleTarget',
            layout: '{datetime} {level} {message} {error} duration: {duration} ({logger})',
          },
        ],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      system: {
        dirs: {
          locales: [dir('./lang')],
          templates: [dir('./templates')],
        },
      },
      templates: {
        puppeteerTest: {
          static: {
            portRange: [8080, 8090],
          },
          args: {
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
          },
          renderDurationWarning: 5000,
          renderTimeout: 30000,
        },
      },
    };
  }
}

async function renderer(): Promise<TestPuppeteerRenderer> {
  const templates = await DI.resolve(Templates);
  return templates.getRendererFor('.png') as TestPuppeteerRenderer;
}

describe('PuppeteerRenderer engine', function () {
  this.timeout(20000);

  const outputs: string[] = [];

  beforeEach(async () => {
    DI.clearCache();
    DI.register(ConnectionConf).as(Configuration);
    DI.register(puppeteerRendererSchema('templates.puppeteerTest')).asValue('__configurationSchema__');
    await DI.resolve(Configuration);
  });

  afterEach(async () => {
    for (const f of outputs.splice(0)) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* ignore */
      }
    }
    // dispose so the pooled browser is closed and the process can exit
    await DI.dispose();
    // the renderer's logger outlives the container, keeping this suite's targets for the next suite
    await Log.clearLoggers();
  });

  it('should render a page to a file', async () => {
    const r = await renderer();
    const out = dir('templates/render-once.png');
    outputs.push(out);

    await r.renderToFile(dir('templates/template.png'), { hello: 'world' }, out);

    expect(fs.existsSync(out)).to.eq(true);
  });

  it('should render on a renderer resolved before Templates', async () => {
    const r = await DI.resolve(TestPuppeteerRenderer);
    const out = dir('templates/render-direct.png');
    outputs.push(out);

    await r.renderToFile(dir('templates/template.png'), { hello: 'world' }, out);

    expect(fs.existsSync(out)).to.eq(true);
  });

  it('should compile the sibling .pug of an fs:// uri and serve no local folder', async () => {
    const r = await renderer();
    const templates = await DI.resolve(Templates);
    const out = dir('templates/render-uri.png');
    outputs.push(out);
    const compiled: string[] = [];
    templates.render = async (template) => {
      compiled.push(template);
      return '<h1>invoice</h1>';
    };

    await r.renderToFile('fs://mail/invoice/a4.png', {}, out);

    expect(compiled).to.deep.equal(['fs://mail/invoice/a4.pug']);
    expect(r.assetBasePath).to.eq(undefined);
    expect(fs.existsSync(out)).to.eq(true);
  });

  it('should compile a template path ending in .pug as is', async () => {
    const r = await renderer();
    const out = dir('templates/render-pug-path.png');
    outputs.push(out);

    await r.renderToFile(dir('templates/template.pug'), { hello: 'world' }, out);

    expect(fs.existsSync(out)).to.eq(true);
  });

  it('should reuse the cached renderer when resolved again with the same options', async () => {
    const first = await DI.resolve(OptionsPuppeteerRenderer, [{ scale: 2 }]);
    const same = await DI.resolve(OptionsPuppeteerRenderer, [{ scale: 2 }]);
    const other = await DI.resolve(OptionsPuppeteerRenderer, [{ scale: 3 }]);

    expect(same).to.eq(first);
    expect(other).to.not.eq(first);
  });

  it('should reuse the pooled browser across renders', async () => {
    const r = await renderer();
    const out1 = dir('templates/pool-1.png');
    const out2 = dir('templates/pool-2.png');
    outputs.push(out1, out2);

    await r.renderToFile(dir('templates/template.png'), { hello: 'world' }, out1);
    const firstBrowser = (r as any).browserPool.browser;
    expect(firstBrowser, 'browser should be pooled after first render').to.not.be.null;

    await r.renderToFile(dir('templates/template.png'), { hello: 'world' }, out2);
    const secondBrowser = (r as any).browserPool.browser;

    expect(secondBrowser).to.equal(firstBrowser); // same instance -> reused, not relaunched
    expect(secondBrowser.connected).to.eq(true);
  });

  it('should close the pooled browser on dispose()', async () => {
    const r = await renderer();
    const out = dir('templates/dispose.png');
    outputs.push(out);

    await r.renderToFile(dir('templates/template.png'), { hello: 'world' }, out);
    const browser = (r as any).browserPool.browser;
    expect(browser).to.not.be.null;

    await r.dispose();

    expect((r as any).browserPool.browser).to.be.null;
    expect(browser.connected).to.eq(false);
  });

  it('should close a browser that is still launching on dispose()', async () => {
    const r = await renderer();
    const launching = r.pool.acquire();

    await r.dispose();
    const browser = await launching;

    try {
      expect(browser.connected).to.eq(false);
      expect(r.pool.browser).to.eq(null);
    } finally {
      await browser.close();
    }
  });

  it('should render a raw HTML string to a file', async () => {
    const r = await renderer();
    const out = dir('templates/raw-html.png');
    outputs.push(out);

    await r.renderHtmlToFile('<h1>hello from raw html</h1>', out);

    expect(fs.existsSync(out)).to.eq(true);
    expect(fs.statSync(out).size).to.be.greaterThan(0);
  });

  it('should create the missing folders of the output path', async () => {
    const r = await renderer();
    const root = fs.mkdtempSync(join(tmpdir(), 'spinajs-puppeteer-'));
    const out = join(root, 'reports', '2026', 'report.png');

    try {
      await r.renderHtmlToFile('<h1>report</h1>', out);

      expect(fs.existsSync(out)).to.eq(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('should serve files to raw HTML only from the asset directory the caller names', async () => {
    const r = await renderer();
    // img1.png is a neighbour of the output file
    const out = dir('templates/raw-html-assets.png');
    outputs.push(out);
    const html = '<img src="img1.png">';

    await r.renderHtmlToFile(html, out);
    expect(r.loadedImages, 'no directory named').to.eq(0);

    await r.renderHtmlToFile(html, out, { assetBasePath: dir('templates') });
    expect(r.loadedImages, 'directory named').to.eq(1);
  });

  it('should honor an explicit viewport for raw HTML', async () => {
    const r = await renderer();
    const out = dir('templates/viewport.png');
    outputs.push(out);

    await r.renderHtmlToFile('<h1>viewport</h1>', out, {
      viewport: { width: 400, height: 300, deviceScaleFactor: 1 },
    });

    // PNG stores width/height as big-endian uint32 at byte offsets 16 and 20
    const buf = fs.readFileSync(out);
    expect(buf.readUInt32BE(16)).to.eq(400);
    expect(buf.readUInt32BE(20)).to.eq(300);
  });

  it('should reject when the template does not exist', async () => {
    const r = await renderer();
    await expect(
      r.renderToFile(dir('templates/does-not-exist.png'), { hello: 'world' }, dir('templates/nope.png')),
    ).to.be.rejected;
  });

  it('should report progress through phases with resource counts', async () => {
    const r = await renderer();
    const out = dir('templates/progress.png');
    outputs.push(out);

    const events: IRenderProgress[] = [];
    // three local images -> three real requests to the temporary static server
    const html = '<html><head></head><body><img src="img1.png"><img src="img2.png"><img src="img3.png"></body></html>';

    await r.renderHtmlToFile(html, out, {
      assetBasePath: dir('templates'),
      onProgress: (p) => {
        events.push({ ...p });
      },
    });

    expect(events.length, 'progress should be reported').to.be.greaterThan(0);

    // phases only ever move forward
    const order = [RenderPhase.Starting, RenderPhase.Preparing, RenderPhase.Loading, RenderPhase.Rendering, RenderPhase.Done];
    const indices = events.map((e) => order.indexOf(e.phase)).filter((i) => i >= 0);
    for (let i = 1; i < indices.length; i++) {
      expect(indices[i], 'phase must not go backwards').to.be.gte(indices[i - 1]);
    }

    // percent is monotonic non-decreasing and ends at 100
    for (let i = 1; i < events.length; i++) {
      expect(events[i].percent, 'percent must not regress').to.be.gte(events[i - 1].percent);
    }

    const last = events[events.length - 1];
    expect(last.phase).to.eq(RenderPhase.Done);
    expect(last.percent).to.eq(100);

    // the loading phase was observed and the three images were tracked
    expect(events.some((e) => e.phase === RenderPhase.Loading), 'a loading phase was reported').to.eq(true);
    expect(last.resourcesLoaded, 'the three images were counted').to.be.gte(3);
  });

  it('should report a Failed phase when the render fails', async () => {
    const r = await renderer();
    const out = dir('templates/progress-fail.png');
    outputs.push(out);

    const events: IRenderProgress[] = [];
    await expect(
      r.renderToFile(dir('templates/does-not-exist.png'), { hello: 'world' }, out, undefined, {
        onProgress: (p) => {
          events.push({ ...p });
        },
      }),
    ).to.be.rejected;

    expect(events.length).to.be.greaterThan(0);
    expect(events[events.length - 1].phase).to.eq(RenderPhase.Failed);
  });
});
