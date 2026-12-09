import { Exception } from '@spinajs/exceptions';

/** A replay was refused: it read inside a transaction, whose snapshot would pair this connection's history with rows read fresh elsewhere. */
export class ReplayReadInTransaction extends Exception {
  constructor(
    readonly entity: string,
    readonly connection: string,
  ) {
    super(`replay-orm: refused to read ${entity} inside a transaction open on the connection ${connection}; replay outside it`);
  }
}
