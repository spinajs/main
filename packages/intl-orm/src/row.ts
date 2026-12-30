import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { defaultLanguage, guessLanguage } from '@spinajs/intl';
import { columnKind, extendModel, extractModelDescriptor, InsertBehaviour, ModelHook, pkColumns, updateModelDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, ModelBase, ModelBaseClass, ModelHookTarget, ModelMembers, ModelRowContext } from '@spinajs/orm';
import { IntlResource } from './models/IntlResource.js';

/** The interface a translatable model's rows take: `export interface Product extends TranslatableRow {}` above the class. */
export interface TranslatableRow {
  /** Loads this row's translations in `lang` (else the request's language) into its translated columns, and holds that language. */
  translate(lang?: string): Promise<void>;
  /** Holds `lang` without loading anything: a column without an edit shows its default-language text again, and the next `update()`, `archive()` or `save()` saves the translated columns in it. */
  setLanguage(lang: string): void;
  /** The language the row holds and saves into, set by `translate()` and `setLanguage()`. Not a column. */
  TranslationLanguage?: string;
}

interface TranslationState extends TranslatableRow {
  /** The default-language text of each translated column, while the row holds another language. */
  BaseTexts?: ReadonlyMap<string, unknown>;
  /** Set by the before-update hook, written and cleared by the after-update hook. */
  PendingTranslations?: ReadonlyMap<string, unknown>;
}

const marked = (model: unknown): boolean => extractModelDescriptor(model)?.RowTranslation === true;

export function isTranslatableRow(row: ModelBase): row is ModelBase & TranslationState {
  return marked(row.constructor);
}

function stateOf(row: ModelBase): ModelBase & TranslationState {
  if (!isTranslatableRow(row)) throw new InvalidOperation(`${row.constructor.name} is not marked @Translatable()`);
  return row;
}

/** Every change of a row's language goes through here: a text loaded for one language must not be saved in another. */
function holdLanguage(row: ModelBase & TranslationState, lang: string): void {
  if (row.Snapshot !== null && (lang !== row.TranslationLanguage || row.BaseTexts === undefined)) {
    if (row.BaseTexts !== undefined) restoreBaseTexts(row, row.BaseTexts);
    // the baseline is the base text now
    const baseline = row.Snapshot.Columns;
    // '' holds no language: the row is saved in the request's language, else in the default one
    row.BaseTexts = !lang || lang === defaultLanguage() ? undefined : new Map(translatedColumns(row).map((c): [string, unknown] => [c, baseline.get(c)]));
  }
  row.TranslationLanguage = lang;
}

function restoreBaseTexts(row: ModelBase, texts: ReadonlyMap<string, unknown>): void {
  const edited = new Set(row.changeSet().map((c) => c.Column));
  for (const [column, text] of texts) {
    if (!edited.has(column)) Reflect.set(row, column, text);
    row.snapshotColumn(column, text);
  }
}

/** Makes a row hold `lang` and show `translations`, which are stored texts and no edits. */
export function applyTranslations(row: ModelBase, lang: string, translations: readonly IntlResource[]): void {
  if (isTranslatableRow(row)) row.setLanguage(lang);
  for (const t of translations) {
    Reflect.set(row, t.Column, t.Value);
    row.snapshotColumn(t.Column, t.Value);
  }
}

/** False for a model with translated columns whose key does not fit `intl_resources.ResourceId`, one int. */
export function hasTranslationKey(descriptor: IModelDescriptor): boolean {
  if (!descriptor.Columns.some((c) => c.Translate)) return true;
  const keys = pkColumns(descriptor);
  const column = descriptor.Columns.find((c) => c.Name === keys[0]);
  // no type: the table was not read yet, or the database states none
  const typed = column !== undefined && !!(column.Type || column.NativeType);
  return keys.length === 1 && (!typed || ['integer', 'decimal'].includes(columnKind(column)));
}

export function requireTranslationKey(descriptor: IModelDescriptor): void {
  if (hasTranslationKey(descriptor)) return;
  const keys = pkColumns(descriptor).join(', ') || 'none';
  throw new InvalidOperation(`${descriptor.Name} cannot be translated: its primary key (${keys}) is not one integer column. Give it one integer key, or remove @Translate() from its columns`);
}

