import { DI, Injectable } from '@spinajs/di';
import * as fs from 'fs';
import _ from 'lodash';
import { normalize, resolve, parse } from 'path';
import { TranslationSource } from "./interfaces.js";

/** One table per file of `system.dirs.locales`, the language is the file name. */
abstract class FileTranslationSource extends TranslationSource {
  protected abstract Pattern: string;

  protected abstract read(file: string): unknown;

  public async load(): Promise<{}> {
    const translations = {};
    const dirs = this.Configuration.get<string[]>('system.dirs.locales').filter((d) => fs.existsSync(d) && fs.statSync(d).isDirectory());
    if (dirs.length === 0) return translations;

    // imported here: a start without locale folders does not load glob
    const { default: glob } = await import('glob');
    const files = dirs.flatMap((d) => glob.sync(`**/${this.Pattern}`, { cwd: d, absolute: true })).map((f) => normalize(resolve(f)));

    for (const file of files) {
      const lang = parse(file).name;
      let data;

      this.Log.trace({ file }, 'Found localisation file at ${file}');

      try {
        data = await this.read(file);
      } catch (error) {
        this.Log.warn({ error, file, lang }, 'Cannot load localisation data from file ${file} for lang ${lang}');
        continue;
      }

      if (!data) {
        this.Log.warn({ file, lang }, 'No localisation data at ${file} for lang ${lang}');
        continue;
      }

      _.merge(translations, { [lang]: (data as any)[lang] ?? data });
    }

    return translations;
  }
}

@Injectable(TranslationSource)
export class JsonTranslationSource extends FileTranslationSource {
  protected Pattern = '*.json';

  protected read(file: string): unknown {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  }
}

@Injectable(TranslationSource)
export class JsTranslationSource extends FileTranslationSource {
  protected Pattern = '*.{js,cjs}';

  protected read(file: string): unknown {
    return DI.__spinajs_require__(file);
  }
}
