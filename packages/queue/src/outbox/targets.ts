import { InvalidConfiguration } from '@spinajs/configuration';
import type { Orm, OrmDriver } from '@spinajs/orm';

export interface OutboxTarget {
  connection: string;
  driver: OrmDriver;
}

/**
 * Two names of one driver (an alias and its connection) are one target, named by the first. `lookup` answers the
 * driver of a name; the default is the connection the Orm created for it.
 */
export function outboxTargets(orm: Orm, names: readonly string[], lookup: (connection: string) => OrmDriver | null | undefined = (connection) => orm.Connections.get(connection)): OutboxTarget[] {
  const targets: OutboxTarget[] = [];
  for (const connection of names) {
    const driver = lookup(connection);
    if (!driver) throw new InvalidConfiguration(`queue.outbox.connections: ORM connection "${connection}" does not exist`);
    if (!targets.some((t) => t.driver === driver)) targets.push({ connection, driver });
  }
  return targets;
}
