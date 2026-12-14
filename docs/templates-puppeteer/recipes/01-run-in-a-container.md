# Run the PDF renderer in a Docker container

A container image is the usual place where Puppeteer breaks: no Chromium download at build time, no user namespaces for Chromium's sandbox, a 64 MB `/dev/shm`, and no fonts. This recipe installs a system Chromium, points the renderer at it with the right flags, checks at startup that Chromium launches, and closes it when the container stops.

## When to use

- Your app renders PDFs or screenshots with `@spinajs/templates-pdf` or `@spinajs/templates-image` and ships as a Docker image.
- The build cannot download Chromium (no network, a proxy, a locked-down CI).
- Renders work on your machine but fail in the container with `Failed to launch the browser process`, `No usable sandbox!` or a crashed page.

## What you need

- Packages: `@spinajs/templates-pdf` (it brings `@spinajs/templates-puppeteer`), `@spinajs/configuration`, `@spinajs/di`
- A Debian-based Node image; the steps use `node:22-bookworm-slim`
- The renderer configuration keys from [Rendering to files](../01-rendering-to-files.md#configuration)

## Steps

1. Install Chromium and fonts in the image, and tell Puppeteer not to download its own browser during `npm ci`. `PUPPETEER_SKIP_DOWNLOAD` is read by Puppeteer's install script.

```dockerfile
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

ENV PUPPETEER_SKIP_DOWNLOAD=true \
    CHROME_PATH=/usr/bin/chromium

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .

USER node
CMD ["node", "lib/index.js"]
```

2. Point `templates.pdf` at that Chromium and pass the container flags. Your app's arrays replace the package defaults, so `static.portRange: []` switches the asset server to an OS-assigned port, which never collides with another render or with your app.

```ts sample
// src/config/templates.ts
const config = {
  templates: {
    pdf: {
      executablePath: process.env.CHROME_PATH ?? '/usr/bin/chromium',
      args: {
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      },
      static: {
        portRange: [],
      },
      // a cold container is slower than a laptop
      renderTimeout: 60000,
      renderDurationWarning: 10000,
    },
  },
};

export default config;
```

3. Launch Chromium once at startup and close it on `SIGTERM`. A warm-up render surfaces a missing library or a wrong path when the container starts, not on the first user request. The renderer's `dispose()` closes its pooled Chromium, and `DI.dispose()` closes the rest of the container, so the process can exit before Docker kills it.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { PdfRenderer } from '@spinajs/templates-pdf';
import { tmpdir } from 'os';
import { join } from 'path';

async function startPdfWorker(): Promise<PdfRenderer> {
  await DI.resolve(Configuration);
  const renderer = await DI.resolve(PdfRenderer, [{ format: 'A4', printBackground: true }]);

  // fails fast when Chromium cannot start in this image
  await renderer.renderHtmlToFile('<p>warm-up</p>', join(tmpdir(), 'pdf-warm-up.pdf'));

  process.once('SIGTERM', () => {
    // a renderer resolved with options is not always the instance DI.dispose() closes
    void renderer
      .dispose()
      .then(() => DI.dispose())
      .finally(() => process.exit(0));
  });

  return renderer;
}

void startPdfWorker().then((renderer) =>
  renderer.renderHtmlToFile('<h1>Invoice 2026/12/0042</h1><p>Total: 1250.00 EUR</p>', join(tmpdir(), 'invoice-0042.pdf')),
);
```

4. Start the container with an init process, so the Chromium helper processes that exit are reaped:

```sh
docker run --init my-invoicing-app
```

## How it works

- `PuppeteerRenderer` builds the launch options from `args` and adds `executablePath` when it is set; that value wins over `args.executablePath`. See [Browser pool](../04-browser-pool.md).
- `BrowserPool.acquire()` launches Chromium on the first render only. The warm-up render pays that cost at startup; later renders open a page on the running browser.
- `--no-sandbox` turns off Chromium's sandbox, which needs user namespaces that Docker's default profile usually blocks. `--disable-dev-shm-usage` makes Chromium write shared memory to `/tmp` instead of the small `/dev/shm`, so large pages do not crash the tab.
- `LocalAssetServer` binds to `127.0.0.1` inside the container. Chromium runs in the same container, so it reaches the server; nothing else does. With `portRange: []` the OS picks the port. See [Local asset server](../05-local-asset-server.md).
- `PdfRenderer` reads `templates.pdf`; `ImageRenderer` reads `templates.image`. Each launches its own Chromium. If you use both, set the same keys under `templates.image`.

## Variations

- **Let Puppeteer download Chrome.** Drop `PUPPETEER_SKIP_DOWNLOAD` and `executablePath`; `npm ci` downloads the Chrome build that matches your Puppeteer version. The image still needs Chrome's shared libraries, so keep the `apt-get install chromium` line or install those libraries one by one.
- **Chrome in its own container.** Run a shared Chrome as a sidecar and connect to it with `puppeteer.connect()` from a `BrowserPool` subclass; see [Render in a remote Chrome](../04-browser-pool.md#render-in-a-remote-chrome). The loopback asset server is then out of the browser's reach, so templates must use absolute `http(s)` asset URLs.
- **A function runtime (serverless).** The same `executablePath` and `args.args` keys take the Chromium build your runtime provides. Resolve the renderer outside the handler, so a warm instance reuses the browser instead of launching one per call.
- **Screenshots.** For `ImageRenderer`, repeat the configuration under `templates.image` and warm up with `DI.resolve(ImageRenderer, [{ type: 'png' }])`. See [`@spinajs/templates-image`](../../templates-image/README.md).

## Pitfalls

- **`--no-sandbox` runs page scripts unsandboxed.** Render only HTML you control, or block every request that does not go to the asset server, as in [Extend a shipped renderer: block remote requests](../03-custom-renderers.md#extend-a-shipped-renderer-block-remote-requests).
- **A slim image has almost no fonts.** Text falls back to whatever font is installed, and characters outside it render as boxes. Install the font packages your templates need, or ship the font files next to the template and load them with `@font-face` from `__http_template_address__`.
- **A distro Chromium is not the version Puppeteer was built for.** Puppeteer supports the Chrome version it ships with. If an `apt-get upgrade` brings a Chromium that fails on a Puppeteer call, pin the base image tag or let Puppeteer download its Chrome.
- **Without `dispose()` the container stops slowly.** A live Chromium keeps Node running, so `docker stop` waits for its timeout and sends `SIGKILL`. Handle `SIGTERM` as in step 3.
- **`DI.dispose()` closes only the renderer instances the container cached.** A `PdfRenderer` resolved with another option set than the cached one has its own Chromium; keep it and call its `dispose()` yourself, as step 3 does. See [Renderer instances and PDF options](../../templates-pdf/03-renderer-instances-and-pdf-options.md).
- **`debug.close: false` leaks pages.** It keeps every page and its asset server open; never ship it in an image.

## See also

- [Rendering to files](../01-rendering-to-files.md)
- [Browser pool](../04-browser-pool.md)
- [Local asset server](../05-local-asset-server.md)
- [PDF renderer configuration](../../templates-pdf/02-renderer-configuration.md)
- [Share one Chromium and cap concurrent renders](02-cap-concurrent-renders.md)
