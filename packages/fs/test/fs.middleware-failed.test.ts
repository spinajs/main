import 'mocha';
import { expect } from 'chai';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Class, IContainer } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { SilentLog } from './common.js';
import { FsMiddleware, fsService, getFs } from '../src/index.js';
import type { FsActionContext, FsFailurePhase } from '../src/index.js';

const root = join(tmpdir(), `spinajs-fs-failed-${process.pid}`);
const calls: string[] = [];

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

class Watcher extends FsMiddleware {
  public override order = 900;
  public static error: unknown;

  public before(): Promise<void> {
    calls.push('watcher.before');
    return Promise.resolve();
  }

  public override after(_ctx: FsActionContext, result: unknown): Promise<unknown> {
    calls.push('watcher.after');
    return Promise.resolve(result);
  }

  public override failed(ctx: FsActionContext, error: unknown, phase: FsFailurePhase): Promise<void> {
    calls.push(`watcher.failed:${phase}:${ctx.action}:${ctx.targets[0].path}`);
    Watcher.error = error;
    return Promise.resolve();
  }
}

class DisabledWatcher extends Watcher {
  public override isEnabled(): boolean {
    return false;
  }
}

class Refuser extends FsMiddleware {
  public override order = 100;

  public before(): Promise<void> {
    return Promise.reject(new Forbidden('no'));
  }
}

class BrokenAfter extends FsMiddleware {
  public override order = 950;

  public before(): Promise<void> {
    return Promise.resolve();
  }

  public override after(): Promise<unknown> {
    return Promise.reject(new Error('after broke'));
  }
}

class BrokenFailed extends FsMiddleware {
  public override order = 800;

  public before(): Promise<void> {
    return Promise.resolve();
  }

  public override failed(): Promise<void> {
    return Promise.reject(new Error('failed broke'));
  }
}

describe('fs middleware failed hook', function () {
  this.timeout(15000);
  let app: TestApp | undefined;

  async function boot(...middlewares: Class<FsMiddleware>[]): Promise<void> {
    mkdirSync(join(root, 'plain'), { recursive: true });
    const providers = [{ service: 'fsNative', name: 'plain', basePath: join(root, 'plain') }];
    app = await createTestApp({
      config: { fs: { defaultProvider: 'plain', providers } },
      register: (container: IContainer) => {
        container.register(SilentLog).as(Log);
        for (const m of middlewares) container.register(m).as(FsMiddleware);
      },
      resolve: [fsService],
    });
  }

  beforeEach(() => {
    calls.length = 0;
    Watcher.error = undefined;
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  it('a successful action calls no failed hook', async () => {
    await boot(Watcher);
    await getFs('plain').write('a.txt', 'x');
    expect(calls).to.deep.equal(['watcher.before', 'watcher.after']);
  });

  it('an IO error reaches failed with the action and its targets; the caller gets the same error', async () => {
    await boot(Watcher);
    const err = await rejection(() => getFs('plain').read('missing.txt'));
    expect(calls).to.deep.equal(['watcher.before', 'watcher.failed:action:read:missing.txt']);
    expect(Watcher.error).to.equal(err);
  });

  it('a refusal of an earlier middleware reaches a later one whose before did not run', async () => {
    await boot(Refuser, Watcher);
    const err = await rejection(() => getFs('plain').write('a.txt', 'x'));
    expect(err).to.be.instanceOf(Forbidden);
    expect(calls).to.deep.equal(['watcher.failed:before:write:a.txt']);
    // node:fs, not the provider: the Refuser would refuse its exists too
    expect(existsSync(join(root, 'plain', 'a.txt'))).to.equal(false);
  });

  it('an after hook that throws reaches failed with the phase after: the file is written', async () => {
    await boot(Watcher, BrokenAfter);
    const err = await rejection(() => getFs('plain').write('a.txt', 'x'));
    expect((err as Error).message).to.equal('after broke');
    expect(calls).to.deep.equal(['watcher.before', 'watcher.after', 'watcher.failed:after:write:a.txt']);
    expect(existsSync(join(root, 'plain', 'a.txt'))).to.equal(true);
  });

  it('what a failed hook throws is dropped and the later hooks still run', async () => {
    await boot(BrokenFailed, Watcher);
    const err = await rejection(() => getFs('plain').read('missing.txt'));
    expect((err as Error).message).to.not.equal('failed broke');
    expect(calls).to.include('watcher.failed:action:read:missing.txt');
  });

  it('a middleware that is not enabled for the provider gets no failed', async () => {
    await boot(DisabledWatcher);
    await rejection(() => getFs('plain').read('missing.txt'));
    expect(calls).to.deep.equal([]);
  });
});
