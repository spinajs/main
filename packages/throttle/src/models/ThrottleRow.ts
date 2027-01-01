import { Connection, DateTime as DT, Model, ModelBase, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';

/** One key: a growing wait, or a window (`attempts` its count, `next_allowed_at` its end). */
@Connection('default')
@Model('throttle')
export class ThrottleRow extends ModelBase<ThrottleRow> {
  /** Keyed hash of the id. */
  @Primary({ generated: 'assigned' })
  public k: string;

  public attempts: number;

  @DT()
  public last_attempt_at: DateTime;

  @DT()
  public next_allowed_at: DateTime;

  @DT()
  public updated_at: DateTime;
}
