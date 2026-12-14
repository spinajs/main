import { expect } from 'chai';
import { defineCompilerPlugin, type ArraySectionName, type ObjectSectionName, type SectionRef } from '../src/index.js';

describe('the plugin contract', () => {
  it('accepts section names and keys of object sections as paths', () => {
    // `tenancy.reaches` is optional and written by plugins (PluginOptionalKeys).
    const paths: SectionRef[] = ['models', 'authz', 'authz.entryPoints', 'tenancy.models', 'tenancy.reaches'];
    // @ts-expect-error the manifest type of authz has no such key
    const unknownKey: SectionRef = 'authz.nothing';
    // @ts-expect-error a list section has no keys
    const listKey: SectionRef = 'models.id';
    // @ts-expect-error `ir` is optional: the build command writes it, not a plugin
    const buildKey: SectionRef = 'authz.ir';
    expect([...paths, unknownKey, listKey, buildKey]).to.have.length(8);
  });

  it('tells list sections from object sections', () => {
    const lists: ArraySectionName[] = ['services', 'values', 'controllers', 'controllerBases', 'classProperties', 'socketControllers', 'socketControllerBases', 'socketContracts', 'configModules', 'configUsages', 'models', 'migrations', 'schedules', 'commands', 'queueMessages', 'workflows', 'sqlQueries', 'sqlDialects'];
    const objects: ObjectSectionName[] = ['authz', 'tenancy'];
    // @ts-expect-error authz is an object section
    const wrong: ArraySectionName = 'authz';
    expect(lists).to.have.length(18);
    expect([...objects, wrong]).to.have.length(3);
  });

  it('types analyze, amend and publish by section', () => {
    const plugin = defineCompilerPlugin({
      name: '@fixture/typed',
      writes: ['authz.resources', 'queueMessages'],
      reads: ['authz.entryPoints'],
      amend: { models: (model) => ({ ...model, accessResource: 'invoice' }) },
      publish: { socketControllers: (entry) => ({ ...entry, events: entry.events.map(({ handler: _handler, ...event }) => event) }) },
      analyze: (ctx) => ({ authz: { resources: [] }, queueMessages: ctx.sections.authz?.entryPoints ? [] : [] }),
    });
    expect(Object.keys(plugin.amend ?? {})).to.deep.equal(['models']);
    expect(Object.keys(plugin.publish ?? {})).to.deep.equal(['socketControllers']);
  });
});
