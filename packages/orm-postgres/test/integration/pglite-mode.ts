import type { Constructor } from '@spinajs/di';
import 'mocha';

import type { PostgresOrmDriver } from '../../src/index.js';

/** `ORM_TEST_POSTGRES_DRIVER=pglite` runs these suites in process on `@spinajs/orm-pglite` instead of a server. */
export const PGLITE = process.env.ORM_TEST_POSTGRES_DRIVER === 'pglite';

export const PGLITE_DRIVER = 'orm-driver-pglite';

// Loaded by name, not declared: orm-pglite depends on this package, and a dependency back would be a workspace cycle.
const PGLITE_PACKAGE = '@spinajs/orm-pglite';

export async function pgliteDriver(): Promise<Constructor<PostgresOrmDriver>> {
  const loaded = (await import(PGLITE_PACKAGE)) as { PgliteOrmDriver: Constructor<PostgresOrmDriver> };
  return loaded.PgliteOrmDriver;
}

export function secondSessionError(): Error {
  return new Error('PGlite has one session, so a second, independent session cannot be opened (ORM_TEST_POSTGRES_DRIVER=pglite)');
}

/**
 * What cannot run on PGlite, by mocha full title of a test or a suite. Each reason starts with its kind:
 * `second-session` (needs another session beside the ORM's), `server-admin` (creates databases or changes database
 * defaults), `server-restart` (restarts the server), `pglite-gap` (PostgreSQL behaviour PGlite does not have).
 */
export const PGLITE_SKIPS: Readonly<Record<string, string>> = {
  'postgres write capture beside a concurrent writer (integration)': 'second-session: commits from another session between the capture key read and the statement',
  'postgres lockTableShared (integration)':'second-session: checks the SHARE lock from another pg.Client session',
  'postgres migration lock (integration)': 'second-session: holds the advisory lock on a client of its own beside the pool, and PGlite takes the lock-table row',
  'postgres OrmMigrator table info re-read (integration)': 'server-admin: creates and drops a database per test through an admin session',
  'postgres strict table check (integration)': 'server-admin: creates and drops a database per test through an admin session',
  'postgres read replicas (integration)': 'server-admin: creates and drops a database through an admin session',
  'write capture after-read on postgres (integration)': 'server-admin: creates and drops a database through an admin session',
  'postgres integration - time (database default zone America/New_York)': 'server-admin: sets the database default time zone through an admin session',
  'postgres integration - infrastructure recovers the pool after the server restarts, without restarting the process': 'server-restart: restarts the docker container of the server',
  'postgres integration - transactions keeps a REPEATABLE READ snapshot against a concurrent commit': 'second-session: commits from another session inside the transaction',
  'postgres integration - transactions sees a concurrent commit under READ COMMITTED': 'second-session: commits from another session inside the transaction',
  'postgres integration - time (process zone Europe/Warsaw) reads an instant another client wrote in a non-UTC session, at millisecond precision': 'second-session: writes through another client session',
  'postgres stream (integration) rejects and drops the client when the backend dies mid-stream': 'server-admin: terminates the backend through an admin session',
  'postgres stream (integration) settles a loop that leaves after the backend died between batches': 'server-admin: terminates the backend through an admin session',
  'postgres explain (integration) runs on its own pool connection, not on the transaction in scope': 'second-session: plans on another pool connection while a transaction is open',
  'postgres integration - a statement abandoned by its client does not make the next statement wait for it': 'pglite-gap: no client-side query timeout and one session',
  'postgres integration - an abandoned statement is cancelled on the server': 'pglite-gap: no client-side query timeout, no cancel key and one session',
  'postgres integration - a transaction that fails to open': 'pglite-gap: the pool adapter emits no pool events, and release(true) rolls its one session back instead of replacing it, so there is no new backend to check',
  'postgres integration - a transaction whose ROLLBACK fails': 'pglite-gap: the pool adapter emits no pool events and has no client-side query timeout, and release(true) rolls its one session back instead of replacing it, so there is no new backend to check',
  'postgres integration - a nested transaction whose ROLLBACK TO SAVEPOINT never reached the server commits nothing, although the outer body caught the nested rejection and went on': 'pglite-gap: no client-side query timeout, so a ROLLBACK TO SAVEPOINT cannot be left unsent',
  'postgres schema operations of the driver (integration) beside a session that holds a relation of the schema answers busy and drops nothing while the session holds a table past the lock timeout': 'second-session: holds a table of the schema on another session while the drop waits',
  'postgres schema operations of the driver (integration) beside a session that holds a relation of the schema answers busy and drops nothing while the session holds only a sequence': 'second-session: holds a sequence of the schema on another session while the drop waits',
  'postgres integration - a plain transaction whose statement timed out on the client': 'pglite-gap: no client-side query timeout, and the one session cannot be destroyed (the pool adapter ignores release(true))',
};

export function pgliteSkip(title: string | undefined): string | undefined {
  return PGLITE && title !== undefined ? PGLITE_SKIPS[title] : undefined;
}

if (PGLITE) {
  // A root hook: the harness imports this module before any suite of the run is defined.
  beforeEach(function () {
    if (pgliteSkip(this.currentTest?.fullTitle())) {
      this.skip();
    }
  });
}
