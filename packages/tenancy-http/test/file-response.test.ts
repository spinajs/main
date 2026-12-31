import 'mocha';
import { expect } from 'chai';
import express from 'express';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fsService } from '@spinajs/fs';
import { FileResponse, ZipResponse } from '@spinajs/http';
import { runInTenant } from '@spinajs/tenancy';
import '@spinajs/tenancy/fs';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { SILENT_LOGGER } from './support/source.js';

const REPORT = 'monthly report';

describe('file responses from a tenant provider', () => {
  let root: string;
  let app: TestApp;
  let server: Server;
  let finished: Promise<void>;

  const local = (name: string) => ({ service: 'fsNative', name, basePath: join(root, name) });

  /** The answer to `tenant`, once the response has cleaned up after itself. */
  async function get(kind: 'file' | 'zip', tenant: string) {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/${kind}/${tenant}`);
    const body = await res.text();
    await finished;
    return { status: res.status, body };
  }

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'tenant-files-'));
    for (const folder of ['fs-temp', 'shared/tenants/acme', 'own']) mkdirSync(join(root, folder), { recursive: true });

    app = await createTestApp({
      config: {
        logger: SILENT_LOGGER,
        tenancy: { registry: 'MemoryTenantRegistry' },
        fs: { defaultProvider: 'fs-temp', providers: [local('fs-temp'), local('shared'), local('own'), { service: 'fsTenant', name: 'files', provider: 'shared', dedicated: { globex: 'own' } }] },
        http: { cookie: { options: {} } },
      },
      resolve: [fsService],
    });

    const routes = express();
    routes.get('/:kind/:tenant', (req, res, next) => {
      const options = { provider: 'files', path: 'report.txt' };
      const response = req.params.kind === 'zip' ? new ZipResponse(options) : new FileResponse(options);
      finished = runInTenant(req.params.tenant, () => response.execute(req, res));
      finished.catch(next);
    });
    await new Promise<void>((resolve) => {
      server = routes.listen(0, '127.0.0.1', () => resolve());
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await app.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  for (const [tenant, folder] of [
    ['acme', 'shared/tenants/acme'],
    ['globex', 'own'],
  ]) {
    it(`sends a file of ${tenant} and leaves it, and nothing else, in ${folder}`, async () => {
      writeFileSync(join(root, folder, 'report.txt'), REPORT);

      expect(await get('file', tenant)).to.deep.eq({ status: 200, body: REPORT });
      expect(existsSync(join(root, folder, 'report.txt'))).to.eq(true);

      expect((await get('zip', tenant)).status).to.eq(200);
      expect(readdirSync(join(root, folder))).to.deep.eq(['report.txt']);
      expect(readdirSync(join(root, 'fs-temp'))).to.deep.eq([]);
    });
  }
});
