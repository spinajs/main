import { CreatedAt, Index, ModelBase, Primary } from '@spinajs/orm';
import type { ModelBaseClass } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { PersonalData } from '../../src/index.js';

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

export const REFUSED_TABLES = new Map<ModelBaseClass, string>([
  [BadNotNull, 'bad_not_null'],
  [ConstantUniqueEmail, 'constant_unique_email'],
  [IndexedNickname, 'indexed_nickname'],
  [NoTimestamps, 'no_timestamps'],
  [GhostColumn, 'ghost_column'],
  [BadDuration, 'bad_duration'],
]);
