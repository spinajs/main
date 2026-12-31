import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { CONFIGURATION_SCHEMA, bindConfigurationContainer } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';
import { configurationViolations, createTestApp, disposeTestApps, fakeContainer } from '@spinajs/testing';

import { DynamoDbSessionProvider, SESSION_DYNAMODB_CONFIGURATION_SCHEMA } from '../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('authn.session.aws schema', function () {
  this.timeout(30000);

  afterEach(disposeTestApps);

  it('is registered at import', () => {
    expect(DI.RootContainer.Cache.get(CONFIGURATION_SCHEMA.key, false)).to.include(SESSION_DYNAMODB_CONFIGURATION_SCHEMA);
  });

  it('gives authn.session.aws its defaults', async () => {
    const app = await createTestApp({ scope: 'child', bootstrap: false, config: {} });
    expect(app.config.get('authn.session.aws')).to.deep.eq({ config: {}, createTable: true });
  });

  it('refuses an empty table name, a config that is no object and the removed configPath', async () => {
    for (const [key, value] of [
      ['table', ''],
      ['config', 'eu-west-1'],
      ['configPath', './dynamo.json'],
    ]) {
      expect(await configurationViolations({ config: { authn: { session: { aws: { [key]: value } } } } }), key).to.deep.equal([`authn.session.aws.${key}`]);
    }
  });

  it('the store refuses to start without a table name', async () => {
    const store = bindConfigurationContainer(new DynamoDbSessionProvider(), fakeContainer({}));
    await expect(store.resolve()).to.be.rejectedWith(InvalidOption, 'authn.session.aws.table is required');
  });
});
