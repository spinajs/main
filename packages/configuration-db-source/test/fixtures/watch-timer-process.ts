// Run as a child process by watch-timer-unref.test.ts: boots the db source with one watched exposed option, prints
// "armed" once the sweep started the watch timer, works on for ten polls, and returns without disposing anything.
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { CONFIGURATION_PROPERTY, CONFIG_WATCH_INTERVAL } from '@spinajs/configuration-common';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

import { DbConfig, DbConfigSourceBotstrapper } from '../../src/index.js';
import { asSystem } from '../../src/system.js';
import { migrateAndSignal } from '../support/db.js';

const SLUG = 'watch-timer.watched';

class ChildConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }] },
    };
  }
}

DI.register(ChildConfiguration).as(Configuration);
DI.register({ value: 50 }).asValue(CONFIG_WATCH_INTERVAL.key);
DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
DI.register({ path: SLUG, options: { expose: true, exposeOptions: { type: 'string', group: 'watch-timer', watch: true } } }).asValue(CONFIGURATION_PROPERTY.key);

const bootstrapper = await DI.resolve(DbConfigSourceBotstrapper);
await bootstrapper.bootstrap();
await DI.resolve(Configuration);
await migrateAndSignal();

// the sweep that arms the timer is not awaited by the Orm's signal; the swept row shows it ran
const deadline = Date.now() + 10_000;
while (!(await asSystem(() => DbConfig.where('Slug', SLUG).first(), 'root'))) {
  if (Date.now() > deadline) throw new Error('the exposed option was not swept');
  await new Promise((resolve) => setTimeout(resolve, 20));
}

process.stdout.write('armed\n');
// still working for ten polls, so the re-armed timers are what is left when the work ends
setTimeout(() => undefined, 500);
