import 'mocha';
import { expect } from 'chai';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

interface ScannedApp {
  registered: string[];
  status?: number;
  refused?: string[];
}

/** Other files of the suite import `src/index.ts`, so an app that only scans the controllers needs a process of its own. */
async function scannedApp(config: Record<string, unknown>): Promise<ScannedApp> {
  const script = fileURLToPath(new URL('./support/scanned-app.ts', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, ['--no-warnings', '--loader=ts-node/esm', script, JSON.stringify(config)], { timeout: 110000 });
  return JSON.parse(stdout.trim().split('\n').pop()!) as ScannedApp;
}

describe('an app that finds OidcController by the scan of its controller directory', function () {
  this.timeout(120000);

  it('gets the logout extension, the bootstrapper and the defaults: an unknown provider gets the login failure answer, not a 500', async () => {
    const app = await scannedApp({});
    expect(app.registered).to.include.members(['OidcBootstrapper', 'OidcLogoutExtension']);
    expect(app.status).to.eq(401);
  });

  it('refuses an authn.oidc the schema refuses, naming the path', async () => {
    const { refused } = await scannedApp({ authn: { oidc: { providers: { corp: { clientId: 'x' } } } } });
    expect(refused?.some((path) => path.startsWith('authn.oidc.providers.corp'))).to.eq(true);
  });
});
