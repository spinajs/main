import { Page, LaunchOptions, ConsoleMessage, HTTPRequest, HTTPResponse } from 'puppeteer';
import { errorMessage, NotSupported } from '@spinajs/exceptions';
import { TemplateRenderer, Templates, IRenderOptions, RenderPhase, RenderProgressCallback } from '@spinajs/templates';
import { IInstanceCheck, LazyInject } from '@spinajs/di';
import { basename, dirname, extname, join } from 'path';
import { Log, Logger } from '@spinajs/log';
import * as http from 'http';
import { existsSync } from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';

import '@spinajs/templates-pug';
import { AddressInfo } from 'net';
import { RenderProgressReporter } from './progress.js';
import { LocalAssetServer } from './asset-server.js';
import { blockAddresses } from './address-block.js';
import { BrowserPool } from './browser-pool.js';
import { loggableEndpoint, noop } from '@spinajs/util';

export * from './progress.js';
export * from './asset-server.js';
export * from './browser-pool.js';
export * from './schemas/puppeteer-renderer.configuration.js';

export interface IPuppeteerRendererOptions {
  static: {
    portRange: number[];
  };
  args: LaunchOptions;

  /**
   * Optional path to Chrome/Chromium executable.
   * Useful when running in environments where Puppeteer cannot download Chromium.
   * If provided, overrides args.executablePath.
   */
  executablePath?: string;
  /** Warn when a render takes longer than this (ms). */
  renderDurationWarning: number;
  /** Page navigation timeout (ms); `0` disables it. */
  navigationTimeout: number;
  /** Page timeout and render watchdog (ms); `0` disables both. */
  renderTimeout: number;
  /** IP addresses and CIDR subnets (v4, v6) a page may not load from; empty or unset: no request is checked. */
  blockedAddresses?: string[];

  debug: {
    /**
     * `false` keeps the page open after rendering for inspection
     * ( use with headless: false in args to see the browser window ).
     */
    close: boolean;
  };
}

// A URL up to a space, a quote or a bracket; a sentence mark after it is not part of it.
const URL_RUN = /\b[a-z][a-z\d+.-]*:\/\/[^\s'"`<>()[\]{}]*[^\s'"`<>()[\]{}.,;:!?]/gi;
// A stack frame's `:line:column` after the script's URL.
const POSITION = /(?::\d+){1,2}$/;

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/**
 * Text the page or Chromium writes (console lines, a page error and its stack) quotes asset URLs, presigned ones
 * included, and URLs a script built: each is printed as `loggableEndpoint` prints it, a stack frame keeps its position.
 */
function loggableText(text: string): string {
  return text.replace(URL_RUN, (run) => {
    const position = POSITION.exec(run)?.[0] ?? '';
    const url = run.slice(0, run.length - position.length);
    // `http://host:8080` ends like a position: it is one only when cutting it leaves the host as it was
    return position !== '' && hostOf(url) === hostOf(run) ? loggableEndpoint(url) + position : loggableEndpoint(run);
  });
}

// bounds the work on a long cause chain; a cycle is caught by `copies`
const MAX_CAUSE_DEPTH = 10;

/**
 * The copy of a render failure that is logged: an error from `page.goto()` in a subclass reads
 * `net::ERR_* at <url>`, query and userinfo included. The thrown error itself belongs to the caller and is not touched,
 * and building the copy never throws: a failure while logging must not replace the render's error.
 */
function loggableError(err: unknown, copies = new Map<Error, Error>(), depth = 0): unknown {
  try {
    if (!(err instanceof Error)) {
      return loggableText(errorMessage(err));
    }
    const known = copies.get(err);
    if (known !== undefined) {
      return known;
    }

    const copy = new Error(loggableText(errorMessage(err)));
    copies.set(err, copy);
    const name = field(err, 'name');
    copy.name = typeof name === 'string' ? name : 'Error';
    const stack = field(err, 'stack');
    copy.stack = typeof stack === 'string' ? loggableStack(stack) : undefined;
    const code = field(err, 'code');
    if (typeof code === 'string' || typeof code === 'number') {
      Object.assign(copy, { code: typeof code === 'string' ? loggableText(code) : code });
    }
    const signal = field(err, 'signal');
    if (typeof signal === 'string') {
      Object.assign(copy, { signal });
    }
    if (depth < MAX_CAUSE_DEPTH) {
      const cause = field(err, 'cause');
      if (cause !== undefined) {
        copy.cause = loggableError(cause, copies, depth + 1);
      }
      const errors = field(err, 'errors');
      if (Array.isArray(errors)) {
        Object.assign(copy, { errors: errors.map((inner: unknown) => loggableError(inner, copies, depth + 1)) });
      }
    }
    return copy;
  } catch {
    return 'unloggable error';
  }
}

// a thrown value may carry throwing getters or be a Proxy
function field(err: Error, key: string): unknown {
  try {
    return Reflect.get(err, key);
  } catch {
    return undefined;
  }
}

// The server's own frames name modules under the working directory: an operator needs them to find the failing code.
// The file must exist, so a URL that a page or a message made up is still redacted.
function isOwnModule(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'file:' &&
      parsed.host === '' &&
      parsed.search === '' &&
      parsed.hash === '' &&
      parsed.href === url &&
      url.startsWith(`${pathToFileURL(process.cwd()).href}/`) &&
      existsSync(fileURLToPath(parsed))
    );
  } catch {
    return false;
  }
}

