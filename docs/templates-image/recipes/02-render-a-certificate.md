# Render a certificate in the recipient's language

Course completion certificates, award diplomas and event badges are the same layout with a different name, date and language each time. Keep the layout in one Pug template, translate its fixed text with the Pug translation helpers, and render a print-size JPEG per recipient with one `ImageRenderer`.

## When to use

- A batch job or a "Download certificate" button produces one image per person.
- The fixed text must follow the recipient's language, not the server's.
- The image goes to print or into a PDF later, so it needs more pixels than the screen size.

## What you need

- Packages: `@spinajs/templates-image`, `@spinajs/templates`, `@spinajs/intl`, `@spinajs/di`, `@spinajs/configuration`
- Phrase files in a folder listed in `system.dirs.locales`, as in [Translate your app into several languages](../../intl/recipes/01-translate-your-app.md). `locales/pl.json`:

```json
{
  "Certificate of completion": "Certyfikat ukończenia",
  "This certifies that": "Niniejszym zaświadcza się, że",
  "has completed the course %s": "ukończył(a) kurs %s"
}
```

- The template and its images in one folder: `templates/certificates/certificate.pug` and `templates/certificates/seal.png`.

## Steps

1. Write the certificate at its final CSS size. A4 landscape at 96 CSS pixels per inch is 1123 x 794. Load images through `__http_template_address__`, the address of the asset server that serves the template's folder during the render. `templates/certificates/certificate.pug`:

```pug
doctype html
html
  head
    meta(charset="utf-8")
    style.
      body { margin: 0; }
      .certificate { width: 1123px; height: 794px; box-sizing: border-box; padding: 80px; text-align: center; background: #fffdf7; font-family: Georgia, serif; }
      h1 { font-size: 56px; margin: 24px 0; }
      .name { font-size: 44px; font-style: italic; }
  body
    .certificate
      img(src=`${__http_template_address__}/seal.png` width="120")
      h1= __('Certificate of completion')
      p= __('This certifies that')
      p.name= recipient
      p= __('has completed the course %s', course)
      p= issuedOn
```

2. Resolve one `ImageRenderer` for the batch. The `clip` cuts the screenshot to the certificate, and `scale: 2` captures it at twice the pixel density: 2246 x 1588 pixels.
3. For each recipient, create the output folder and call `renderToFile()` with the template path, the model, the output path and the recipient's language.
4. Dispose the renderer, or the whole container, when the batch is done. Until then its Chromium keeps the process alive.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { ensureParentDir, RenderPhase } from '@spinajs/templates';
import { ImageRenderer } from '@spinajs/templates-image';

interface ICertificate {
  id: string;
  recipient: string;
  course: string;
  language: string;
}

const A4_LANDSCAPE = { x: 0, y: 0, width: 1123, height: 794, scale: 2 };

async function renderCertificates(certificates: ICertificate[]): Promise<string[]> {
  const renderer = await DI.resolve(ImageRenderer, [{ type: 'jpeg', quality: 92, clip: A4_LANDSCAPE }]);
  const files: string[] = [];

  for (const certificate of certificates) {
    const output = `./out/certificates/${certificate.id}.jpeg`;
    const issuedOn = new Date().toLocaleDateString(certificate.language, { dateStyle: 'long' });

    ensureParentDir(output);
    await renderer.renderToFile('./templates/certificates/certificate.pug', { ...certificate, issuedOn }, output, certificate.language, {
      onProgress: (p) => {
        if (p.phase === RenderPhase.Failed) {
          console.error(`Certificate ${certificate.id} failed: ${p.message ?? ''}`);
        }
      },
    });

    files.push(output);
  }

  return files;
}

async function main(): Promise<void> {
  await DI.resolve(Configuration);

  try {
    await renderCertificates([
      { id: 'c-1042', recipient: 'Anna Nowak', course: 'TypeScript Basics', language: 'pl' },
      { id: 'c-1043', recipient: 'John Smith', course: 'TypeScript Basics', language: 'en' },
    ]);
  } finally {
    await DI.dispose();
  }
}

