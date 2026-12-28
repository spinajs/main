# Image renderer

`ImageRenderer` renders a template or a raw HTML string to an image file with a Chromium screenshot. Use it for social cards, receipts as images, chart snapshots and CI screenshots.

Two ways in:

- Through the `Templates` facade: `templates.renderToFile('card.png', model, 'out.png')`. The `.png` extension selects the renderer.
- Through a renderer you resolve with screenshot options: `DI.resolve(ImageRenderer, [{ type: 'jpeg', quality: 80 }])`. Use it for JPEG, WebP, full-page captures, clipping and raw HTML.

## How it works

### Rendering a template to a file

1. `Templates.renderToFile(template, model, filePath, language?, options?)` takes `extname(template)` and picks the first registered `TemplateRenderer` whose `Extension` equals it. For the `ImageRenderer` that `Templates` holds, `Extension` is `.png`. No match throws `InvalidOperation('No renderer for file ... with extension ...')`.
2. `Templates` wraps the call in `Perf.measure('template.render')` with the label `engine: 'image'`. When `options.redact` is set, the error the call rejects with has those values replaced by `[redacted]`.
3. `ImageRenderer.renderToFile()` (inherited from `PuppeteerRenderer`) finds the source: `templates/card.png` becomes the Pug file next to it, `templates/card.pug`. A path with the extension of a registered text engine is the source itself.
4. `PuppeteerRenderer.renderContentToFile()` runs the shared render:
   1. reports the `starting` phase to `options.onProgress`;
   2. `LocalAssetServer.serve()` starts an Express static server on `127.0.0.1` for the template's directory, on a port the OS assigns, or one from `templates.image.static.portRange`;
   3. `BrowserPool.acquire()` returns the renderer's Chromium, launching it on first use with `templates.image.args` and `executablePath`;
   4. `browser.newPage()` opens a fresh page; timeouts and the render watchdog are armed unless `debug.close` is `false`;
   5. page `console`, `pageerror`, `response` and `requestfailed` events are logged to the `puppeteer-templates` logger.
5. In the `preparing` phase the page gets `setBypassCSP(true)`, then `Templates.render()` compiles the source with `language` and the model plus two extra keys: `__http_template_port__` and `__http_template_address__` (`http://127.0.0.1:<port>`).
6. In the `loading` phase `page.setContent()` loads the HTML and its images, styles and fonts.
7. In the `rendering` phase `ImageRenderer.performRender()` calls `page.screenshot({ ...screenshotOptions, path: filePath })`; `path` is always the output file.
8. The `done` phase is reported. In all cases the page and the asset server are closed; the browser stays in the pool. A render slower than `renderDurationWarning` logs a warning.

Any error in steps 4 to 7 reports the `failed` phase with the error message, is logged and is rethrown.

```mermaid
sequenceDiagram
  participant App
  participant T as Templates
  participant IR as ImageRenderer
  participant AS as LocalAssetServer
  participant BP as BrowserPool
  participant Pug as PugRenderer
  participant Page as Chromium page
  App->>T: renderToFile('card.png', model, 'out.png')
  T->>IR: renderToFile(...)
  IR->>AS: serve(template dir)
  IR->>BP: acquire()
  BP-->>IR: Browser (launched once)
  IR->>Page: newPage(), setBypassCSP(true)
  IR->>T: render('card.pug', model + __http_template_address__)
  T->>Pug: render(...)
  Pug-->>IR: HTML
  IR->>Page: setContent(HTML)
  IR->>Page: screenshot({ ...screenshotOptions, path: 'out.png' })
  IR->>Page: close()
  IR->>AS: close(server)
```

### Rendering raw HTML to a file

`renderHtmlToFile(html, filePath, options?)` skips the Pug step. It runs the same steps 4 and 6 to 8, with these differences:

- The asset server serves `options.assetBasePath`, or no file when it is not set.
- `options.viewport` (`{ width, height, deviceScaleFactor? }`) is applied with `page.setViewport()` before the content loads.
- A `<base href="http://127.0.0.1:<port>/">` is inserted into `<head>` so relative URLs (`logo.svg`, `css/card.css`) load from the asset server. HTML that already has a `<base>` tag is left as it is.

`Templates` has no method for raw HTML; resolve the renderer to call it.

## Configuration

