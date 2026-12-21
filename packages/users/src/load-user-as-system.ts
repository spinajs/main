import { userModel } from './model-token.js';
import type { User } from './models/User.js';
import { runAsSystem } from './system.js';

export interface LoadUserAsSystemOptions {
  /** Find a soft-deleted user too. */
  readonly withDeleted?: boolean;
  /** Populate `Metadata`, where the ban and the invite marker live. Default true. */
  readonly metadata?: boolean;
}

/**
 * The user `uuid` through the application's user model, read as SYSTEM so a scoped model cannot hide the row; undefined
 * when there is none. It decides nothing about the caller: check their permission separately.
 */
export async function loadUserAsSystem(uuid: string, reason: string, opts: LoadUserAsSystemOptions = {}): Promise<User | undefined> {
  return runAsSystem(reason, async () => {
    const query = userModel().query().where('Uuid', uuid);
    if (opts.withDeleted === true) query.withDeleted();
    if (opts.metadata !== false) query.populate('Metadata');
    return (await query.first()) ?? undefined;
  });
}
