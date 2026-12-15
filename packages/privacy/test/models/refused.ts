import { BelongsTo, CreatedAt, Index, ModelBase, Primary } from '@spinajs/orm';
import type { ModelBaseClass, SingleRelation } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { DataSubject, PersonalData } from '../../src/index.js';
import { User } from './shop.js';

// No @Model here: support/db.ts mounts one of these at a time, so the other boots never load them.

export class BadNotNull extends ModelBase<BadNotNull> {
  @Primary() public Id: number;
  @PersonalData({ category: 'identity' }) public Name: string;
}

export class ConstantUniqueEmail extends ModelBase<ConstantUniqueEmail> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', erasedValue: 'gone@example.com' }) public Email: string | null;
}

@Index(['Nickname'], { unique: true })
export class IndexedNickname extends ModelBase<IndexedNickname> {
  @Primary() public Id: number;
  @PersonalData({ category: 'identity' }) public Nickname: string | null;
}

export class NoTimestamps extends ModelBase<NoTimestamps> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', retention: '90d' }) public Phone: string | null;
}

export class GhostColumn extends ModelBase<GhostColumn> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact' }) public Ghost: string | null;
}

export class BadDuration extends ModelBase<BadDuration> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', retention: 'soon' }) public Phone: string | null;
  @CreatedAt() public CreatedAt: DateTime;
}

@PersonalData.Model({ erase: 'delete' })
export class DeletedNotNull extends ModelBase<DeletedNotNull> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact' }) public Email: string;
}

@DataSubject({ type: 'users' })
export class SecondUsers extends ModelBase<SecondUsers> {
  @Primary() public Id: number;
  public Email: string | null;
}

export class Keyless extends ModelBase<Keyless> {
  @PersonalData({ category: 'contact' }) public Email: string | null;
}

export class BadRetentionFrom extends ModelBase<BadRetentionFrom> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact', retention: '90d', retentionFrom: 'ChangedAt' }) public Phone: string | null;
}

export class TableUniqueNullable extends ModelBase<TableUniqueNullable> {
  @Primary() public Id: number;
  @PersonalData({ category: 'contact' }) public Email: string | null;
}

export class Staff extends User {}

/** No personal column, so the registry takes it; export refuses to read its rows by one part of the key. */
export class Seat extends ModelBase<Seat> {
  @Primary() public TeamId: number;
  @Primary() public UserId: number;
  @BelongsTo(User, 'UserId', 'Id') public Holder: SingleRelation<User>;
}

export const REFUSED_TABLES = new Map<ModelBaseClass, string>([
  [BadNotNull, 'bad_not_null'],
  [ConstantUniqueEmail, 'constant_unique_email'],
  [IndexedNickname, 'indexed_nickname'],
  [NoTimestamps, 'no_timestamps'],
  [GhostColumn, 'ghost_column'],
  [BadDuration, 'bad_duration'],
  [DeletedNotNull, 'deleted_not_null'],
  [SecondUsers, 'second_users'],
  [Keyless, 'keyless'],
  [BadRetentionFrom, 'bad_retention_from'],
  [TableUniqueNullable, 'table_unique_nullable'],
  [Staff, 'staff'],
  [Seat, 'seats'],
]);
