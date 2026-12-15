import { DI } from '@spinajs/di';
import { baselineValue, Ignore, InsertBehaviour, ModelBase, snapshotValue } from '@spinajs/orm';
import type { IFillOptions } from '@spinajs/orm';
import _ from 'lodash';
import { IntlResource } from './models/IntlResource.js';
import { Configuration } from '@spinajs/configuration-common';
import { guessLanguage } from '@spinajs/intl';
import { DateTime } from 'luxon';
export class Translatable extends ModelBase {
  // The language the entity holds and saves into, not a column: a table may have a Language column of its own.
  @Ignore()
  protected Language: string;

  /** Set while update() writes the row in a non-default language: the row keeps its default-language text. */
  protected WritingTranslation?: boolean;

  public hydrate(data: Partial<this>) {
    this.keepingLanguage(data, () => super.hydrate(data));
  }

  public fill(data: Partial<this>, options?: IFillOptions) {
    this.keepingLanguage(data, () => super.fill(data, options));
  }

  // Only translate() and setLanguage() set it: @Ignore() still takes a key of that name from a row or from input,
  // and a table's Language column or a request body must not choose the language a write lands in.
  private keepingLanguage(data: Partial<this>, apply: () => void) {
    const language = this.Language;
    apply();
    if ('Language' in data) {
      this.Language = language;
    }
  }

  /**
   * Reloads entity with proper translation
   *
   * @param lang - language to load
   */
  public async translate(lang?: string) {
    const selectedLang = guessLanguage(lang);

    const translations = await IntlResource.where({
      ResourceId: this.PrimaryKeyValue,
      Resource: this.constructor.name,
      Lang: selectedLang,
    });

    translations.forEach((rd) => {
      (this as any)[(rd as any).Column] = (rd as any).Value;
    });

    this.Language = selectedLang;
  }

  public setLanguage(lang: string) {
    this.Language = lang;
  }

  protected pendingColumns(): string[] {
    const columns = super.pendingColumns();
    if (!this.WritingTranslation) {
      return columns;
    }

    const translated = (this.ModelDescriptor?.Columns ?? []).filter((c) => c.Translate).map((c) => c.Name);
    return columns.filter((c) => !translated.includes(c));
  }

  public async update(data?: Partial<this>) {
    const selectedLang = guessLanguage(this.Language);
    const defaultLanguage = DI.get(Configuration)!.get<string>('intl.defaultLocale');

    if (!selectedLang || defaultLanguage === selectedLang) {
      return await super.update(data);
    }

    if (data) {
      this.fill(data);
    }

    this.Language = selectedLang;

    const descriptor = this.ModelDescriptor!;
    const changed = this.changeSet().map((c) => c.Column);
    const translated = _.uniqBy(
      descriptor.Columns.filter((c) => c.Translate && changed.includes(c.Name)),
      'Name',
    );
    const snapshotBefore = this.Snapshot;
    // A model never loaded reports every column as changed: a translated column the caller never set ( undefined, or
    // still the constructor's default ) has no translation to save, and writing it would put NULL over the stored one.
    const unset = snapshotBefore ? [] : this.defaultedColumns();
    const given = snapshotBefore ? translated : translated.filter((c) => Reflect.get(this, c.Name) !== undefined && !unset.includes(c.Name));
    const translations = new Map(given.map((c): [string, unknown] => [c.Name, Reflect.get(this, c.Name)]));

    this.WritingTranslation = true;
    let result;
    try {
      // Hooks see the translated columns as the snapshot holds them. A model never loaded has no snapshot: the row
      // write leaves those columns out through pendingColumns() alone.
      const baseline = snapshotBefore?.Columns;
      if (baseline) {
        for (const c of translated) {
          Reflect.set(this, c.Name, snapshotValue(baselineValue(baseline.get(c.Name)), c.Converter));
        }
      }

      const updatedAt = descriptor.Timestamps.UpdatedAt;
      if (updatedAt && translated.length !== 0) {
        // A translation edit still moves UpdatedAt: an ETag or cache that reads it has to see the change.
        Reflect.set(this, updatedAt, DateTime.utc());
      }

      result = await super.update();
    } finally {
      this.WritingTranslation = false;
      for (const [name, value] of translations) {
        Reflect.set(this, name, value);
      }
    }

    for (const [name, value] of translations) {
      await new IntlResource({
        ResourceId: this.PrimaryKeyValue,
        Resource: this.constructor.name,
        Column: name,
        Lang: selectedLang,
        Value: value,
      }).insert(InsertBehaviour.InsertOrUpdate);
    }

    if (translations.size === 0) {
      return result;
    }

    // updateRow() replaces the snapshot only after its statement ran: an unchanged one means no row was written.
    const rowWritten = this.Snapshot !== snapshotBefore;
    this.takeSnapshot();

    return rowWritten ? result : { RowsAffected: 1, LastInsertId: 0 };
  }
}
