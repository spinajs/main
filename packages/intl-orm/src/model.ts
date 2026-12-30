import { InsertBehaviour, ModelBase, wherePk } from '@spinajs/orm';
import _ from 'lodash';
import { IntlResource } from './models/IntlResource.js';
import { defaultLanguage, guessLanguage } from '@spinajs/intl';
import { DateTime } from 'luxon';
export class Translatable extends ModelBase {
  protected Language: string;

  /** The default-language text of each translated column, while the entity holds another language. */
  protected BaseTexts?: Map<string, unknown>;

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

    this.setLanguage(selectedLang);
    // stored texts, not edits
    for (const t of translations) {
      Reflect.set(this, t.Column, t.Value);
      this.snapshotColumn(t.Column, t.Value);
    }
  }

  /**
   * Holds `lang` without loading anything: a translated column without an edit shows its default-language text
   * again, and the next `update()` saves the translated columns in `lang`.
   */
  public setLanguage(lang: string) {
    if (this.Snapshot !== null && (lang !== this.Language || this.BaseTexts === undefined)) {
      const edited = new Set(this.changeSet().map((c) => c.Column));
      for (const [column, text] of this.BaseTexts ?? []) {
        if (!edited.has(column)) Reflect.set(this, column, text);
        this.snapshotColumn(column, text);
      }

      // the baseline is the base text now
      const baseline = this.Snapshot.Columns;
      const columns = this.ModelDescriptor!.Columns.filter((c) => c.Translate);
      // '' holds no language: the entity is saved in the request's language, else in the default one
      this.BaseTexts = !lang || lang === defaultLanguage() ? undefined : new Map(columns.map((c): [string, unknown] => [c.Name, baseline.get(c.Name)]));
    }

    this.Language = lang;
  }

  /**
   * The table row took the changed columns as the entity shows them, in any language: those are the base texts now.
   * `insert()` and `archive()` write every column, and clear the baseline first so that every column counts as changed.
   */
  public takeSnapshot() {
    if (this.BaseTexts !== undefined) {
      for (const { Column, NewValue } of this.changeSet()) {
        if (this.BaseTexts.has(Column)) this.BaseTexts.set(Column, NewValue);
      }
    }
    super.takeSnapshot();
  }

  public async update(data?: Partial<this>) {
    const selectedLang = guessLanguage(this.Language);

    if (!selectedLang || defaultLanguage() === selectedLang) {
      return await super.update(data);
    }

    let result = {
      RowsAffected: 0,
      LastInsertId: 0,
    };

    if (data) {
      this.hydrate(data);
    }

    this.setLanguage(selectedLang);

    const keyColumns = this.ModelDescriptor!.PrimaryKey ?? [];
    const changed = this.changeSet()
      .map((c) => c.Column)
      .filter((c) => !keyColumns.includes(c));

    if (changed.length === 0) {
      return result;
    }

    // TODO: temporaty use uniqyBy, pls FIX model descriptor proper handling in ORM module
    const tColumns = _.uniqBy(
      this.ModelDescriptor!.Columns.filter((c) => c.Translate && changed.includes(c.Name)),
      'Name',
    );
    const tColumnNames = tColumns.map((c) => c.Name);
    const columnsToUpdate = changed.filter((c) => !tColumnNames.includes(c));

    const updatedAt = this.ModelDescriptor!.Timestamps.UpdatedAt;
    if (updatedAt) {
      (this as any)[updatedAt] = DateTime.now();
      if (!columnsToUpdate.includes(updatedAt)) {
        columnsToUpdate.push(updatedAt);
      }
    }

    if (columnsToUpdate.length !== 0) {
      const { query } = this.createUpdateQuery();
      const q = query.update(_.pick(this.toSql() as Record<string, unknown>, columnsToUpdate));
      wherePk(q, this.ModelDescriptor!, this.PrimaryKeyValue);
      result = await q;
    } else {
      // only translations changed: the entity is still saved, in intl_resources
      result = { RowsAffected: 1, LastInsertId: 0 };
    }

    for (const c of tColumns) {
      await new IntlResource({
        ResourceId: this.PrimaryKeyValue,
        Resource: this.constructor.name,
        Column: c.Name,
        Lang: this.Language,
        Value: (this as any)[c.Name],
      }).insert(InsertBehaviour.InsertOrUpdate);
    }

    // the edits went to intl_resources: the base texts are unchanged
    super.takeSnapshot();

    return result;
  }
}
