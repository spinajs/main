# Untrusted content

A renderer opens your HTML in a real browser on your server, with your server's network access. That is fine for templates you wrote. When users write the HTML, or part of it, render it with a class that switches scripts off and lets the page load only its own assets. When the page also needs public addresses, keep scripts off and [block chosen addresses](#block-chosen-addresses) instead of all others.

## What a page can do

| The page | By default | With the renderer below |
| --- | --- | --- |
| Files in the asset directory (the template's directory, or `assetBasePath`) | Every file except dot-files | Same |
| `http(s)` addresses, also those of your internal network, in images, styles, fonts, iframes and scripts | Loaded | Blocked |
| `data:` URLs | Loaded | Loaded |
| `file://` | Refused by Chromium | Refused |
| Scripts | Run; a Content-Security-Policy in the HTML is bypassed | Do not run |

## Render HTML that users write

```ts sample
import { join } from 'path';
import { Page } from 'puppeteer';
import { DI } from '@spinajs/di';
import { RenderProgressCallback } from '@spinajs/templates';
import { PdfRenderer } from '@spinajs/templates-pdf';

export class UntrustedPdfRenderer extends PdfRenderer {
  protected async renderContentToFile(
    filePath: string,
    opts: { assetBasePath?: string; onProgress?: RenderProgressCallback },
    prepare: (page: Page, httpPort: number, markLoading: () => void) => Promise<void>,
  ): Promise<void> {
    return super.renderContentToFile(filePath, opts, async (page, httpPort, markLoading) => {
      // interception does not see WebSocket connections: without scripts there are none
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        const url = new URL(request.url());
        const allowed = url.origin === `http://127.0.0.1:${httpPort}` || url.protocol === 'data:';
        void (allowed ? request.continue() : request.abort());
      });

      await prepare(page, httpPort, markLoading);
    });
  }
}

export async function printUserLetter(html: string, output: string): Promise<void> {
  const renderer = await DI.resolve(UntrustedPdfRenderer, [{ format: 'A4', printBackground: true }]);

  // a directory that holds only the files a letter may use
  await renderer.renderHtmlToFile(html, output, { assetBasePath: join('assets', 'letter') });
}
```

`UntrustedPdfRenderer` is not registered under `TemplateRenderer`, so `Templates` keeps `PdfRenderer` for your own templates. To use it for every `.pdf`, register it as in [Extend a shipped renderer](03-custom-renderers.md#extend-a-shipped-renderer-block-remote-requests). The same `renderContentToFile()` works in a subclass of `ImageRenderer`.

## Block chosen addresses

`blockedAddresses` in the renderer's config (`templates.pdf`, `templates.image` or your own key) lists IP addresses and CIDR subnets a page may not load from. It is empty by default: nothing is checked. This list covers the private, loopback, link-local and unique-local ranges; link-local includes the metadata address of cloud hosts.

```ts
// config/templates.ts in your app
export default {
  templates: {
    pdf: {
      blockedAddresses: [
        '0.0.0.0/8', // this host
        '10.0.0.0/8', // private
        '100.64.0.0/10', // shared address space of providers
        '127.0.0.0/8', // loopback
        '169.254.0.0/16', // link-local
        '172.16.0.0/12', // private
        '192.168.0.0/16', // private
        '::/128', // this host
        '::1/128', // loopback
        'fc00::/7', // unique-local
        'fe80::/10', // link-local
      ],
    },
  },
};
```

- Every `http(s)` request of the page, its iframes and their workers is checked, each redirect again. A host name is resolved first and refused when **any** of its addresses is listed, or when it does not resolve.
- An IPv4 entry also matches the IPv4-mapped IPv6 form. Host names, wildcards and `a-b` ranges are not entries: they fail the boot with `InvalidConfiguration`. An entry that only looks like an address, or a subnet with host bits set (`10.0.0.1/8`), fails each render with `InvalidOption`.
- The asset server of the render always answers, also with `127.0.0.0/8` in the list. `data:`, `blob:` and `about:` URLs load; other schemes are refused.
- A refused request does not fail the render. The log names it with `net::ERR_BLOCKED_BY_CLIENT`.
- With a list set, a request that a Web Worker sends as soon as it starts can stay unanswered, also to an address that is not listed. Do not let a render wait for it.
- A subclass that intercepts requests itself passes a priority, `request.continue({}, 0)`. A `request.continue()` without one is final and lets a listed address through.

The list lowers the risk; it is not a boundary:

- **Scripts can get around it.** WebSocket and WebRTC connections, popups, shared workers, workers started by a worker and pages that a script preloads are not reliably checked, and a preloaded page can end up in the output. For HTML that users write, switch scripts off too: `page.setJavaScriptEnabled(false)`, as in the renderer above.
- **Hints still send a request.** `<link rel="prefetch">` and `<link rel="prerender">` reach a listed address without scripts; the answer does not get into the output. `<link rel="preconnect">` opens a connection.
- **Chromium resolves the name again.** A DNS answer that changes between the check and the load gets through.

The real boundary is the network: run the renderer on a host or in a container that cannot reach internal servers, for example a [render worker](../queue-templates-pdf/03-render-worker.md) with its own egress rules.

## Important behaviour

- Always pass `assetBasePath` to `renderHtmlToFile()`. The default is the output file's directory, so a page could embed the documents already written there.
- A blocked request does not fail the render: the image is missing, `resourcesFailed` in [render progress](02-render-progress.md) counts it and a log line names it.
- HTML that redirects itself (`<meta http-equiv="refresh">`) can make the render fail; the target is not loaded.
- Page scripts are off, so in-page progress (`__spinajs_progress__:`) and charts drawn by scripts do not work. `page.evaluate()` in your own hooks still does.
- Keep `renderTimeout` above `0`: it is the limit for a page made to be slow.
- Keep Chromium's sandbox on. Do not pass `--no-sandbox` to a browser that opens HTML from users; give it its own [config section](03-custom-renderers.md) when another renderer needs that flag.
- A template that only prints user **values** is trusted HTML as long as they are escaped: `#{value}` in Pug and `{{value}}` in Handlebars escape, `!{value}` and `{{{value}}}` do not.
- For renders in a queue worker, register the class in your own [worker entry](../queue-templates-pdf/06-custom-worker-entry.md): the shipped worker resolves `PdfRenderer`.

## Related

- [Local asset server](05-local-asset-server.md): what is served, and where.
- [Browser pool](04-browser-pool.md): launch options, crashes and shutdown.
- [Cap concurrent renders](recipes/02-cap-concurrent-renders.md): limits how many pages users can open at once.
