import { Autoinject } from '@spinajs/di';
import { Argument, CliCommand, Command } from '@spinajs/cli';
import { KeyRegistry } from '@spinajs/authn/contracts';
import type { KeyRecord } from '@spinajs/authn/contracts';
import { KEY_OWNER_TYPES } from '../registry/owner-types.js';

const iso = (d?: Date): string => (d === undefined ? '-' : Number.isNaN(d.getTime()) ? 'unreadable' : d.toISOString());

export function keyLine(k: KeyRecord): string {
  return [k.kid, k.alg, k.name ?? '-', `created ${iso(k.createdAt)}`, `expires ${iso(k.expiresAt)}`, `revoked ${iso(k.revokedAt)}`, `last used ${iso(k.lastUsedAt)}`].join('  ');
}

@Command('authn:key-list', 'Lists the public keys of a user, a service or an agent, revoked and expired ones included')
@Argument({ name: 'ownerType', required: true, description: KEY_OWNER_TYPES.join(', '), choices: [...KEY_OWNER_TYPES] })
@Argument('ownerId', true, 'id of the owner (users.Uuid for users)')
export class ListKeys extends CliCommand {
  @Autoinject(KeyRegistry)
  protected Registry: KeyRegistry;

  public async execute(ownerType: string, ownerId: string): Promise<void> {
    const keys = await this.Registry.list({ type: ownerType, id: ownerId });
    if (keys.length === 0) {
      console.log('No keys');
    }
    for (const k of keys) {
      console.log(keyLine(k));
    }
  }
}
