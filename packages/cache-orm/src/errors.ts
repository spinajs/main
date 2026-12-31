import { Exception } from '@spinajs/exceptions';

/** `.cache()` on a statement whose reads cannot be described or that is scoped to the principal: a programming error, never a miss. */
export class CacheOpaqueStatement extends Exception {}

/** `.cache()` on a statement that reads the table of a model not declared cacheable. */
export class CacheUntrackedTable extends Exception {}

/** An append to the tag log that failed inside the writer's transaction; the transaction fails with it. */
export class CacheTagLogWriteFailed extends Exception {}

/** A class declared cacheable that maps a table but is not a model of the Orm: its statements run as the model it extends. */
export class CacheUnlistedModel extends Exception {}
