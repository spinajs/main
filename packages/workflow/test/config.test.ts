import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration, InvalidConfiguration, registerConfigurationSchema } from '@spinajs/configuration';
import { DI, type ContainerSnapshot } from '@spinajs/di';
import { WORKFLOW_CONFIGURATION_SCHEMA } from '../src/index.js';
import { WORKFLOW_CONNECTION, type WorkflowConfig } from '../src/workflow-config.js';
import { WORKFLOW_DEFAULTS } from './support/activation.js';
import { rejects } from './support/rows.js';

let workflow: Record<string, unknown> | undefined;

class SectionConf extends FrameworkConfiguration {
  protected onLoad() {
    return workflow === undefined ? {} : { workflow };
  }
}

/** The `workflow` section after the schema checked and defaulted `section`; no package config file is loaded. */
async function validated(section?: Record<string, unknown>): Promise<WorkflowConfig> {
  await DI.dispose();
  workflow = section;
  registerConfigurationSchema(WORKFLOW_CONFIGURATION_SCHEMA);
  DI.register(SectionConf).as(Configuration);
  return (await DI.resolve(Configuration)).get<WorkflowConfig>('workflow');
}

describe('workflow configuration', () => {
  let clean: ContainerSnapshot;
  before(() => {
    clean = DI.snapshot();
  });
  afterEach(async () => {
    await DI.dispose();
    await DI.restore(clean);
  });

  it('takes its defaults from the schema', async () => {
    expect(await validated()).to.deep.equal(WORKFLOW_DEFAULTS);
  });

  it('fills a partial workflow.retry from the schema defaults', async () => {
    expect((await validated({ retry: { attempts: 5 } })).retry).to.deep.equal({ attempts: 5, backoff: 'exponential', delay: '1s', maxDelay: '5m' });
  });

  for (const section of [{ retry: { attempts: 0 } }, { retry: { attempts: 1.5 } }, { compensationTimeout: 0 }, { compensationTimeout: 1.5 }]) {
    it(`refuses ${JSON.stringify(section)} when the configuration loads`, async () => {
      const err = await rejects(validated(section));
      expect(err).to.be.instanceOf(InvalidConfiguration);
      expect(err.message).to.contain(section.retry ? 'workflow.retry.attempts' : 'workflow.compensationTimeout');
    });
  }

  it('the schema validates the workflow module on the workflow connection', () => {
    expect(WORKFLOW_CONNECTION).to.equal('workflow');
    expect(WORKFLOW_CONFIGURATION_SCHEMA.$configurationModule).to.equal('workflow');
  });
});
