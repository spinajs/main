# `@spinajs/templates-image`

Renders templates and raw HTML to screenshot images (PNG, JPEG, WebP) in headless Chromium. It adds the `ImageRenderer` template engine to `@spinajs/templates` and the `render-image` CLI command.

## Install

```sh
npm install @spinajs/templates-image
```

The package pulls in `puppeteer`, which downloads a Chromium build on install. Point `templates.image.executablePath` at an installed Chrome when the download is not possible ([Configuration](02-configuration.md)).

## Features

| Feature | What it does |
| --- | --- |
| [Image renderer](01-image-renderer.md) | Turn a template or an HTML string into a PNG, JPEG or WebP, whole page or one region |
| [Configuration](02-configuration.md) | Set Chromium launch options, asset server ports, timeouts and debug mode |
| [`render-image` command](03-render-image-command.md) | Turn an HTML file or a template into an image from the command line or CI |
| [Extending the renderer](04-custom-image-renderers.md) | Write a subclass to change the screenshot, add an extension or replace `.png` |
| [Recipes](recipes/README.md) | Step-by-step guides: a share image at an exact size, a translated certificate |

## Quick start

Write the template:

```pug title="templates/welcome-card.pug"
div.card
  h1 Welcome, #{name}
```

Render it to a PNG:

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Templates } from '@spinajs/templates';
import '@spinajs/templates-image';

async function renderWelcomeCard(name: string): Promise<void> {
  await DI.resolve(Configuration);
  const templates = await DI.resolve(Templates);

  // `.png` selects ImageRenderer, which compiles the sibling `welcome-card.pug`.
  await templates.renderToFile('templates/welcome-card.png', { name }, `out/welcome-${name}.png`);

  // Closes the pooled Chromium so the process can exit.
  await DI.dispose();
}

void renderWelcomeCard('anna');
```

## Not in this package

It does not render to a string: `render()` throws `NotSupported`. It does not compare images; the CLI only produces them.

## Related packages

- [`@spinajs/templates`](../templates/README.md): the `Templates` facade and the `TemplateRenderer` base that `ImageRenderer` plugs into.
- [`@spinajs/templates-puppeteer`](../templates-puppeteer/README.md): `PuppeteerRenderer`, the browser pool, the asset server and the [render progress](../templates-puppeteer/02-render-progress.md) `ImageRenderer` inherits.
- [`@spinajs/templates-pdf`](../templates-pdf/README.md): the PDF sibling of this package, built on the same base.
- [`@spinajs/templates-pug`](../templates-pug/README.md): compiles the `.pug` source before the screenshot.
- [`@spinajs/cli`](../cli/README.md): runs the `render-image` command.
- [`@spinajs/di`](../di/README.md): registration, `@PerInstanceCheck()` and list resolution used by the renderer.
