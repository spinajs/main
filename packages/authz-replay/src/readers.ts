import { Injectable } from '@spinajs/di';
import type { ChangeReader } from '@spinajs/replay';
import { HistoryChangeReader } from '@spinajs/replay-orm';

/** Builds the change reader of one replay. */
export abstract class AuthzChangeReaders {
  abstract reader(): ChangeReader;
}

/** Row history in the audit trails of the models registered with `registerReplayState`, read through `@spinajs/replay-orm`. */
@Injectable(AuthzChangeReaders)
export class TrailChangeReaders extends AuthzChangeReaders {
  reader(): ChangeReader {
    return new HistoryChangeReader();
  }
}
