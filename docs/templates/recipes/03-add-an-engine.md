# Add your own template engine or output format

Subclass `TemplateRenderer` and register it with `@Injectable(TemplateRenderer)`. `Templates` then selects your class by its extension or type, times it in a perf span and redacts its errors, like a shipped engine. Extend `CompiledTemplateRenderer` instead when the engine compiles a template file, and you get caching, `fs://` sources and the render language for free.

## When to use

- You need a format no engine package covers: SMS text, calendar invites, vCards, XML feeds, Markdown.
- A library you already use (a Markdown or Liquid engine) should render through the same `Templates` calls as the rest of the app.
- Templates of one kind need a rule checked on every render, eg. a maximum length.

## What you need

- Packages: `@spinajs/templates`, `@spinajs/di`; `@spinajs/intl` for translations, `@spinajs/configuration` for engine options, `@spinajs/exceptions` for errors.
- The module that defines the engine must be imported before `Templates` is first resolved.

## Steps

1. Pick the base class:
   - `CompiledTemplateRenderer` when a template **file** is compiled into a function and then called with the model.
   - `TemplateRenderer` when the output is built from the model alone, with no template file.
2. Return a unique `Type` (the name for `compile()`) and `Extension` with the dot (the match for `render()`).
3. For `CompiledTemplateRenderer`, implement `compile(template)` and `buildContext(model, language)`. Read the source with `this.resolveContent(template)`, which handles both local paths and `fs://` URIs.
4. Read engine options with `@Config('templates.<type>...')`, as the shipped engines do.

The sample adds `.sms` templates: `{{ name }}` placeholders, `{{ __ "phrase" }}` translations and a configurable length limit.

```ts sample
import { Config } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { InvalidArgument, IOFail } from '@spinajs/exceptions';
import { __translate } from '@spinajs/intl';
import { CompiledTemplateRenderer, TemplateRenderer, Templates } from '@spinajs/templates';

type SmsDelegate = (locals: Record<string, unknown>) => string;

@Injectable(TemplateRenderer)
export class SmsRenderer extends CompiledTemplateRenderer<SmsDelegate> {
  @Config('templates.sms.maxLength', { defaultValue: 160 })
  protected MaxLength: number;

  public get Type() {
    return 'sms';
  }

  public get Extension() {
    return '.sms';
  }

  protected async compile(template: string): Promise<SmsDelegate> {
    const source = (await this.resolveContent(template)).trim();
    if (source.length === 0) {
      throw new IOFail(`Template file ${template} is empty`);
    }

    return (locals) => {
      const text = source
        .replace(/\{\{\s*__\s+"([^"]+)"\s*\}\}/g, (_, phrase: string) => (locals.__ as (p: string) => string)(phrase))
        .replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => String(locals[key] ?? ''));

      if (text.length > this.MaxLength) {
        throw new InvalidArgument(`SMS from ${template} has ${text.length} characters, the limit is ${this.MaxLength}`);
      }

      return text;
    };
  }

  protected buildContext(model: unknown, language: string): Record<string, unknown> {
    return { ...(model as object), lang: language, __: __translate(language) };
  }
}

async function main() {
  const templates = await DI.resolve(Templates);

  // ./views/sms/code.sms: {{ __ "Your login code" }}: {{ code }}
  console.log(await templates.render('./views/sms/code.sms', { code: '482913' }, 'pl'));
}

void main();
```

5. For a format built from the model, extend `TemplateRenderer` and write both `render()` and `renderToFile()`. Call it by type, since there is no template file to carry the extension.

