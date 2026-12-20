import { DateTime } from 'luxon';
import { IdentifierQuoter, OrmDriver, RawQuery } from '@spinajs/orm';

import { NO_PASSWORD, User } from '../models/User.js';

/** @internal */
export const USERS_TABLE = 'users';

/** @internal The states of `users.Password` that hold no password. */
export function isNoPassword(value: unknown): boolean {
  return value === null || value === undefined || value === '' || value === NO_PASSWORD;
}

/** @internal The users' connection: the one the base `User` model writes to. */
export function usersDriver(): OrmDriver {
  return User.query().Driver;
}

/** @internal authn-local's `normalizeLogin`, which keys the login throttle. */
export const foldedLogin = (login: string) => login.normalize('NFKC').trim().toLowerCase();

/**
 * @internal Every user, soft-deleted ones included, whose Email or Login equals `login` as typed (trimmed) or, lower-cased
 * by the database, one of its folded forms. The typed match is what finds a non-ASCII capital on SQLite, whose `LOWER`
 * folds ASCII only. `LOWER()` keeps the unique indexes out, so this scans `users`.
 */
export async function usersMatchingLogin(login: string): Promise<User[]> {
  const typed = login.trim();
  const wanted = [...new Set([typed.toLowerCase(), foldedLogin(login)])];
  const quoter = usersDriver().Container.resolve(IdentifierQuoter);
  const marks = wanted.map(() => '?').join(', ');
  const email = quoter.quote('Email');
  const name = quoter.quote('Login');

  return User.query()
    .withDeleted()
    .where(RawQuery.create(`(${email} = ? OR ${name} = ? OR LOWER(${email}) IN (${marks}) OR LOWER(${name}) IN (${marks}))`, [typed, typed, ...wanted, ...wanted]));
}

/** @internal Sets `EmailVerifiedAt` once: a later verification keeps the first time. With `address`, only while `Email` is still that one. */
export async function recordAddressVerifiedAt(uuid: string, at: Date, address?: string): Promise<void> {
  const query = User.update({ EmailVerifiedAt: DateTime.fromJSDate(at) }).where('Uuid', uuid).whereNull('EmailVerifiedAt');
  if (address !== undefined) query.whereExactly('Email', address);
  await query;
}

/** @internal Written even when the loaded row reads null (the ORM skips a clean field): the address may have been verified since. */
export async function clearAddressVerifiedAt(uuid: string): Promise<void> {
  await User.update({ EmailVerifiedAt: null }).where('Uuid', uuid);
}

/** @internal Stamps `users.PasswordSetAt` forward only, so writes that arrive out of order never move it back. */
export async function recordPasswordSetAt(uuid: string, at: Date): Promise<void> {
  const setAt = DateTime.fromJSDate(at);
  await User.update({ PasswordSetAt: setAt })
    .where('Uuid', uuid)
    .where(function () {
      this.whereNull('PasswordSetAt').orWhere('PasswordSetAt', '<', setAt);
    });
}

/** @internal The number of rows an update or delete reports. */
export function rowsAffected(result: unknown): number {
  return Number((result as { RowsAffected?: unknown } | undefined)?.RowsAffected ?? 0);
}