function loggableStack(stack: string): string {
  return stack.replace(URL_RUN, (run) => {
    const position = POSITION.exec(run)?.[0] ?? '';
    return isOwnModule(run.slice(0, run.length - position.length)) ? run : loggableText(run);
  });
}

export abstract class PuppeteerRenderer extends TemplateRenderer implements IInstanceCheck {
  protected abstract Options: IPuppeteerRendererOptions;

  /**
   * Per-instance options that give this renderer its identity for the DI
   * @PerInstanceCheck pooling (see subclasses). Renderers that are not pooled
   * per-instance inherit the `undefined` default.
   */
  protected get instanceOptions(): unknown {
    return undefined;
  }

  /**
   * DI @PerInstanceCheck hook: an existing instance is reused only when it was
   * created with the same options.
   */
  public __checkInstance__(creationOptions: any): boolean {
    return JSON.stringify(this.instanceOptions) === JSON.stringify(creationOptions?.[0]);
  }

  @Logger('puppeteer-templates')
  protected Log: Log;

  @LazyInject()
  protected TemplatingService: Templates;

  private _assetServer?: LocalAssetServer;
  private _browserPool?: BrowserPool;

  /** Local static server used so Chromium can load relative asset URLs. Lazily created. */
  protected get assetServer(): LocalAssetServer {
    return (this._assetServer ??= new LocalAssetServer(this.Log, () => this.Options.static.portRange));
  }

  /**
   * Pooled browser, launched lazily and reused across renders, closed on dispose().
   * One pool per options-set (see @PerInstanceCheck on subclasses). Lazily created.
   */
  protected get browserPool(): BrowserPool {
    return (this._browserPool ??= new BrowserPool(this.Log, () => this.buildLaunchOptions()));
  }

  private buildLaunchOptions(): LaunchOptions {
    return {
      ...this.Options.args,
      ...(this.Options.executablePath && {
        executablePath: this.Options.executablePath,
      }),
    };
  }

  public async renderToFile(template: string, model: any, filePath: string, language?: string, options?: IRenderOptions): Promise<void> {
    const templateBasePath = dirname(template);

    await this.renderContentToFile(filePath, { assetBasePath: templateBasePath, onProgress: options?.onProgress }, async (page, httpPort, markLoading) => {
      const compiledTemplate = await this.TemplatingService.render(
        this.templateSourcePath(template),
        {
          // add template temporary server port so templates can reference local images
          __http_template_port__: httpPort,
          // for convenience add full url to local http server
          __http_template_address__: `http://127.0.0.1:${httpPort}`,
          ...model,
        },
        language,
        { redact: options?.redact },
      );

      // template is compiled; resource loading starts with setContent
      markLoading();
      await page.setContent(compiledTemplate);
    });
  }

  /**
   * A path ending in an output extension (this renderer's, or another file
   * renderer's) compiles the sibling `.pug`; a path ending in a string engine's
   * extension (eg. `invoice.pug`) is compiled as is.
   */
  protected templateSourcePath(template: string): string {
    const ext = extname(template);
    const engine = ext ? this.TemplatingService.getRendererFor(ext) : undefined;

    if (engine && !(engine instanceof PuppeteerRenderer)) {
      return template;
    }

    const isOutputExtension = ext === this.Extension || engine instanceof PuppeteerRenderer;
    return join(dirname(template), basename(template, isOutputExtension ? ext : '')) + '.pug';
  }