const TRANSLATE: ModelMembers = {
  async onRow(this: ModelBase, lang?: string): Promise<void> {
    const row = stateOf(this);
    requireTranslationKey(row.ModelDescriptor!);
    const selected = guessLanguage(lang);
    const translations = await IntlResource.where({ ResourceId: row.PrimaryKeyValue, Resource: row.constructor.name, Lang: selected });
    applyTranslations(row, selected, translations);
  },
};

const SET_LANGUAGE: ModelMembers = {
  onRow(this: ModelBase, lang: string): void {
    const row = stateOf(this);
    requireTranslationKey(row.ModelDescriptor!);
    holdLanguage(row, lang);
  },
};

/** `@Translatable()` for a model of another package. Its members are not typed then. */
export function registerTranslatable(model: ModelBaseClass): void {
  updateModelDescriptor(model, (descriptor) => {
    descriptor.RowTranslation = true;
  });
  extendModel(model, 'translate', TRANSLATE);
  extendModel(model, 'setLanguage', SET_LANGUAGE);
}

/**
 * Gives a model's rows `translate(lang?)` and `setLanguage(lang)`, and saves its `@Translate()` columns per language.
 * The class declares the typing; the signature refuses one that does not.
 */
export function Translatable(): <M extends ModelBaseClass<ModelBase & TranslatableRow>>(target: M) => void {
  return (target) => registerTranslatable(target);
}

const translatedColumns = (row: ModelBase): string[] => [...new Set((row.ModelDescriptor?.Columns ?? []).filter((c) => c.Translate).map((c) => c.Name))];

/** Saves the translated columns of a marked row to `intl_resources` when the row is written in a non-default language. */
@Injectable(ModelHook, { when: (model: ModelHookTarget) => marked(model) })
export class TranslationHook extends ModelHook {
  // Last on both sides of the write: a before-update hook's edit of a translated column is saved as the translation.
  public order = Number.MAX_SAFE_INTEGER;

  @Config('intl.defaultLocale')
  protected defaultLocale: string;

  public heldColumns(ctx: ModelRowContext): readonly string[] {
    const row = ctx.instance;
    return isTranslatableRow(row) && this.writeLanguage(row) !== undefined ? translatedColumns(row) : [];
  }

  /** An insert writes the texts the row shows to its table row: they are the base texts now. */
  public afterInsert(ctx: ModelRowContext): void {
    if (isTranslatableRow(ctx.instance)) ctx.instance.BaseTexts = undefined;
  }

  public beforeUpdate(ctx: ModelRowContext): void {
    const row = ctx.instance;
    if (!isTranslatableRow(row)) return;
    row.PendingTranslations = undefined;
    const lang = this.writeLanguage(row);
    if (lang === undefined) return;

    holdLanguage(row, lang);
    const columns = translatedColumns(row);
    const defaulted = row.defaultedColumns();
    // A model never loaded reports every column as changed: a translated column the caller never set (undefined, or
    // still the constructor's default) has no translation to save, and writing it would put NULL over the stored one.
    const saved =
      row.Snapshot === null
        ? columns.filter((c) => Reflect.get(row, c) !== undefined && !defaulted.includes(c))
        : row
            .changeSet()
            .map((c) => c.Column)
            .filter((c) => columns.includes(c));
    if (saved.length > 0) requireTranslationKey(row.ModelDescriptor!);
    row.PendingTranslations = new Map(saved.map((c): [string, unknown] => [c, Reflect.get(row, c)]));
  }

  public async afterUpdate(ctx: ModelRowContext): Promise<void> {
    const row = ctx.instance;
    if (!isTranslatableRow(row) || row.PendingTranslations === undefined) return;
    const pending = row.PendingTranslations;
    row.PendingTranslations = undefined;
    for (const [column, value] of pending) {
      await new IntlResource({ ResourceId: row.PrimaryKeyValue, Resource: row.constructor.name, Column: column, Lang: row.TranslationLanguage, Value: value }).insert(InsertBehaviour.InsertOrUpdate);
    }
  }

  /** The language an update of `row` saves translations in; undefined for the default language. */
  private writeLanguage(row: ModelBase & TranslationState): string | undefined {
    const lang = guessLanguage(row.TranslationLanguage);
    return lang && lang !== this.defaultLocale ? lang : undefined;
  }
}
