# Render a social share image at an exact size

A link to a blog post looks better on social sites and chat apps with a card image: the title, the author and your logo on a 1200 x 630 picture. Write the card as a Pug template with plain CSS, compile it with `Templates`, and let `ImageRenderer` screenshot it at a fixed viewport, so every card has the same size and pixel density.

## When to use

- A post, a product or a profile page needs an Open Graph (`og:image`) or a large X card image.
- The image shows data that changes (title, price, rating), so drawing it by hand for every page does not scale.
- You need a fixed output size, or a 2x version for high-density screens.

## What you need

- Packages: `@spinajs/templates-image`, `@spinajs/templates`, `@spinajs/di`, `@spinajs/configuration`. `@spinajs/templates-image` registers the Pug engine for you through `@spinajs/templates-puppeteer`.
- A Chromium that Puppeteer can launch: the one downloaded on install, or `templates.image.executablePath` ([Configuration](../02-configuration.md)).
- A template folder with the card and its assets, eg. `templates/share/post.pug`, `templates/share/card.css` and `templates/share/logo.svg`.

## Steps

1. Write the card. Size the root element in CSS pixels to the viewport you will render at, and reference the stylesheet and the logo by relative URLs. `templates/share/post.pug`:

```pug
doctype html
html
  head
    meta(charset="utf-8")
    link(rel="stylesheet" href="card.css")
  body
    .card
      img.logo(src="logo.svg")
      h1= title
      p #{author} · #{readingMinutes} min read
```

`templates/share/card.css`:

```css
body { margin: 0; }
.card { width: 1200px; height: 630px; box-sizing: border-box; padding: 72px; background: #0f172a; color: #f8fafc; font-family: system-ui, sans-serif; }
.logo { height: 48px; }
h1 { font-size: 64px; line-height: 1.1; margin: 48px 0 24px; }
p { font-size: 28px; opacity: 0.8; }
```

2. Compile the template to HTML with `Templates.render()`. The `.pug` extension picks the Pug engine, which returns a string.
3. Resolve an `ImageRenderer` with the screenshot options for the output format. Resolving with the same options again returns the same instance, and with it the same Chromium.
4. Create the output folder with `ensureParentDir()`: the screenshot does not create it.
5. Call `renderHtmlToFile()` with the HTML, the output path, the template folder as `assetBasePath` and a `viewport` with the card size.

```ts sample
import { Autoinject, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ensureParentDir, Templates } from '@spinajs/templates';
import { ImageRenderer } from '@spinajs/templates-image';

interface IPost {
  slug: string;
  title: string;
  author: string;
  readingMinutes: number;
}

// The size Open Graph and large X cards expect, in CSS pixels.
const CARD_VIEWPORT = { width: 1200, height: 630, deviceScaleFactor: 1 };

class ShareImages {
  @Autoinject(Templates)
  protected Templates: Templates;

  public async render(post: IPost): Promise<string> {
    const output = `./public/share/${post.slug}.jpeg`;
    const renderer = await DI.resolve(ImageRenderer, [{ type: 'jpeg', quality: 85 }]);

    const html = await this.Templates.render('./templates/share/post.pug', post);

    ensureParentDir(output);
    await renderer.renderHtmlToFile(html, output, {
      // card.css and logo.svg load from this folder
      assetBasePath: './templates/share',
      viewport: CARD_VIEWPORT,
    });

    return output;
  }
}

async function main(): Promise<void> {
  await DI.resolve(Configuration);
  const shareImages = await DI.resolve(ShareImages);

  try {
    console.log(await shareImages.render({ slug: 'hello-world', title: 'Hello, world', author: 'Anna', readingMinutes: 4 }));
  } finally {
    // closes the pooled Chromium so the script can exit
    await DI.dispose();
  }
}

void main();
```

Point the page's `og:image` meta tag at the public URL of `public/share/hello-world.jpeg`.

## How it works

