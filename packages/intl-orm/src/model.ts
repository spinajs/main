import { DI } from '@spinajs/di';
import { InsertBehaviour, ModelBase, snapshotValue } from '@spinajs/orm';
import _ from 'lodash';
import { IntlResource } from './models/IntlResource.js';
import { Configuration } from '@spinajs/configuration-common';
import { guessLanguage } from '@spinajs/intl';
import { DateTime } from 'luxon';
export class Translatable extends ModelBase {
  protected Language: string;

  /** Set while update() writes the row in a non-default language: the row keeps its default-language text. */
  protected WritingTranslation?: boolean;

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

  public toSql(onlyDirty?: boolean): Partial<this> {
    const values = super.toSql(onlyDirty);
    if (!this.WritingTranslation) {
      return values;
    }

    const translated = (this.ModelDescriptor?.Columns ?? []).filter((c) => c.Translate).map((c) => c.Name);
    return _.omit(values, translated);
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
    const translations = new Map(translated.map((c): [string, unknown] => [c.Name, Reflect.get(this, c.Name)]));

    // The baseline put back takes the translated columns out of the change set, so a translation-only edit runs no
    // hook and no statement. A model never loaded has no baseline: toSql() leaves those columns out instead.
    const baseline = this.Snapshot?.Columns;
    if (baseline) {
      for (const c of translated) {
        Reflect.set(this, c.Name, snapshotValue(baseline.get(c.Name), c.Converter));
      }
    }

    const updatedAt = descriptor.Timestamps.UpdatedAt;
    if (updatedAt && translated.length !== 0) {
      // A translation edit still moves UpdatedAt: an ETag or cache that reads it has to see the change.
      Reflect.set(this, updatedAt, DateTime.utc());
    }

    this.WritingTranslation = true;
    let result;
    try {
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

    this.takeSnapshot();

    // The translations were written even when the row was not.
    return result.RowsAffected === 0 ? { RowsAffected: 1, LastInsertId: 0 } : result;
  }
}
