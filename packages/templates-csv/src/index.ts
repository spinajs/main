import { finished, Readable } from 'stream';
import { AsyncParser } from '@json2csv/node';
import { TemplateRenderer } from '@spinajs/templates';
import { InvalidArgument } from '@spinajs/exceptions';
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { parserOptions } from './parser-options.js';

export * from './schemas/csv.configuration.js';
export * from './tabular.js';

export interface ICsvField {
  label?: string;
  value: string | ((row: any) => unknown);
  default?: string;
}

export interface IJsonToCsvOptions {
  fields: Array<string | ICsvField>;
  data: unknown;
}

@Injectable(TemplateRenderer)
export class Csv extends TemplateRenderer {
  @Config('templates.csv')
  protected Options: Record<string, unknown>;

  public get Type() {
    return 'csv';
  }

  public get Extension() {
    return '.csv';
  }

  public async render(_templateName: string, model: IJsonToCsvOptions, _language?: string): Promise<string> {
    // fail fast with a clear message rather than an opaque TypeError from the parser
    if (!model || !Array.isArray(model.fields) || model.data == null) {
      throw new InvalidArgument('csv render model requires { fields: Array<string | ICsvField>, data }');
    }

    const parser = new AsyncParser({
      ...parserOptions(this.Options),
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
