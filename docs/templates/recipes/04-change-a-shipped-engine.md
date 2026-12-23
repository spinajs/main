# Change or replace a shipped engine

Every engine is a DI class registered under `TemplateRenderer`. To change one, subclass it, register the subclass and unregister the original; to replace it, for example with a fake in tests, register any class with the same extension and type. The code that calls `Templates` does not change.

## When to use

- Every template of one engine needs the same values: the product name, the support address, the public URL.
- An engine needs different compile options, sources or helpers than it ships with.
- A test must check what a service renders without Chromium, files or a real engine.

## What you need

- Packages: `@spinajs/templates`, `@spinajs/di`, and the engine package you change, eg. `@spinajs/templates-handlebars`.
- A module imported at startup, before anything resolves `Templates`, that holds the registration changes.
- In the first sample, `app.publicUrl` and `app.supportEmail` are your application's own config keys.

## Steps

1. Subclass the shipped renderer and override the hook you need. `buildContext(model, language)` builds the values every template sees.
2. Decorate the subclass with `@Injectable(TemplateRenderer)`.
3. Call `DI.unregister(<ShippedRenderer>)`. The first registered renderer wins an extension, and the shipped class registered itself on import.

```ts sample
import { Config } from '@spinajs/configuration';
import { DI, Injectable, Singleton } from '@spinajs/di';
import { TemplateRenderer, Templates } from '@spinajs/templates';
import { HandlebarsRenderer } from '@spinajs/templates-handlebars';

@Singleton()
@Injectable(TemplateRenderer)
export class BrandedHandlebarsRenderer extends HandlebarsRenderer {
  @Config('app.publicUrl', { defaultValue: 'https://app.example.com' })
  protected PublicUrl: string;

  @Config('app.supportEmail', { defaultValue: 'support@example.com' })
  protected SupportEmail: string;

  protected buildContext(model: unknown, language: string): Record<string, unknown> {
    return {
      brand: { name: 'Acme Billing', url: this.PublicUrl, supportEmail: this.SupportEmail },
      year: new Date().getFullYear(),
      ...super.buildContext(model, language),
    };
  }
}

DI.unregister(HandlebarsRenderer);

async function main() {
  const templates = await DI.resolve(Templates);

  // footer.handlebars can use {{brand.name}}, {{brand.supportEmail}} and {{year}} without the caller passing them
  console.log(await templates.render('./views/mail/footer.handlebars', { name: 'Alice' }, 'en'));
  console.log(templates.getRendererFor('.handlebars') instanceof BrandedHandlebarsRenderer);
}

void main();
```

4. In tests, replace a slow engine with a recording fake. Take `DI.snapshot()` before anything resolves `Templates`, swap the renderer, and `DI.restore()` afterwards, so the next test gets the real list back.

```ts sample
import assert from 'node:assert';
import '@spinajs/templates-pdf';
import { Autoinject, DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { TemplateRenderer, Templates } from '@spinajs/templates';
import { PdfRenderer } from '@spinajs/templates-pdf';

class InvoiceService {
  @Autoinject(Templates)
  protected Templates: Templates;

  public async issue(invoiceNo: string, language: string) {
    await this.Templates.renderToFile('./views/invoice.pdf', { invoiceNo }, `./out/${invoiceNo}.pdf`, language);
  }
}

class FakePdfRenderer extends TemplateRenderer {
  public readonly Rendered: Array<{ template: string; model: unknown; filePath: string; language?: string }> = [];

  public get Type() {
    return 'pdf';
  }

  public get Extension() {
    return '.pdf';
  }

  public async render(): Promise<string> {
    throw new NotSupported('pdf renders to files only');
  }

  public async renderToFile(template: string, model: unknown, filePath: string, language?: string): Promise<void> {
    this.Rendered.push({ template, model, filePath, language });
  }
}

async function testIssueRendersInvoice() {
  const snapshot = DI.snapshot();
  try {
    DI.unregister(PdfRenderer);
    DI.register(FakePdfRenderer).as(TemplateRenderer);

    const templates = await DI.resolve(Templates);
    await DI.resolve(InvoiceService).issue('FV-17', 'pl');

    const fake = templates.getRendererFor('.pdf') as FakePdfRenderer;
    assert.deepStrictEqual(fake.Rendered, [{ template: './views/invoice.pdf', model: { invoiceNo: 'FV-17' }, filePath: './out/FV-17.pdf', language: 'pl' }]);
  } finally {
    await DI.restore(snapshot);
  }
}

void testIssueRendersInvoice();
```

