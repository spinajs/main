import 'mocha';
import { expect } from 'chai';
import { scopedWorkflowDriver, workflowDriver } from '../src/index.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';

describe('the workflow connection of the calling scope', () => {
  before(() => bootTestEnv());

  after(disposeTestEnv);

  it('is the boot connection while no router moves it', async () => {
    expect(scopedWorkflowDriver()).to.equal(await workflowDriver());
  });
});
