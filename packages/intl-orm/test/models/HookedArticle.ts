import { AfterUpdate, BeforeUpdate, Connection, Model, ModelBase, Primary, UpdatedAt, Version } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { Translatable } from '../../src/row.js';
import type { TranslatableRow } from '../../src/row.js';
import { Translate } from '../../src/decorators.js';

export const updateHookCalls = { before: 0, after: 0 };

/** The title `HookedArticle`'s before-update hook writes, when set. */
export const hookedTitle: { value?: string } = {};

@Translatable()
@Connection('default')
@Model('hooked_article')
export class HookedArticle extends ModelBase<HookedArticle> {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary()
  public Id: number;

  @Translate()
  public Title: string;

  @Translate()
  public Subtitle: string | null;

  public Body: string | undefined;

  @BeforeUpdate()
  public countBefore() {
    updateHookCalls.before++;
  }

  @BeforeUpdate()
  public retitle() {
    if (hookedTitle.value !== undefined) this.Title = hookedTitle.value;
  }

  @AfterUpdate()
  public countAfter() {
    updateHookCalls.after++;
  }
}

@Translatable()
@Connection('default')
@Model('stamped_article')
export class StampedArticle extends ModelBase<StampedArticle> {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary()
  public Id: number;

  @Translate()
  public Title: string;

  public Body: string | undefined;

  @UpdatedAt()
  public UpdatedAt: DateTime;

  @BeforeUpdate()
  public countBefore() {
    updateHookCalls.before++;
  }
}

@Translatable()
@Connection('default')
@Model('versioned_article')
export class VersionedArticle extends ModelBase<VersionedArticle> {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary()
  public Id: number;

  @Translate()
  public Title: string;

  public Body: string | undefined;

  @Version()
  public Version: number;
}