The renderer reads `templates.image` on every render. See [Configuration](02-configuration.md) for every key.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ImageRenderer` as a template engine | `TemplateRenderer` list (`@Injectable(TemplateRenderer)`), `@PerInstanceCheck()`; `Templates` injects the list with `@Autoinject(TemplateRenderer)` when it is first resolved | `ImageRenderer`, `Type` `image`, `Extension` `.png` | `PdfRenderer` (`@spinajs/templates-pdf`, `.pdf`), `PugRenderer` (`.pug`), your own renderers | Add a renderer for another extension, or unregister `ImageRenderer` and register a subclass. See [Extending the renderer](04-custom-image-renderers.md) |
| `ImageRenderer` by class | `ImageRenderer` (registered as self by `@Injectable`), `@PerInstanceCheck()`; `DI.resolve(ImageRenderer, [screenshotOptions])` returns a `Promise` | `ImageRenderer` | none shipped | `DI.register(MySubclass).as(ImageRenderer)`. The `render-image` command resolves this token |
| Screenshot options | Constructor argument `screenshotOptions: ScreenshotOptions` (Puppeteer type), the first element of the `resolve()` options | `undefined` in the `Templates` instance | Any `ScreenshotOptions`: `type`, `quality`, `fullPage`, `clip`, `omitBackground` | Pass them to `DI.resolve()`, or fix them in a subclass constructor |
| Browser and asset server | `BrowserPool` and `LocalAssetServer` from `@spinajs/templates-puppeteer`, created lazily per renderer instance; not in DI | One Chromium per renderer instance | none | Override the protected `browserPool` or `assetServer` getters in a subclass |
| Template compilation | `Templates` (`@LazyInject()` on `TemplatingService`), which selects the engine by the source's extension | `PugRenderer` from `@spinajs/templates-pug` | Any registered text engine | Pass a source path with that engine's extension to `ImageRenderer.renderToFile()` or `Templates.compileToFile(path, 'image', ...)` |

### `ImageRenderer` members

| Member | Effect |
| --- | --- |
| `Type` | `'image'`. Used by `Templates.compileToFile(template, 'image', ...)`. |
| `Extension` | `.<screenshotOptions.type>`, or `.png` when no type is set. `Templates` picks the renderer by it. |
| `ServiceName` | Same as `Extension` (from `TemplateRenderer`); the key when the renderers are injected as a map. |
| `renderToFile(template, model, filePath, language?, options?)` | Compiles the template's source and screenshots it to `filePath`. `options.onProgress` receives progress. |
| `renderHtmlToFile(html, filePath, options?)` | Screenshots raw HTML. `options`: `assetBasePath`, `viewport`, `onProgress`. |
| `render()` | Throws `NotSupported('cannot render puppeteer template to string')`. |
| `dispose()` | Closes the pooled browser, then runs `AsyncService.dispose()`. `DI.dispose()` calls it. |

## Important behaviour

- **Only `.png` goes through `Templates`.** The instance `Templates` holds is built without screenshot options, so its `Extension` is `.png`. `templates.renderToFile('card.jpeg', ...)` throws `InvalidOperation`. Resolve a JPEG renderer for JPEG.
- **The image format follows the output path.** The `Templates` instance passes no `type` to `page.screenshot()`, so Puppeteer derives the format from the extension of `filePath`.
- **An output path reads the `.pug` file next to it.** `card.png` and `card` (no extension) read `card.pug`, also in a JPEG renderer. `card.handlebars` is compiled as it is when that engine is registered. Any other extension gets `.pug` appended: `card.v2` reads `card.v2.pug`.
- **The output directory must exist.** `renderToFile()` and `renderHtmlToFile()` do not create it; the `render-image` command does.
- **`render()` and `Templates.render()` throw** for `.png`: there is no string output.
- **One Chromium per renderer instance.** It launches on the first render, relaunches when it crashes or disconnects, and closes only on `dispose()`. Concurrent renders share it, without a limit; each gets its own page and its own asset server ([Cap concurrent renders](../templates-puppeteer/recipes/02-cap-concurrent-renders.md)).
- **Equal options share an instance.** `DI.resolve(ImageRenderer, [options])` returns one renderer, with one browser, per distinct option set. The comparison is on JSON, so key order counts.
- **`DI.dispose()` closes every renderer.** Call it at the end of a script or at shutdown; until then the browser keeps the Node process alive. `dispose()` on one renderer fails the renders others still run with the same options.
- **Everything in the served directory is reachable** from the page while it renders. The server listens on `127.0.0.1` only and closes after each render. Keep secrets out of template and asset directories.
- **CSP is bypassed** on every page (`setBypassCSP(true)`), so inline scripts and styles in templates run. For HTML that users write, see [Untrusted content](../templates-puppeteer/06-untrusted-content.md).
- **Timeouts close the page, not the browser.** When `renderTimeout` passes, the watchdog closes the page and the pending Puppeteer call rejects. Other renders on the same browser continue. A page that hangs during `page.screenshot()` is the exception: Puppeteer closes and opens no page until that call ends, at the latest after `args.protocolTimeout` (180 s by default), so other renders wait too.
- **Progress callbacks are fire-and-forget.** `onProgress` is never awaited and its errors are swallowed. Phases: `starting`, `preparing`, `loading`, `rendering`, `done` or `failed`. See [Render progress](../templates-puppeteer/02-render-progress.md) for the counters and the `__spinajs_progress__:` console protocol.

## Best practices

- Reference assets in templates with `__http_template_address__`: ``img(src=`${__http_template_address__}/logo.png`)``. A relative URL does not resolve in a template.
- Pass `viewport` to `renderHtmlToFile()` for captures you compare across runs; the default viewport is Puppeteer's.
- Keep the screenshot options constant; each distinct set owns a Chromium process until `DI.dispose()`.
- Wait for web fonts before the screenshot when a template uses `@font-face`: override `performRender()` ([Extending the renderer](04-custom-image-renderers.md)).
- When the model carries a secret, pass its values in `redact`: a failed template compile then reports none of them, in the log lines and progress messages too. A later error, eg. from your own `performRender()`, is logged without the list. See [Secret redaction](../templates/05-secret-redaction.md#important-behaviour).

## Patterns and antipatterns

```ts
// Don't: the clip depends on the request, so every new height keeps one more Chromium running
const renderer = await DI.resolve(ImageRenderer, [{ type: 'png', clip: { x: 0, y: 0, width: 960, height: chart.height } }]);

