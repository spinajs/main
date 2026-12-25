import * as fs from 'fs';
import { finished, Readable } from 'stream';
import { AsyncParser } from '@json2csv/node';
import { TemplateRenderer, ensureParentDir } from '@spinajs/templates';
import { InvalidArgument } from '@spinajs/exceptions';
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';

export * from './schemas/csv.configuration.js';

export interface ICsvField {
  label?: string;
  value: string | ((row: any) => unknown);
  default?: string;
}

export interface IJsonToCsvOptions {
  fields: Array<string | ICsvField>;
  data: unknown;
}

// the last four are the full-width forms of = + - @, which Excel can read the same way
const FORMULA_START = /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/;

@Injectable(TemplateRenderer)
export class Csv extends TemplateRenderer {
  @Config('templates.csv')
  protected Options: Record<string, unknown>;

  @Logger('csv-templates')
  protected Log: Log;


  public get Type() {
    return 'csv';
  }

  public get Extension() {
    return '.csv';
  }

  public async renderToFile(_template: string, model: IJsonToCsvOptions, filePath: string, language?: string): Promise<void> {

    this.Log.trace({ template: _template, filePath }, 'Rendering template ${template} to file ${filePath}');

    try {
      const csv = await this.render(_template, model, language);
      ensureParentDir(filePath);
      await fs.promises.writeFile(filePath, csv, 'utf8');
    } catch (err) {
      this.Log.error({ error: err, template: _template, filePath }, 'Error rendering template ${template} to file ${filePath}');
      throw err;
    } finally {
      this.Log.trace({ template: _template, filePath }, 'Ended rendering template ${template} to file ${filePath}');

    }
  }

  public async render(_templateName: string, model: IJsonToCsvOptions, _language?: string): Promise<string> {
    // fail fast with a clear message rather than an opaque TypeError from the parser
    if (!model || !Array.isArray(model.fields) || model.data == null) {
      throw new InvalidArgument('csv render model requires { fields: Array<string | ICsvField>, data }');
    }

    const { escapeFormulas, ...options } = this.Options ?? {};

    if (escapeFormulas === true) {
      const formatters = options.formatters as Record<string, (value: string) => string> | undefined;
      const format = formatters?.string ?? ((value: string) => `"${value.replace(/"/g, '""')}"`);

      // json2csv builds its header, object and symbol formatters from the string one
      options.formatters = { ...formatters, string: (value: string) => format(FORMULA_START.test(value) ? `'${value}` : value) };
    }

    const parser = new AsyncParser({
      ...options,
      fields: model.fields,
    });

    // todo: maybe use writable stream in future for large data sets
    const output = parser.parse(model.data);

    // the parser reads a stream with `pipe`, which does not pass on an error or an early close of the source
    if (model.data instanceof Readable) {
      finished(model.data, { writable: false }, (err) => {
        if (err) output.destroy(err);
      });
    }

    return await output.promise();
  }
}