```mermaid
sequenceDiagram
  participant App as ShareImages
  participant T as Templates
  participant IR as ImageRenderer
  participant AS as Asset server
  participant Page as Chromium page
  App->>T: render('post.pug', post)
  T-->>App: HTML string
  App->>IR: renderHtmlToFile(html, output, options)
  IR->>AS: serve('./templates/share') on 127.0.0.1
  IR->>Page: setViewport(1200 x 630, scale 1)
  IR->>Page: setContent(html with base href)
  Page->>AS: GET card.css, logo.svg
  IR->>Page: screenshot(path, type jpeg, quality 85)
  IR->>Page: close()
```

- `renderHtmlToFile()` starts a short-lived static server on `127.0.0.1` for `assetBasePath`, and inserts `<base href="http://127.0.0.1:<port>/">` into `<head>`. That is why `card.css` and `logo.svg` work as relative URLs. HTML that already has a `<base>` tag keeps it.
- `viewport` goes to `page.setViewport()` before the content loads. With no `clip` and no `fullPage`, the screenshot is the viewport: `width x deviceScaleFactor` by `height x deviceScaleFactor` pixels.
- The screenshot options you resolved with go to `page.screenshot()` unchanged: `type`, `quality`, `clip`, `fullPage`, `omitBackground`.
- The renderer keeps one Chromium per instance and opens a page per render. `DI.dispose()` closes it.

The full flow, with every step and error, is in [Image renderer](../01-image-renderer.md#rendering-raw-html-to-a-file).

## Variations

- **A 2x image for high-density screens.** Keep the CSS size and raise the scale: `{ width: 1200, height: 630, deviceScaleFactor: 2 }` writes 2400 x 1260 pixels with sharp text.
- **Square, story and banner sizes from one template.** The viewport is per call, so one renderer can write `1080 x 1080` and `1080 x 1920` versions. Size the root element with `100vw` and `100vh` instead of fixed pixels.
- **PNG or WebP.** Resolve with `{ type: 'png' }` for flat colours and text, or `{ type: 'webp', quality: 80 }` for smaller files. Each option set is its own renderer and its own Chromium.
- **A transparent background.** `{ type: 'png', omitBackground: true }` with no background on `html`, `body` and the card gives a PNG with alpha, eg. a badge to put over other images.
- **Translated cards.** `this.Templates.render('./templates/share/post.pug', post, 'pl')` renders the Pug translation helpers in Polish. See [Render a certificate in the recipient's language](02-render-a-certificate.md).
- **Preview a card from the terminal.** `spinajs render-image templates/share/post.pug -t -m fixtures/post.json -o .tmp/post.png --width 1200 --height 630` runs the same two steps. See [`render-image` command](../03-render-image-command.md).

## Pitfalls

- **No viewport means Puppeteer's default.** Without `viewport` the page is 800 x 600, and the card is cut or padded. Always pass it for images with a fixed size.
- **`quality` with PNG throws.** Puppeteer accepts `quality` only for `jpeg` and `webp`.
- **The output extension does not convert.** A renderer resolved with `type: 'jpeg'` writes JPEG bytes into `card.png` if you name the file so. Keep the extension and `type` in step.
- **Web fonts may not be ready.** The screenshot follows the page `load` event. A `@font-face` font that loads late shows the fallback font; wait for `document.fonts.ready` in a subclass, see [Extending the renderer](../04-custom-image-renderers.md).
- **Everything in `assetBasePath` is reachable** from the page while it renders. Keep secrets out of the template folder.
- **Do not render on every request.** Each render opens a Chromium page, starts an asset server and waits for every asset. Render when the post is published or changed, and serve the file. To render in a queue job, see [Render documents in background jobs](../../templates/recipes/05-render-in-background-jobs.md).

## See also

- [Image renderer](../01-image-renderer.md)
- [Configuration](../02-configuration.md)
- [Render a template to a string or a file](../../templates/recipes/01-render-a-template.md)
- [Serve files and generated downloads](../../http/recipes/05-serve-files-and-downloads.md)
