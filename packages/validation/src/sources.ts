import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { Logger, Log } from '@spinajs/log-common';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { ISchema, ISchemaObject, SchemaSource } from './types.js';

@Injectable(SchemaSource)
export class FileSystemSource extends SchemaSource {
  @Config('system.dirs.schemas')
  public SchemaDirs: string[];

  @Logger('validation')
  protected Log: Log;

  public async LoadJSSchema(): Promise<ISchema[]> {
    if (!this.SchemaDirs) return [];

    const promises = this.schemaFiles(['.js', '.cjs', '.mjs']).map((f) => {
      return import(pathToFileURL(f).href)
        .then((result) => {
          return {
            result: result as { default: unknown },
            file: path.basename(f),
          };
        })
        .catch((err: Error) => {
          this.Log.error({ error: err, file: f }, 'Cannot load schema file ${file}');
          return null;
        });
    });

    const result = await Promise.all(promises);
    return result
      .filter((x): x is { result: { default: unknown }; file: string } => x !== null)
      .filter((x) => {
        if (x.result.default === undefined || x.result.default === null) {
          this.Log.warn({ file: x.file }, 'Schema file ${file} has no default export, skipped');
          return false;
        }
        return true;
      })
      .map((x) => {
        return {
          schema: x.result.default as ISchemaObject,
          file: x.file,
        };
      });
  }

  public LoadJSONSchema(): ISchema[] {
    if (!this.SchemaDirs) return [];

    return this.schemaFiles(['.json'])
      .map((f): ISchema | null => {
        try {
          return {
            schema: JSON.parse(fs.readFileSync(f, 'utf-8')) as ISchemaObject,
            file: path.basename(f),
          };
        } catch (err) {
          this.Log.error({ error: err, file: f }, 'Cannot parse schema file ${file}');
          return null;
        }
      })
      .filter((s): s is ISchema => s !== null);
  }

  public async Load(): Promise<ISchema[]> {
    const sJS = await this.LoadJSSchema();
    const sJSON = this.LoadJSONSchema();

    return sJS.concat(sJSON);
  }

  private schemaFiles(extensions: string[]): string[] {
    const hidden = (file: string) => file.split(path.sep).some((name) => name.startsWith('.'));

    return this.SchemaDirs.filter((dir) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()).flatMap((dir) =>
      fs
        .readdirSync(dir, { recursive: true, encoding: 'utf-8' })
        .filter((file) => extensions.includes(path.extname(file)) && !hidden(file))
        .sort((a, b) => a.localeCompare(b, 'en'))
        .map((file) => path.join(dir, file)),
    );
  }
}
