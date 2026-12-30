import { Autoinject, Container, Inject, Injectable, NewInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { SelectQueryBuilder as SQB, extractModelDescriptor, forQueries, IModelDescriptor, ModelBase, QueryMethod, RelationType, SelectQueryBuilder, QueryBuilder, QueryMiddleware, IOrmRelation, ISelectQueryBuilder, NativeOrmRelation, SelectQueryExtension } from '@spinajs/orm';
import type { IModelStatic, IQueryMiddleware } from '@spinajs/orm';
import type { Constructor } from '@spinajs/di';
import { TranslationSource, IIntlAsyncStorage } from '@spinajs/intl';
import _ from 'lodash';
import { IntlTranslation } from './models/IntlTranslation.js';
import { IntlResource } from './models/IntlResource.js';
import { applyTranslations, hasTranslationKey, requireTranslationKey } from './row.js';
import { AsyncLocalStorage } from 'async_hooks';

export * from './decorators.js';
export * from './migrations/index.js';
export * from './models/IntlResource.js';
export * from './models/IntlTranslation.js';
export { Translatable, registerTranslatable, TranslationHook } from './row.js';
export type { TranslatableRow } from './row.js';

declare module '@spinajs/orm' {
  interface ISelectQueryBuilder<T> {
    /**
     *
     * Translates model to given language.
     * Working only with queries thata are model related ( created by model orm functions )
     * TODO: in future it should work with raw queries, by passing relation information for translation
     * TODO: fallback for translation from normal sources ( like config files )
     *
     * @param lang translate to language
     */
    translate(lang: string): SelectQueryBuilder<T>;
  }
  interface SelectQueryBuilder<T> {
    translate(lang: string): SelectQueryBuilder<T>;
  }
  interface BuilderContext {
    /**
     * `translate: false` keeps IntlQueryMiddleware off the query; translate() sets `translated`, the translations are
     * part of the query then.
     */
    intl?: { readonly translate?: boolean; readonly translated?: true };
  }
  interface IColumnDescriptor {
    Translate: boolean;
  }
  interface IModelDescriptor {
    /** Set by `@Translate()`: the model has a translated column. */
    Translatable?: boolean;
    /** Set by `@Translatable()`: rows carry `translate()` / `setLanguage()` and `update()` saves translations. */
    RowTranslation?: boolean;
  }
}

@NewInstance()
@Inject(Container)
export class IntlModelRelation extends NativeOrmRelation {
  constructor(_container: Container, protected _lang: string, _query: ISelectQueryBuilder, protected _mDescriptor: IModelDescriptor, _parentRelation?: NativeOrmRelation) {
    super(
      _container,
      _query,
      {
        TargetModel: IntlResource as unknown as Constructor<ModelBase> & IModelStatic,
        TargetModelType: IntlResource,
        Name: 'Translations',
        Type: RelationType.Many,
        SourceModel: null,
        ForeignKey: '',
        PrimaryKey: '',
        Recursive: false,
      },
      _parentRelation,
    );

    this._relationQuery.from('intl_resources', this.Alias);
  }

  public compile(): void {
    // guarded like every other relation: `toDB()` calls compile(), so without this a query
    // compiled twice would register the translation middleware twice ( B19 )
    if (this._compiled) {
      return;
    }

    this._query.attachMiddleware(new IntlModelMiddleware(this._lang, this._relationQuery, this._mDescriptor, this.parentRelation!));

    this._compiled = true;
  }

  public translate(_lang: string) {
    // empty, cannot translate translation relation!
  }
}

export class IntlModelMiddleware implements IQueryMiddleware {
  constructor(protected _lang: string, protected _relationQuery: ISelectQueryBuilder, protected _description: IModelDescriptor, protected _owner: IOrmRelation) {}

  public async afterHydration(data: ModelBase[]): Promise<any[]> {
    // only here the type of the key is always known
    if (!hasTranslationKey(this._description)) return [];

    const self = this;
    const pks = data.map((d) => {
      // do this as one pass
      return (d as any)[this._description.PrimaryKey[0]];
    });

    const hydrateMiddleware = {
      async afterHydration(relationData: ModelBase[]) {
        data.forEach((d) => {
          const relData = relationData.filter((rd) => {
            return (rd as any)['ResourceId'] === (d as any)[self._description.PrimaryKey[0]];
          });

          self.applyTranslations(d, relData as IntlResource[]);
        });
      },
    };

    if (pks.length !== 0) {
      // a clone of an executed query shares this middleware, and a builder runs only once
      const query = this._relationQuery.clone();
      query.whereIn('ResourceId', pks);
      query.where('Resource', this._description.Name);
      query.where('Lang', this._lang);
      query.attachMiddleware(hydrateMiddleware);
      return (await query) as SelectQueryBuilder;
    }

    return [];
  }

  /** Shows `translations` on `model`, a later one over an earlier one, and makes a marked model hold the language. */
  protected applyTranslations(model: ModelBase, translations: readonly IntlResource[]): void {
    // a subclass with its own afterHydration() gets here for every model
    if (hasTranslationKey(this._description)) applyTranslations(model, this._lang, translations);
  }
}

/** Marks the query first: the callback of a query relation runs on the query itself. */
function translateRelations(query: SelectQueryBuilder, lang: string): void {
  query.Context.intl = { ...query.Context.intl, translated: true };
  // execute(), not executeOnQuery(): the latter runs the callback on the outer builder, not on the relation query
  query.Relations.forEach((r) => {
    r.execute(function () {
      this.translate(lang);
    });
  });
}

/** `translate(lang)` of select builders, installed by {@link IntlQueryExtension}; exported so a replacing extension can delegate to it. */
export function translateQuery(this: QueryBuilder, lang: string): QueryBuilder {
  const query = this as SelectQueryBuilder;
  const { model, relations, container, owner } = query.state();

  // Cannot translate a query that came from the translation middleware.
  if (owner instanceof IntlModelRelation) {
    return query;
  }

  if (!model || query.Context.intl?.translated) {
    return query;
  }

  const descriptor = extractModelDescriptor(model);
  // the query of a relation was not asked for by name: IntlModelMiddleware skips its model
  if (descriptor && !owner) requireTranslationKey(descriptor);

  translateRelations(query, lang);

  // a model without @Translate columns has no intl_resources rows and no setLanguage(),
  // but its relations may still need translating
  if (descriptor?.Columns.some((c) => c.Translate)) {
    const relInstance = container.resolve(IntlModelRelation, [lang, query, descriptor, owner]);
    relInstance.execute();
    relations.push(relInstance);
  }

  return query;
}

@Injectable(SelectQueryExtension)
export class IntlQueryExtension extends SelectQueryExtension {
  public readonly name = 'intl-orm';
  public readonly methods: SelectQueryExtension['methods'] = { translate: translateQuery };
}

// A model without @Translate() columns still translates the models its relations join in.
function translatesFor(model: Constructor<ModelBase>): boolean {
  const descriptor = extractModelDescriptor(model);
  return descriptor?.Translatable === true || (descriptor?.Relations.size ?? 0) > 0;
}

/**
 * Middleware for automatic query translations
 * for modes. If query is standalone ( not created by model related function )
 * skips translation completely.
 * When AsyncStorage is set & language property is present
 *
 */
@Injectable(QueryMiddleware, { when: forQueries({ models: translatesFor, methods: [QueryMethod.SELECT] }) })
export class IntlQueryMiddleware extends QueryMiddleware {
  public order = 1000;

  @Config('intl.defaultLocale')
  protected defaultLocale: string;

  @Autoinject(Container)
  private container: Container;

  beforeQueryExecution(builder: QueryBuilder<any>): void {
    // without a language in the store the current one is the default: nothing to translate
    const store = this.asyncStore();
    if (!store?.language || store.language === this.defaultLocale || store.noTranslate) {
      return;
    }

    // something has set to not translate manually for query
    if (builder.Context.intl?.translate === false) {
      return;
    }

    // the registration condition again, for a subclass registered without it
    if (!builder.Model || !translatesFor(builder.Model)) {
      return;
    }

    // and translate only selects
    if (builder instanceof SQB && !builder.Context.intl?.translated) {
      if (hasTranslationKey(extractModelDescriptor(builder.Model)!)) {
        builder.translate(store.language);
      } else {
        // translate() would refuse the model: it shows its base texts, and a joined model has no query of its own
        translateRelations(builder, store.language);
      }
    }
  }

  private asyncStore(): IIntlAsyncStorage | undefined {
    // not a function in the browser
    return typeof AsyncLocalStorage === 'function' ? this.container.get<AsyncLocalStorage<IIntlAsyncStorage>>(AsyncLocalStorage)?.getStore() : undefined;
  }
}

@Injectable(TranslationSource)
export class DbTranslationSource extends TranslationSource {
  public async load() {
    const translations = await IntlTranslation.all();

    return _.mapValues(_.groupBy(translations, 'Lang'), (t) => {
      const vals = t.map((tt) => {
        return { [tt.Key]: tt.Value };
      });

      return Object.assign({}, ...vals);
    });
  }
}
