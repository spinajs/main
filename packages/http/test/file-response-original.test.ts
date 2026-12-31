import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import express from 'express';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { MethodNotImplemented } from '@spinajs/exceptions';
import { FILE_PROVIDER_INSTANCES_TOKEN, fsWrapper, getFs } from '@spinajs/fs';
import type { fs } from '@spinajs/fs';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';

import { appOrigin, dir, httpApp, TestConfiguration } from './common.js';
import { BaseController, BasePath, Controllers, FileResponse, Get, HttpServer, Param, ZipResponse } from '../src/index.js';

const REPORT = 'monthly report';

let root: string;
/** Below the working directory: a provider without a base path reads its paths from there. */
let workDir: string;

const files = () => join(root, 'files');
const copies = () => join(root, 'copies');
const archives = () => join(root, 'archives');
const remoteTemp = () => join(root, 'remote-temp');

/** Keeps its files elsewhere: download() makes a copy, only an absolute path resolves and zips go to its own temp files, as fsS3. */
@Injectable('fs')
@PerInstanceCheck()
class fsRemoteFiles extends fsWrapper {
  public override get BasePath(): string | undefined {
    return undefined;
  }

  public override resolvePath(path: string): string {
    if (isAbsolute(path)) return path;
    throw new MethodNotImplemented('no local paths');
  }

  protected override zipDestination(): fs {
    return getFs('remote-temp');
  }

  protected override doDownload(path: string): Promise<string> {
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

  @Get('zip/:provider')
  public zip(@Param() provider: string) {
    return new ZipResponse({ provider, path: 'report.txt' });
  }
}

class KeptFilesConfiguration extends TestConfiguration {
  public async load(): Promise<void> {
    await super.load();
    const config = this.Config as { fs: { providers: Record<string, unknown>[] }; http: Record<string, unknown> };
    config.fs.providers = [
      ...config.fs.providers.filter((provider) => provider.name !== 'fs-temp'),
      { service: 'fsNative', name: 'fs-temp', basePath: archives() },
      { service: 'fsNative', name: 'native', basePath: files() },
      { service: 'fsNative', name: 'remote-temp', basePath: remoteTemp() },
      { service: 'fsNative', name: 'unrooted' },
      { service: 'fsReadOnly', name: 'read-only', provider: 'native' },
      { service: 'fsReadOnly', name: 'read-only-twice', provider: 'read-only' },
      { service: 'fsTemp', name: 'temp', provider: 'native', cleanup: false },
      { service: fsRemoteFiles.name, name: 'remote', provider: 'native' },
      { service: 'fsReadOnly', name: 'read-only-remote', provider: 'remote' },
      { service: 'fsTemp', name: 'temp-on-remote', provider: 'remote', cleanup: false },
    ];
    config.http.middlewares = [express.json()];
  }
}

describe('File responses and the files on the provider', function () {
  this.timeout(15000);

  let app: TestApp;

  /** The answer, once the response has cleaned up after itself. */
  async function get(type: typeof FileResponse | typeof ZipResponse, path: string, init?: RequestInit) {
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
    for (const path of [files(), copies(), archives(), remoteTemp()]) mkdirSync(path);

    app = await httpApp({
      configuration: KeptFilesConfiguration,
      register: (c) => c.register(KeptFilesController).as(BaseController),
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    await app.dispose();
    rmSync(root, { recursive: true, force: true });
    rmSync(workDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    writeFileSync(join(files(), 'report.txt'), REPORT);
    writeFileSync(join(workDir, 'report.txt'), REPORT);
  });

  afterEach(() => sinon.restore());

  describe('FileResponse', () => {
    for (const provider of ['native', 'read-only', 'read-only-twice', 'temp']) {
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

    for (const provider of ['remote', 'read-only-remote']) {
      it(`removes the local copy of a file from "${provider}"`, async () => {
        expect(await get(FileResponse, `file/${provider}`)).to.deep.eq({ status: 200, body: REPORT });
        expect(readdirSync(copies())).to.deep.eq([]);
        expect(existsSync(join(files(), 'report.txt'))).to.eq(true);
      });
    }
  });

  describe('ZipResponse', () => {
    for (const provider of ['native', 'read-only', 'temp']) {
      it(`builds the archive of a file from "${provider}" in fs-temp and removes it`, async () => {
        const write = sinon.spy(getFs('fs-temp'), 'writeStream');

        const res = await get(ZipResponse, `zip/${provider}`);

        expect(res.status).to.eq(200);
        expect(res.body.slice(0, 2)).to.eq('PK');
        expect(write.callCount).to.eq(1);
        expect(readdirSync(archives())).to.deep.eq([]);
        expect(readdirSync(files())).to.deep.eq(['report.txt']);
      });
    }

    for (const provider of ['remote', 'temp']) {
      it(`sends the archive of a file from "${provider}" when fs-temp is on a remote store, and removes it`, async () => {
        const providers = DI.get(FILE_PROVIDER_INSTANCES_TOKEN)!;
        const local = getFs('fs-temp');
        providers.set('fs-temp', getFs('temp-on-remote'));
        try {
          const res = await get(ZipResponse, `zip/${provider}`);

          expect(res.status).to.eq(200);
          expect(res.body.slice(0, 2)).to.eq('PK');
          expect(readdirSync(files())).to.deep.eq(['report.txt']);
          expect(readdirSync(remoteTemp())).to.deep.eq([]);
        } finally {
          providers.set('fs-temp', local);
        }
      });
    }

    it('answers when the archive cannot be removed, and the next request too', async () => {
      const rm = sinon.stub(getFs('fs-temp'), 'rm').rejects(new Error('EBUSY: resource busy'));

      for (let i = 0; i < 2; i++) expect((await get(ZipResponse, 'zip/native')).status).to.eq(200);
      expect(rm.callCount).to.eq(2);

      // Node reports a promise nobody handled after the current tasks, and mocha fails the test for it.
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  });
});
