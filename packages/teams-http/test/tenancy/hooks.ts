import { startTeamsApp, stopTeamsApp } from '../support/app.js';

// One app with teams inside tenants for the files of this folder; test/hooks.ts boots the default app in another process.
before(async function () {
  this.timeout(120_000);
  await startTeamsApp({ tenancy: true });
});

after(async () => {
  await stopTeamsApp();
});
