import { AuthzConfigError, changeLog } from '@spinajs/authz';
import type { AuthzTx } from '@spinajs/authz';
import { storedTexts } from '@spinajs/authz-orm/records';
import { Autoinject, Container, Inject, Injectable, PerChildInstance } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { IContainer } from '@spinajs/di';
import { sortedUnique } from '@spinajs/util';

import { AdminMembershipStore } from '../admin/ports.js';
import { latestPerSet } from '../membership/closure.js';
import type { MembershipRow } from '../membership/closure.js';
import { requireTransaction } from './context.js';
import { withDbRbacStore } from './db-store.js';
import { whereLive } from './queries.js';
import { MembershipRecord, fromDateTime, recordValues, toDateTime, withExpirySet } from './records.js';
import type { MembershipFields } from './records.js';
import { AUTHZ_SUBJECT_MEMBERSHIP_TABLE } from './tables.js';

const toRow = (r: MembershipFields): MembershipRow => {
  // latestPerSet skips an invalid Date, which drops the membership; for a set that holds a deny role that opens access.
  if (r.expires_at_set === true && r.expires_at == null) {
    throw new AuthzConfigError(`${AUTHZ_SUBJECT_MEMBERSHIP_TABLE}: the expires_at of the membership of ${JSON.stringify(r.member_key)} in ${JSON.stringify(r.set_key)} is not a datetime the store can read`);
  }
  return { memberKey: r.member_key, setKey: r.set_key, depth: r.depth, expiresAt: fromDateTime(r.expires_at) };
};

/**
 * `MembershipStore` over `authz_subject_membership`, on the `authz` connection.
 * The RBAC write handlers keep it right inside each AuthzAdmin batch; `authz:membership-rebuild` rewrites it.
 * Registered by class name; `authz.rbac.stores.membership` selects it.
 */
@PerChildInstance()
@Injectable()
@Inject(Container)
export class DbMembershipStore extends withDbRbacStore(AdminMembershipStore) {
  /** Never read: injecting it resolves the Orm, which binds the models, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  readonly name: string = 'DbMembershipStore';

  protected readonly records = [MembershipRecord];

  constructor(protected readonly container: IContainer) {
    super();
    changeLog().track('membership');
  }

  async setsOf(memberKeys: readonly string[], at: Date): Promise<readonly { setKey: string; expiresAt?: Date }[]> {
    return latestPerSet((await this.select('member_key', memberKeys, at)).map(toRow));
  }

  async membersOf(setKey: string, at: Date): Promise<readonly string[]> {
    return sortedUnique((await this.select('set_key', [setKey], at)).map((r) => r.member_key));
  }

  async rowsOf(memberKeys: readonly string[]): Promise<readonly MembershipRow[]> {
    return (await this.select('member_key', memberKeys)).map(toRow);
  }

  async allMembersOf(setKeys: readonly string[]): Promise<readonly string[]> {
    return sortedUnique((await this.select('set_key', setKeys)).map((r) => r.member_key));
  }

  async memberKeys(): Promise<readonly string[]> {
    return sortedUnique((await MembershipRecord.query().columns(['member_key'])).map((r) => r.member_key));
  }

  async replace(memberKey: string, rows: readonly MembershipRow[], tx: AuthzTx): Promise<void> {
    requireTransaction(MembershipRecord, tx, `${this.name}.replace`);
    await MembershipRecord.destroy().where('member_key', memberKey);
    await MembershipRecord.insert(rows.map((r) => recordValues<MembershipRecord>({ member_key: memberKey, set_key: r.setKey, depth: r.depth, expires_at: toDateTime(r.expiresAt) })));
    await this.logChanges([{ kind: 'membership', op: rows.length === 0 ? 'remove' : 'put', key: memberKey, payload: rows }]);
  }

  /** Rows whose `column` is one of `keys`; `at` undefined keeps expired rows. */
  private async select(column: 'member_key' | 'set_key', keys: readonly string[], at?: Date): Promise<MembershipRecord[]> {
    const unique = storedTexts(MembershipRecord, [...new Set(keys)]);
    if (unique.length === 0) return [];
    const query = withExpirySet(MembershipRecord.query().whereIn(column, unique));
    if (at) whereLive(query, at);
    return query;
  }
}
