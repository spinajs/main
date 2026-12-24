import 'mocha';
import { expect } from 'chai';
import { AsyncService, Autoinject, Container, PerInstanceCheck, SyncService } from '../src/index.js';
import type { IInstanceCheck } from '../src/index.js';

const outcome = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (err: Error) => err,
  );

class Slow extends AsyncService {
  public static last: Slow | undefined;
  public static release: () => void;
  public disposed = 0;

  public async resolve(): Promise<void> {
    Slow.last = this;
    await new Promise<void>((r) => (Slow.release = r));
    await super.resolve();
  }

  public async dispose(): Promise<void> {
    this.disposed++;
  }
}

describe('dispose with a resolution in flight', () => {
  it('disposes a service that finishes afterwards and rejects its resolve', async () => {
    const c = new Container();
    const failed = outcome(c.resolve(Slow));

    await c.dispose();
    Slow.release();

    expect((await failed)?.message).to.match(/Slow finished resolving after the container was/);
    expect(Slow.last?.disposed).to.equal(1);
    expect(c.isResolved(Slow)).to.equal(false);
  });

  it('does the same for a per-instance-check service', async () => {
    @PerInstanceCheck()
    class Checked extends Slow implements IInstanceCheck {
      public __checkInstance__(): boolean {
        return true;
      }
    }
    const c = new Container();
    const failed = outcome(c.resolve(Checked));

    await c.dispose();
    Slow.release();

    expect((await failed)?.message).to.match(/Checked finished resolving after the container was/);
    expect(Slow.last?.disposed).to.equal(1);
    expect(c.isResolved(Checked)).to.equal(false);
  });

  it('disposes a service that finishes while the others are being disposed', async () => {
    class Early extends AsyncService {
      public async dispose(): Promise<void> {
        Slow.release();
        await pending;
      }
    }
    const c = new Container();
    await c.resolve(Early);
    const pending = c.resolve(Slow);

    await c.dispose();

    expect((await pending).disposed).to.equal(1);
    expect(c.isResolved(Slow)).to.equal(false);
  });

  it('disposes such a service before the services it depends on', async () => {
    const order: string[] = [];
    class Db extends SyncService {
      public async dispose(): Promise<void> {
        order.push('Db');
      }
    }
    class Late extends Slow {
      @Autoinject(Db)
      protected Db!: Db;

      public async dispose(): Promise<void> {
        order.push('Late');
      }
    }
    class Early extends AsyncService {
      public async dispose(): Promise<void> {
        order.push('Early');
        Slow.release();
        await pending;
      }
    }
    const c = new Container();
    const pending = c.resolve(Late);
    await c.resolve(Early);

    await c.dispose();

    expect(order).to.deep.equal(['Early', 'Late', 'Db']);
  });

  it('a resolve started after clearCache() gets its own instance, not the one started before', async () => {
    const c = new Container();
    const failed = outcome(c.resolve(Slow));
    const releaseOld = Slow.release;

    c.clearCache();
    const pending = c.resolve(Slow);
    const second = Slow.last;
    const releaseNew = Slow.release;
    releaseOld();
    await failed;
    releaseNew();

    expect(await pending).to.equal(second);
    expect(c.get(Slow)).to.equal(second);
    expect(second?.disposed).to.equal(0);
  });
});
