import { isAbsolute, resolve } from 'path';
import { TemplateRenderer, IRenderOptions } from '@spinajs/templates';
import '@spinajs/templates-handlebars';
import { Config } from '@spinajs/configuration';
import { Injectable, LazyInject } from '@spinajs/di';
import { Templates } from '@spinajs/templates';
import mjml2html from 'mjml';
import { MJMLParsingOptions } from 'mjml-core';

export * from './schemas/mjml.configuration.js';

@Injectable(TemplateRenderer)
export class MjmlRenderer extends TemplateRenderer {
  @LazyInject(Templates)
  protected Templates: Templates;

  @Config('templates.mjml')
  protected Options: MJMLParsingOptions;

  public get Type() {
    return 'mjml';
  }

  public get Extension() {
    return '.mjml';
  }

  public async render(templateName: string, model: unknown, language?: string, options?: IRenderOptions): Promise<string> {
    this.Log.trace({ templateName }, 'Rendering mjml template ${templateName}');

    // an async service reads as a promise until it is resolved
    const templates = await this.Templates;
    const mjmTemplate = await templates.compile(templateName, 'handlebars', model, language, options);
    const html = await mjml2html(mjmTemplate, this.mjmlOptions(templateName));

    html.errors.forEach((error) => {
      this.Log.warn({ mjmlError: error.formattedMessage }, 'MJML error: ${mjmlError}');
    });

    return html.html;
  }

  /** Relative mj-include paths resolve against the template's folder unless `filePath` is configured. Only local templates have a folder. */
  private mjmlOptions(templateName: string): MJMLParsingOptions {
    if (this.Options?.filePath || templateName.includes('://')) {
      return this.Options;
    }

    const path = isAbsolute(templateName) ? templateName : resolve(process.cwd(), templateName);
    return { ...this.Options, filePath: path };
  }
}
