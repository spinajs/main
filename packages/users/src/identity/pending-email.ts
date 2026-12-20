import { userModel } from '../model-token.js';
import { USER_COMMON_METADATA } from '../models/User.js';
import type { User } from '../models/User.js';
import { runAsSystem } from '../system.js';
import { exactlyEquals, raw, usersDriver } from './sql.js';

const KEY = USER_COMMON_METADATA.USER_EMAIL_PENDING;

/** @internal Stored in place of an address another account holds: nothing is pending, but the row tells whether the change was ended meanwhile. */
export const NOTHING_PENDING = '';

/** @internal As SYSTEM: the link of an email change is redeemed anonymously, and a scoped user model must not hide the row. */
export function userWithMetadata(uuid: string): Promise<User | undefined> {
  return runAsSystem('email-change', async () => (await userModel().query().where('Uuid', uuid).populate('Metadata').first()) ?? undefined);
}

/** @internal */
export function pendingEmailOf(u: User | undefined): string | null {
  const value: unknown = u?.Metadata[KEY];
  return typeof value === 'string' && value !== NOTHING_PENDING ? value : null;
}

/** @internal Null ends the change. No `UserMetadataChange` is emitted: the event would carry the address. */
export async function storePendingEmail(u: User, email: string | null): Promise<void> {
  await runAsSystem('email-change', async () => {
    if (email === null) {
      await u.Metadata.delete(KEY);
      return;
    }
    u.Metadata[KEY] = email;
    await u.Metadata.update();
  });
}

/** @internal Puts `previous` back in one statement, only while the row still holds what this request stored: a ban or a reset in between deleted it. */
export async function restorePendingEmail(u: User, stored: string, previous: string | null): Promise<void> {
  await runAsSystem('email-change', async () => {
    const driver = usersDriver();
    await driver
      .update()
      .in('users_metadata')
      .update({ Value: previous ?? NOTHING_PENDING })
      .where('user_id', u.Id)
      .where('Key', KEY)
      .where(raw(exactlyEquals(driver, 'Value', stored)));
  });
}
