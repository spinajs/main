import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';

import { startApp, stopApp } from './support/app.js';

describe('test app started twice in one process', function () {
  this.timeout(60000);

  afterEach(stopApp);

  // By name: an import of src/authn here would register the listener before the host is installed.
  const registered = () => DI.RootContainer.hasRegisteredType('AuthnEventListener', 'SseSessionEndListener');

  for (const app of ['first', 'second']) {
    it(`the ${app} app has the session-end listener`, async () => {
      await startApp();
      expect(registered()).to.eq(true);
    });
  }
});
