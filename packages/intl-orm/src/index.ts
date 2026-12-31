import { Container, DI, Inject, Injectable, NewInstance } from '@spinajs/di';
import { SelectQueryBuilder as SQB, extractModelDescriptor, forQueries, IModelDescriptor, ModelBase, QueryMethod, RelationType, SelectQueryBuilder, QueryBuilder, QueryMiddleware, IOrmRelation, ISelectQueryBuilder, NativeOrmRelation, SelectQueryExtension } from '@spinajs/orm';
import type { IModelStatic, IQueryMiddleware } from '@spinajs/orm';
import type { Constructor } from '@spinajs/di';
import { TranslationSource, guessLanguage, defaultLanguage, IIntlAsyncStorage } from '@spinajs/intl';
import _ from 'lodash';
import { IntlTranslation } from './models/IntlTranslation.js';
import { IntlResource } from './models/IntlResource.js';
import { applyTranslations } from './row.js';
import { Configuration } from '@spinajs/configuration-common';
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
    translated: boolean;
    AllowTranslate: boolean;
  }
  interface SelectQueryBuilder<T> {
    /** Set by translate(): the translations are already part of the query. */
    translated?: ISelectQueryBuilder<T>['translated'];
    /** false: IntlQueryMiddleware leaves the query untranslated. */
    AllowTranslate?: ISelectQueryBuilder<T>['AllowTranslate'];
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
    applyTranslations(model, this._lang, translations);
  }
}

/** `translate(lang)` of select builders, installed by {@link IntlQueryExtension}; exported so a replacing extension can delegate to it. */
export function translateQuery(this: QueryBuilder, lang: string): QueryBuilder {
  const query = this as SelectQueryBuilder & { translated?: boolean };
  const { model, relations, container, owner } = query.state();

  // Cannot translate a query that came from the translation middleware.
  if (owner instanceof IntlModelRelation) {
    return query;
  }

  if (!model || query.translated) {
    return query;
  }

  query.translated = true;
  const descriptor = extractModelDescriptor(model);

  // execute(), not executeOnQuery(): the latter runs the callback on this builder, not on the relation query
  relations.forEach((r) => {
    r.execute(function () {
      this.translate(lang);
    });
  });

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

  public onClone(source: QueryBuilder, clone: QueryBuilder): void {
    if (source instanceof SQB && clone instanceof SQB) {
      clone.translated = source.translated;
      clone.AllowTranslate = source.AllowTranslate;
    }
  }
}

function noTranslateInAsyncStore(): boolean {
  // if async storage is avaible ( node env)
  // on browser and electron skip this, as we dont have async storage
  if (typeof AsyncLocalStorage !== 'function') {
    return false;
  }

  // if something has set to no translate
  // eg route decorator
  const store = DI.get<AsyncLocalStorage<IIntlAsyncStorage>>(AsyncLocalStorage)?.getStore();
  return store?.noTranslate === true;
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

  beforeQueryExecution(builder: QueryBuilder<any>): void {
    // if we dont have configuration module
    // we cannot guess default language
    // so skip trying to translate
    if (!DI.has(Configuration)) {
      return;
    }

    if (noTranslateInAsyncStore()) {
      return;
    }

    // something has set to not translate manually for query
    if ((builder as any).AllowTranslate === false) {
      return;
    }

    // the registration condition again, for a subclass registered without it
    if (!builder.Model || !translatesFor(builder.Model)) {
      return;
    }

    // and translate only selects
    if (builder instanceof SQB && !(builder as any).translated) {
      const lang = guessLanguage();
      const dLang = defaultLanguage();

      // if we requested non-default language ?
      // if not we should translate
      if (lang && dLang !== lang) {
        (builder as any).translate(lang);
      }
    }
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