  /**
   * Render a raw HTML string to a file (image/pdf per the concrete renderer).
   * Intended for CI (e.g. screenshot comparison) where HTML is already produced.
   *
   * @param html - the HTML content to render
   * @param filePath - output file path
   * @param options.assetBasePath - directory served over the local http server so
   *   relative asset URLs in the HTML resolve; without it the page gets no local file
   * @param options.viewport - fixed viewport for deterministic captures
   */
  public async renderHtmlToFile(
    html: string,
    filePath: string,
    options?: {
      assetBasePath?: string;
      viewport?: { width: number; height: number; deviceScaleFactor?: number };
      onProgress?: RenderProgressCallback;
    },
  ): Promise<void> {
    await this.renderContentToFile(
      filePath,
      { assetBasePath: options?.assetBasePath, onProgress: options?.onProgress },
      async (page, httpPort, markLoading) => {
        if (options?.viewport) {
          await page.setViewport(options.viewport);
        }
        // resource loading starts with setContent
        markLoading();
        // inject a <base href> so relative asset URLs resolve via the local server
        await page.setContent(this.injectBaseHref(html, `http://127.0.0.1:${httpPort}/`));
      },
    );
  }

  /**
   * Shared render orchestration: local static server + pooled browser + page +
   * timeout watchdog + cleanup. `prepare` populates the page content (template-compiled
   * HTML, or raw HTML). The pooled browser survives; only the page is closed.
   */
  protected async renderContentToFile(
    filePath: string,
    opts: { assetBasePath?: string; onProgress?: RenderProgressCallback },
    prepare: (page: Page, httpPort: number, markLoading: () => void) => Promise<void>,
  ): Promise<void> {
    const timerLabel = `puppeteer-template-rendering-${filePath}`;
    const progress = new RenderProgressReporter(filePath, opts.onProgress);
    let server: http.Server = null as any;
    let page: Page = null as any;

    // When debug.close === false the page is intentionally kept open for
    // inspection, so timeouts must not be armed (the watchdog would close it).
    // The browser itself is pooled and only closed on dispose().
    const keepPageOpen = !this.Options.debug.close;

    try {
      this.Log.timeStart(timerLabel);
      this.Log.trace({ filePath }, 'Rendering to file ${filePath}');
      progress.phase(RenderPhase.Starting);

      // fire up local http server for serving images etc, because chromium
      // prevents reading local files when not using the file:// protocol
      server = await this.assetServer.serve(opts.assetBasePath);
      const httpPort = (server.address() as AddressInfo).port;

      // reuse the pooled browser; open a fresh page per render
      const browser = await this.browserPool.acquire();
      page = await browser.newPage();
      progress.attach(page);

      // In debug mode neither timeouts nor the watchdog are armed, so the page
      // can be inspected indefinitely.
      const cancelWatchdog = keepPageOpen ? noop : this.armRenderWatchdog(page);
      if (!keepPageOpen) {
        this.configurePageTimeouts(page);
      }

      const removeListeners = this.addPageEventListeners(page);

      try {
        progress.phase(RenderPhase.Preparing);
        await page.setBypassCSP(true);
        if (this.Options.blockedAddresses?.length) {
          await blockAddresses(page, this.Options.blockedAddresses, `http://127.0.0.1:${httpPort}`);
        }
        // prepare compiles/builds the HTML then calls markLoading() right before
        // setContent, so template-compile time is separated from resource loading.
        await prepare(page, httpPort, () => progress.phase(RenderPhase.Loading));

        // perform the concrete rendering (PDF or image)
        progress.phase(RenderPhase.Rendering);
        await this.performRender(page, filePath);

        progress.phase(RenderPhase.Done);
      } catch (renderError) {
        this.Log.error({ error: loggableError(renderError), filePath }, 'Error during rendering for ${filePath}');
        throw renderError;
      } finally {
        cancelWatchdog();
        removeListeners();
      }
    } catch (err) {
      progress.phase(RenderPhase.Failed, loggableText(errorMessage(err)));
      this.Log.error({ error: loggableError(err), filePath }, 'Error rendering to file ${filePath}');
      throw err;
    } finally {
      progress.dispose();

      const duration = this.Log.timeEnd(timerLabel);
      this.Log.trace({ filePath, duration }, 'Ended rendering to file ${filePath}, took: ${duration}ms');
      this.warnIfSlow(filePath, duration);

      // Close the page (not the pooled browser). Skip if debug.close is false
      // so the rendered page can be inspected.
      if (page && !keepPageOpen) {
        await this.closePage(page);
      } else if (page) {
        this.Log.info('Page kept open for debugging (debug.close=false)');
      }

      // a kept page may reload local assets
      if (server && !keepPageOpen) {
        await this.assetServer.close(server);
      }
    }
  }

  /** Page timeout and watchdog delay (ms); override to compute it per renderer. */
  protected get renderTimeoutMs(): number {
    return this.Options.renderTimeout;
  }

  /** Apply the configured navigation and render timeouts to a page. */
  protected configurePageTimeouts(page: Page): void {
    page.setDefaultNavigationTimeout(this.Options.navigationTimeout);
    page.setDefaultTimeout(this.renderTimeoutMs);
  }

