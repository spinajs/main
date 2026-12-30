import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import express from 'express';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { Bootstrapper, DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { MethodNotImplemented } from '@spinajs/exceptions';
import { fsService, fsTemp, getFs } from '@spinajs/fs';
import { Intl } from '@spinajs/intl';

import { appOrigin, dir, releaseHttpServer, TestConfiguration, uncacheControllers } from './common.js';
import { BaseController, BasePath, Controllers, FileResponse, Get, HttpServer, JsonFileResponse, Param, ZipResponse } from '../src/index.js';

const REPORT = 'monthly report';

let root: string;
/** Below the working directory: a provider without a base path reads its paths from there. */
let workDir: string;

const files = () => join(root, 'files');
const copies = () => join(root, 'copies');
const temp = () => join(root, 'temp');

/** Keeps its files elsewhere: download() makes a copy, and only an absolute path resolves, as fsS3. */
@Injectable('fs')
@PerInstanceCheck()
class fsRemoteFiles extends fsTemp {
  public resolvePath(path: string): string {
    if (isAbsolute(path)) return path;
    throw new MethodNotImplemented('no local paths');
  }

  protected doDownload(path: string): Promise<string> {
    const copy = join(copies(), path);
    copyFileSync(join(files(), path), copy);
    return Promise.resolve(copy);
  }
}

@BasePath('kept')
class KeptFilesController extends BaseController {
  @Get('file/:provider')
  public file(@Param() provider: string) {
    return new FileResponse({ provider, path: 'report.txt' });
  }

  @Get('unrooted')
  public unrooted() {
    return new FileResponse({ provider: 'unrooted', path: `${relative(process.cwd(), workDir)}/report.txt` });
  }

  @Get('unrooted-slash')
  public unrootedSlash() {
    return new FileResponse({ provider: 'unrooted', path: `/${relative(process.cwd(), workDir)}/report.txt` });
  }

  @Get('zip')
  public zip() {
    return new ZipResponse({ provider: 'native', path: 'report.txt' });
  }

  @Get('json')
  public json() {
    return new JsonFileResponse({ report: REPORT }, 'report.json');
  }
}

class KeptFilesConfiguration extends TestConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    const config = this.Config as { fs: { providers: Record<string, unknown>[] }; http: Record<string, unknown> };
    config.fs.providers.push(
      { service: 'fsNative', name: 'fs-temp', basePath: temp() },
      { service: 'fsNative', name: 'native', basePath: files() },
      { service: 'fsNative', name: 'unrooted' },
      { service: 'fsTemp', name: 'temp', provider: 'native', cleanup: false },
      { service: fsRemoteFiles.name, name: 'remote', provider: 'native', cleanup: false },
    );
    config.http.middlewares = [express.json()];
  }
}

describe('File responses and the files on the provider', function () {
  this.timeout(15000);

  /** The answer, once the response has cleaned up after itself. */
  async function get(type: typeof FileResponse | typeof ZipResponse | typeof JsonFileResponse, path: string, init?: RequestInit) {
    const execute = sinon.spy(type.prototype, 'execute');
    const res = await fetch(`${appOrigin()}/kept/${path}`, init);
    const body = await res.text();
    await execute.firstCall.returnValue;
    execute.restore();
    return { status: res.status, body };
  }

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'kept-files-'));
    workDir = mkdtempSync(dir('kept-files-'));
    for (const path of [files(), copies(), temp()]) mkdirSync(path);

    uncacheControllers();
    for (const b of await DI.resolve(Array.ofType(Bootstrapper))) await b.bootstrap();
    DI.register(KeptFilesConfiguration).as(Configuration);
    DI.register(KeptFilesController).as(BaseController);
    await DI.resolve(Configuration);
    // An earlier suite's fsService knows only its own providers.
    DI.uncache(fsService);
    await DI.resolve(fsService);
    await DI.resolve(Intl);
    await DI.resolve(Controllers);
    await (await DI.resolve<HttpServer>(HttpServer)).start();
  });

  after(async () => {
    await releaseHttpServer();
    DI.unregister(KeptFilesController as Class<unknown>);
    DI.uncache(KeptFilesController);
    DI.uncache(BaseController);
    DI.unregister(KeptFilesConfiguration);
    DI.uncache(Configuration);
    DI.uncache(fsService);
    rmSync(root, { recursive: true, force: true });
    rmSync(workDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    writeFileSync(join(files(), 'report.txt'), REPORT);
    writeFileSync(join(workDir, 'report.txt'), REPORT);
  });

  afterEach(() => sinon.restore());

  for (const provider of ['native', 'temp']) {
    it(`leaves the file of the local provider "${provider}" in place`, async () => {
      for (const init of [undefined, { method: 'HEAD' }, { headers: { Range: 'bytes=0-6' } }]) {
        expect((await get(FileResponse, `file/${provider}`, init)).status).to.be.oneOf([200, 206]);
        expect(existsSync(join(files(), 'report.txt')), JSON.stringify(init)).to.eq(true);
      }
    });
  }

  for (const path of ['unrooted', 'unrooted-slash']) {
    it(`leaves the file of a provider without a base path in place (${path})`, async () => {
      expect(await get(FileResponse, path)).to.deep.eq({ status: 200, body: REPORT });
      expect(existsSync(join(workDir, 'report.txt'))).to.eq(true);
    });
  }

  it('removes the local copy of a file from a remote provider', async () => {
    expect(await get(FileResponse, 'file/remote')).to.deep.eq({ status: 200, body: REPORT });
    expect(readdirSync(copies())).to.deep.eq([]);
    expect(existsSync(join(files(), 'report.txt'))).to.eq(true);
  });

  for (const [path, type] of [
    ['zip', ZipResponse],
    ['json', JsonFileResponse],
  ] as const) {
    it(`answers when the temporary file of a ${path} download cannot be removed, and the next request too`, async () => {
      const rm = sinon.stub(getFs('fs-temp'), 'rm').rejects(new Error('EBUSY: resource busy'));
      // The log package handles the event, so mocha does not fail the test for it.
      const unhandled = sinon.spy();
      process.on('unhandledRejection', unhandled);
      try {
        for (let i = 0; i < 2; i++) expect((await get(type, path)).status).to.eq(200);
        // Node reports a promise nobody handled after the current tasks.
        await new Promise((resolve) => setTimeout(resolve, 20));
      } finally {
        process.removeListener('unhandledRejection', unhandled);
      }

      expect(rm.callCount).to.eq(2);
      expect(unhandled.callCount).to.eq(0);
    });
  }
});