```ts sample
import { writeFile } from 'fs/promises';
import { DI, Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { ensureParentDir, TemplateRenderer, Templates } from '@spinajs/templates';

interface IContactCard {
  fullName: string;
  email: string;
  phone?: string;
  company?: string;
}

function vcardText(value: string) {
  return value.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
}

@Injectable(TemplateRenderer)
export class VCardRenderer extends TemplateRenderer {
  public get Type() {
    return 'vcard';
  }

  public get Extension() {
    return '.vcf';
  }

  public async render(_template: string, model: IContactCard): Promise<string> {
    if (!model?.fullName || !model.email) {
      throw new InvalidArgument('vcard model requires fullName and email');
    }

    const lines = ['BEGIN:VCARD', 'VERSION:4.0', `FN:${vcardText(model.fullName)}`, `EMAIL:${vcardText(model.email)}`];
    if (model.phone) {
      lines.push(`TEL:${vcardText(model.phone)}`);
    }
    if (model.company) {
      lines.push(`ORG:${vcardText(model.company)}`);
    }
    lines.push('END:VCARD', '');

    return lines.join('\r\n');
  }

  public async renderToFile(template: string, model: IContactCard, filePath: string): Promise<void> {
    const content = await this.render(template, model);
    ensureParentDir(filePath);
    await writeFile(filePath, content, 'utf-8');
  }
}

async function main() {
  const templates = await DI.resolve(Templates);
  const card = { fullName: 'Alice Smith', email: 'alice@example.com', company: 'Acme' };

  console.log(await templates.compile('contact', 'vcard', card));
  await templates.compileToFile('contact', 'vcard', card, './out/contacts/alice.vcf');
}

void main();
```

## How it works

- `@Injectable(TemplateRenderer)` adds the class to the renderer list. The first `DI.resolve(Templates)` builds every element, runs its async `resolve()` and keeps the list for the life of the `Templates` instance.
- `CompiledTemplateRenderer.render()` checks the template name, gets the delegate from the [compiled-template cache](../03-compiled-template-cache.md) (calling your `compile()` only on a miss), resolves the language (argument, else the current request's language, else `intl.defaultLocale`), and calls the delegate with your `buildContext()`. Its `renderToFile()` writes that string and creates the folder.
- `Templates` wraps your renderer the same way as a shipped one: the `template.render` / `template.compile` perf span with `engine` = your `Type`, and the `redact` option.

Details: [Custom renderers](../06-custom-renderers.md) and [Compiled template renderer](../07-compiled-template-renderer.md).

## Variations

- **Wrap a real library.** In `compile()`, pass the source from `resolveContent()` to the library's compile function and return its delegate. For a library that resolves includes from disk, call `resolveLocalPath()` instead; it downloads a remote `fs://` file first.
- **Templates from your own store.** Override `resolveContent()` and fall back to `super.resolveContent()`. See [Source loading](../02-template-sources.md#source-loading-read-templates-from-your-own-store).
- **Report progress.** A long file render can call `options.onProgress` with `RenderPhase` snapshots. See [Progress reporting in a renderer](../04-render-progress.md#progress-reporting-in-a-renderer-report-phases-from-your-own-engine).
- **A browser-based output.** For PDF or screenshots of your own HTML, extend `PuppeteerRenderer` from [`@spinajs/templates-puppeteer`](../../templates-puppeteer/03-custom-renderers.md) instead of starting from scratch.
- **Ship the engine as a package.** Put the class in its own package; importing the package is then all an app does to install the engine, like `@spinajs/templates-pug`.

## Pitfalls

- **`Type` and `Extension` are global.** A second engine with the same value is never selected while the first is registered. Use specific names.
- **Do not decorate a renderer with `@NewInstance()`, and do not register it with a factory.** Both are left out of the renderer list, so `Templates` never sees the engine.
- **Nobody else escapes your output.** Escape model values for the format in the engine, as `vcardText()` does; for HTML and XML use `escapeHtml()` from `@spinajs/util`.
- **Do not mutate the model in `buildContext()`.** Callers reuse models, eg. for the next mail recipient. Return a new object.
- **`CompiledTemplateRenderer` ignores `options`.** Its `render()` takes no `onProgress`; override `renderToFile()` if you need to report progress.
- **A compile error is not cached,** so a broken template is compiled again on every render until it is fixed.

## See also

- [Custom renderers](../06-custom-renderers.md)
- [Compiled template renderer](../07-compiled-template-renderer.md)
- [Change or replace a shipped engine](04-change-a-shipped-engine.md)
- [Multiple implementations](../../di/06-multiple-implementations.md)
