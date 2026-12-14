import { expect } from 'chai';
import { API_STAMP, defineCompilerPlugin, isCompilerPlugin, pluginProblem, ts } from '../src/index.js';

describe('defineCompilerPlugin', () => {
  it('returns the plugin with the stamp of this copy of the API', () => {
    const plugin = defineCompilerPlugin({ name: '@fixture/one', writes: ['queueMessages'], analyze: () => ({ queueMessages: [] }) });
    expect(plugin.api).to.equal(API_STAMP);
    expect(plugin.name).to.equal('@fixture/one');
    expect(plugin).to.have.property('analyze').that.is.a('function');
    expect(isCompilerPlugin(plugin)).to.equal(true);
    expect(pluginProblem(plugin)).to.equal(undefined);
  });

  it('names the version, the file and the TypeScript of this copy', () => {
    expect(API_STAMP.version).to.match(/^\d+\.\d+\.\d+/);
    expect(API_STAMP.file).to.match(/define\.[jt]s$/);
    expect(API_STAMP.typescript).to.equal(ts.version);
    expect(Object.isFrozen(API_STAMP)).to.equal(true);
  });

  it('refuses a plugin stamped by another copy and names both copies', () => {
    const foreign = { name: '@fixture/foreign', api: { version: '0.0.1', file: '/elsewhere/lib/define.js', typescript: '4.9.5' } };
    expect(isCompilerPlugin(foreign)).to.equal(false);
    const problem = pluginProblem(foreign);
    expect(problem).to.contain('@spinajs/compiler-api 0.0.1 at /elsewhere/lib/define.js (typescript 4.9.5)');
    expect(problem).to.contain(API_STAMP.file);
  });

  it('refuses a copy of the stamp, an unreadable stamp and what is no plugin', () => {
    expect(pluginProblem({ name: 'x', api: { ...API_STAMP } })).to.contain('it was built on @spinajs/compiler-api');
    expect(pluginProblem({ name: 'x', api: 1 })).to.contain('an unknown copy of @spinajs/compiler-api');
    expect(pluginProblem({ name: 'x' })).to.contain('not the result of defineCompilerPlugin()');
    expect(pluginProblem({ api: API_STAMP })).to.contain('not the result of defineCompilerPlugin()');
    expect(pluginProblem({ name: 1, api: API_STAMP })).to.contain('not the result of defineCompilerPlugin()');
    expect(pluginProblem(undefined)).to.contain('not the result of defineCompilerPlugin()');
  });
});