  /**
   * Arm a watchdog that closes the page if a render exceeds the configured
   * timeout - only the page is closed, the pooled browser may be serving other
   * concurrent renders. Returns a function that cancels the watchdog.
   */
  protected armRenderWatchdog(page: Page): () => void {
    const timeoutMs = this.renderTimeoutMs;
    if (timeoutMs <= 0) {
      return noop;
    }

    const handle = setTimeout(() => {
      this.Log.warn({ timeoutMs }, 'Render timeout (${timeoutMs}ms) - closing page');
      void this.closeHungPage(page);
    }, timeoutMs);

    return () => clearTimeout(handle);
  }

  /**
   * Closes a page that answers no call; the call that waits rejects. page.close() would first wait for a running
   * page.screenshot(), and the Page.close command for a `beforeunload` handler that a hung page never runs.
   */
  private async closeHungPage(page: Page): Promise<void> {
    try {
      const session = await page.createCDPSession();
      const { targetInfo } = await session.send('Target.getTargetInfo');
      await session.send('Target.closeTarget', { targetId: targetInfo.targetId });
    } catch {
      // the page may already be closing
    }
  }

  /** Warn if a render took longer than the configured warning threshold. */
  protected warnIfSlow(filePath: string, duration: number): void {
    if (duration > this.Options.renderDurationWarning) {
      this.Log.warn({ filePath }, 'Rendering to file ${filePath} took too long.');
    }
  }

  /** Close a page, downgrading any close error to a warning (best-effort cleanup). */
  protected async closePage(page: Page): Promise<void> {
    await page.close().catch((err) => this.Log.warn({ error: err }, 'Error closing page'));
  }

  /**
   * Insert a <base href> into the HTML <head> so relative asset URLs resolve
   * against the local static server. No-op if the HTML already declares a <base>.
   */
  protected injectBaseHref(html: string, baseUrl: string): string {
    if (/<base\s/i.test(html)) {
      return html;
    }
    if (/<head[^>]*>/i.test(html)) {
      return html.replace(/<head([^>]*)>/i, `<head$1><base href="${baseUrl}">`);
    }
    if (/<html[^>]*>/i.test(html)) {
      return html.replace(/<html([^>]*)>/i, `<html$1><head><base href="${baseUrl}"></head>`);
    }
    return `<base href="${baseUrl}">${html}`;
  }

  /**
   * Close the pooled browser when the service is disposed (e.g. DI.dispose() at shutdown).
   * Callers that render one-shot (CLI, single email) should dispose so the process can exit.
   */
  public async dispose(): Promise<void> {
    if (this._browserPool) {
      await this._browserPool.dispose();
    }

    await super.dispose();
  }

  /**
   * Abstract method to perform specific rendering (PDF or image)
   */
  protected abstract performRender(page: Page, filePath: string): Promise<void>;

  public async render(_templateName: string, _model: unknown, _language?: string): Promise<string> {
    throw new NotSupported('cannot render puppeteer template to string');
  }

  /**
   * Add page event listeners with cleanup function
   */
  protected addPageEventListeners(page: Page): () => void {
    const listeners = {
      console: (message: ConsoleMessage) => this.Log.trace({ consoleType: message.type().slice(0, 3).toUpperCase(), text: loggableText(message.text()) }, '${consoleType} ${text}'),
      pageerror: (error: unknown) => {
        const reason = loggableText(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
        const stack = error instanceof Error && error.stack !== undefined ? loggableText(error.stack) : undefined;
        this.Log.error({ reason, stack }, 'Page error: ${reason}');
      },
      error: () => {
        this.Log.error('Page crashed - closing it');
        void this.closeHungPage(page);
      },
      response: (response: HTTPResponse) => this.Log.trace({ status: response.status(), url: loggableEndpoint(response.url()) }, '${status} ${url}'),
      requestfailed: (request: HTTPRequest) => {
        const failure = request.failure();
        this.Log.error({ reason: failure ? failure.errorText : 'request failed', url: loggableEndpoint(request.url()) }, '${reason} ${url}');
      }
    };

    // Add listeners
    page.on('console', listeners.console);
    page.on('pageerror', listeners.pageerror);
    page.on('error', listeners.error);
    page.on('response', listeners.response);
    page.on('requestfailed', listeners.requestfailed);

    // Return cleanup function
    return () => {
      try {
        page.off('console', listeners.console);
        page.off('pageerror', listeners.pageerror);
        page.off('error', listeners.error);
        page.off('response', listeners.response);
        page.off('requestfailed', listeners.requestfailed);
      } catch (err) {
        this.Log.warn({ error: err }, 'Error removing page listeners');
      }
    };
  }
}