void main();
```

## How it works

1. `renderToFile()` starts an asset server on `127.0.0.1` for the template's folder, takes the renderer's pooled Chromium and opens a page.
2. It compiles the template through `Templates.render()` with the language and the model, plus two keys: `__http_template_port__` and `__http_template_address__` (`http://127.0.0.1:<port>`). Model keys with the same names win.
3. The Pug helpers `__` and `__n` translate into the language you passed. Without one they use the language of the current async context, then `intl.defaultLocale`. See [Translation helpers](../../templates-pug/02-translation-helpers.md).
4. The page loads the HTML and the seal image, and `page.screenshot()` writes the clipped area to the output path. The page and the asset server close; the browser stays for the next certificate.

Which file is compiled depends on the extension of the template path:

| Template path | Compiled source |
| --- | --- |
| `certificate.pug`, `certificate.handlebars` (any engine that renders to a string) | The file itself, through that engine |
| `certificate.jpeg` (this renderer's `Extension`), `certificate.png`, `certificate.pdf` (another loaded browser renderer's) | The sibling `certificate.pug` |
| `certificate` (no extension) | `certificate.pug` |

The details are in [Image renderer](../01-image-renderer.md#rendering-a-template-to-a-file).

## Variations

- **PNG through `Templates`, no renderer to resolve.** The `ImageRenderer` that `Templates` holds writes PNG: `templates.renderToFile('./templates/certificates/certificate.png', model, output, 'pl')`, or `templates.compileToFile('./templates/certificates/certificate.pug', 'image', model, output, 'pl')`. It has no screenshot options, so the size is the 800 x 600 default viewport. Both calls redact `options.redact` values from errors; a renderer you resolve yourself does not.
- **The whole page instead of a clip.** `{ type: 'png', fullPage: true }` grows the viewport to the page's scroll size. `clip` and `fullPage` cannot be combined.
- **A default viewport for every render.** Puppeteer's `defaultViewport` launch option sets the size and scale of every page, also for `.png` renders through `Templates`. It is read when Chromium starts:

```js
export default {
  templates: {
    image: {
      args: { headless: true, defaultViewport: { width: 1123, height: 794, deviceScaleFactor: 2 } },
    },
  },
};
```

- **A Handlebars template.** Import `@spinajs/templates-handlebars` and pass `certificate.handlebars`; it is compiled as is.
- **Show progress to the user.** `onProgress` gets every phase with a `percent`. Store it where the UI reads it, as in [Render documents in background jobs](../../templates/recipes/05-render-in-background-jobs.md).
- **Upload instead of keeping a local file.** Render into a temp file and write it to an `@spinajs/fs` provider. See [Build a zip export in a temp file system](../../fs/recipes/03-zip-export-with-temp-files.md).

## Pitfalls

- **Relative image URLs do not load in templates.** `renderToFile()` adds no `<base>` tag, so `img(src="seal.png")` points nowhere. Use `__http_template_address__`, or compile the template yourself and call `renderHtmlToFile()` as in [Render a social share image at an exact size](01-render-a-social-share-image.md).
- **A clip larger than the content shows the background.** The clip is in CSS pixels from the top left corner; keep it equal to the certificate's CSS size and set `body { margin: 0; }`.
- **`quality` needs `jpeg` or `webp`.** With `type: 'png'` Puppeteer throws.
- **Dispose once, not per certificate.** `dispose()` closes the Chromium; the next render launches a new one.
- **The output folder is not created.** Call `ensureParentDir()` first.

## See also

- [Image renderer](../01-image-renderer.md)
- [Configuration](../02-configuration.md)
- [Translation helpers](../../templates-pug/02-translation-helpers.md)
- [Render a social share image at an exact size](01-render-a-social-share-image.md)
