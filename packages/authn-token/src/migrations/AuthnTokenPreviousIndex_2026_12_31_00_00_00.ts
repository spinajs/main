import { OrmMigration, OrmDriver, Migration } from '@spinajs/orm';

const TABLE = 'rbac_access_tokens';
const INDEX = 'access_token_previous_hash_idx';

/** Replaces the unique index that AuthnTokenRotation created before 4.0; a new database gets the same plain index again. */
@Migration('default')
export class AuthnTokenPreviousIndex_2026_12_31_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.index().table(TABLE).name(INDEX).drop();
    await connection.index().table(TABLE).name(INDEX).columns(['PreviousToken']);
  }

  // The plain index is also what AuthnTokenRotation leaves, so there is nothing to undo.
  public async down(): Promise<void> {}
}
