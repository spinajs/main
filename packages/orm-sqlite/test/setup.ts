import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import 'mocha';

// The suites drop their Orm with DI.clearCache(), which closes nothing: its health check goes on, and on Node 22 its
// transaction storage slows every later promise of the process.
const booted = new Set<Orm>();
DI.RootContainer.on('di.resolved.Orm', (_container: unknown, orm: Orm) => booted.add(orm));

async function disposeDropped(): Promise<void> {
  const current = DI.get(Orm);
  for (const orm of booted) {
    if (orm === current) continue;
    booted.delete(orm);
    await orm.dispose();
  }
}

beforeEach(disposeDropped);
after(disposeDropped);