// Do: constant options; the viewport is a render argument
const renderer = await DI.resolve(ImageRenderer, [{ type: 'png' }]);
await renderer.renderHtmlToFile(html, file, { viewport: { width: 960, height: chart.height } });
```

## Examples

### Generate an Open Graph image for a blog post

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { RenderPhase, Templates } from '@spinajs/templates';
import '@spinajs/templates-image';

interface BlogPost {
  slug: string;
  title: string;
  author: string;
}

async function renderOgImage(post: BlogPost): Promise<string> {
  await DI.resolve(Configuration);
  const templates = await DI.resolve(Templates);
  const output = `public/og/${post.slug}.png`;

  // Compiles templates/og/post.pug and screenshots it; `en` selects the translation file.
  await templates.renderToFile('templates/og/post.png', { title: post.title, author: post.author }, output, 'en', {
    onProgress: (p) => {
      if (p.phase === RenderPhase.Failed) {
        console.error(`OG image for ${post.slug} failed: ${p.message ?? ''}`);
      }
    },
  });

  return output;
}

void renderOgImage({ slug: 'hello-world', title: 'Hello, world', author: 'Anna' });
```

### Render a JPEG receipt from HTML you already have

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ImageRenderer } from '@spinajs/templates-image';

async function receiptToJpeg(receiptHtml: string, orderId: string): Promise<void> {
  await DI.resolve(Configuration);
  const renderer = await DI.resolve(ImageRenderer, [{ type: 'jpeg', quality: 85, fullPage: true }]);

  await renderer.renderHtmlToFile(receiptHtml, `receipts/${orderId}.jpeg`, {
    // `<img src="logo.png">` in the HTML loads from this directory
    assetBasePath: 'assets/receipts',
    viewport: { width: 600, height: 800, deviceScaleFactor: 2 },
  });
}

void receiptToJpeg('<html><body><img src="logo.png"><h1>Order 1042</h1></body></html>', '1042');
```

### Capture one region of a dashboard

```ts sample
import { DI } from '@spinajs/di';
import { ImageRenderer } from '@spinajs/templates-image';

async function chartSnapshot(dashboardHtml: string, file: string): Promise<void> {
  // The clip applies to every render of this instance.
  const renderer = await DI.resolve(ImageRenderer, [{ type: 'png', clip: { x: 0, y: 120, width: 960, height: 400 }, omitBackground: true }]);

  await renderer.renderHtmlToFile(dashboardHtml, file, { assetBasePath: 'assets/dashboard', viewport: { width: 960, height: 720 } });
}

void chartSnapshot('<html><body><div id="chart"></div></body></html>', 'reports/weekly-chart.png');
```

## Related

- [Configuration](02-configuration.md): the `templates.image` keys the renderer reads.
- [Extending the renderer](04-custom-image-renderers.md): subclass, replace or add renderers.
- [`@spinajs/templates`](../templates/README.md): `Templates`, `TemplateRenderer`, `IRenderOptions` and progress types.
- [`@spinajs/templates-puppeteer`](../templates-puppeteer/README.md): the base class, browser pool and asset server.
- [Lifetimes](../di/04-lifetimes.md): how `@PerInstanceCheck()` picks an instance.
