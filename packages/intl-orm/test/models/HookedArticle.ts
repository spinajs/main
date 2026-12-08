import { AfterUpdate, BeforeUpdate, Connection, Model, Primary, UpdatedAt } from '@spinajs/orm';
import { DateTime } from 'luxon';
import { Translatable } from '../../src/model.js';
import { Translate } from '../../src/decorators.js';

export const updateHookCalls = { before: 0, after: 0 };

@Connection('default')
@Model('hooked_article')
export class HookedArticle extends Translatable {
  @Primary()
  public Id: number;

  @Translate()
  public Title: string;

  public Body: string | undefined;

  @BeforeUpdate()
  public countBefore() {
    updateHookCalls.before++;
  }

  @AfterUpdate()
  public countAfter() {
    updateHookCalls.after++;
  }
}

@Connection('default')
@Model('stamped_article')
export class StampedArticle extends Translatable {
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