## How it works

- `@Injectable(TemplateRenderer)` and `DI.register(X).as(TemplateRenderer)` append a class to the renderer list. `DI.unregister(HandlebarsRenderer)` removes the entry with that class name only, so your subclass, which has another name, stays.
- `DI.register(BrandedHandlebarsRenderer).as(HandlebarsRenderer)` is a shorter way to the same result: the subclass takes the place of the shipped class in the list, without `@Injectable()` and `DI.unregister()`.
- `Templates` reads the list once, on its first resolve, and picks the first renderer whose `Extension` (for `render`) or `Type` (for `compile`) matches. Whatever is registered at that moment is what the app uses.
- `super.buildContext()` is spread last, so a value the caller passes in the model wins over the shared one. The handlebars context must keep `lang`: its translation helpers read it.
- `DI.snapshot()` copies the container's registrations and cache; `DI.restore()` disposes what was built since and puts the copy back. See the `snapshot()` row in [Child containers](../../di/05-child-containers.md#container-api).

More hooks per engine: [Custom renderers](../06-custom-renderers.md) and [Compiled template renderer](../07-compiled-template-renderer.md#extend-a-shipped-engine).

## Variations

- **Handlebars helpers and partials** are registered on the shared Handlebars environment, not through DI. See [Custom helpers and partials](../../templates-handlebars/03-custom-helpers-and-partials.md).
- **Other handlebars hooks**: pre-process sources in `compile()`, serve `.hbs` files by overriding `Extension` and `Type`. See [Customizing the renderer](../../templates-handlebars/04-customizing-the-renderer.md).
- **Pug**: compile options come from the `templates.pug` config key; helpers and a per-tenant `basedir` are in [Customizing `PugRenderer`](../../templates-pug/03-customizing-pug-renderer.md).
- **PDF and images**: page size, margins and Chromium options are config; a new browser-based format is a `PuppeteerRenderer` subclass. See [Customizing the PDF renderer](../../templates-pdf/06-customizing-the-pdf-renderer.md).
- **Change how an engine is chosen,** not the engine: subclass `Templates`, eg. to add a default extension to template names. See [Replacing the `Templates` service](../08-replacing-the-templates-service.md).

## Pitfalls

- **Forgetting `DI.unregister()`.** The subclass is registered but never used: the shipped class still comes first for its extension.
- **Changing registrations after `Templates` was resolved.** The existing instance keeps its list. In an app, change them in the entry module; in tests, take the snapshot before the test bootstrap resolves `Templates`.
- **An undecorated subclass is not in the list.** Decorate the subclass itself with `@Injectable(TemplateRenderer)`, or register it with `.as(<ShippedRenderer>)`.
- **Mutating the model in `buildContext()`.** Return a new object; callers reuse models.
- **Unregistering a dependency.** `@spinajs/templates-mjml` renders through the `handlebars` renderer and the PDF and image engines through the `.pug` one. A replacement must keep the `Type` and `Extension` they look up.

## See also

- [Custom renderers](../06-custom-renderers.md#templaterenderer-replace-a-shipped-renderer)
- [Compiled template renderer](../07-compiled-template-renderer.md)
- [Add your own template engine or output format](03-add-an-engine.md)
- [Registering services](../../di/01-registering-services.md)
