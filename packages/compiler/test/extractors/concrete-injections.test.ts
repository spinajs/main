import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { unresolvedInjection } from '../../src/doctor/rules/unresolved-injection.js';
import { extractServices } from '../../src/extractors/services.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { fixture } from '../doctor/fixture.js';

describe('extractServices: concrete and checked injections', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/doctor/concrete/tsconfig.json');
  const ctx = createContext(loaded, 'concrete', 'test/fixtures/doctor/concrete');
  const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('consumer.ts'))!;
  const consumer = extractServices(ctx, file).find((s) => s.className === 'Consumer')!;
  const prop = (name: string) => consumer.propertyInjects.find((p) => p.property === name)!;

  it('marks non-abstract classes concrete, from the declared type or the explicit token', () => {
    expect(prop('plain').concrete).to.equal(true);
    expect(prop('explicitPlain').concrete).to.equal(true);
  });

  it('does not mark abstract classes, interfaces or arrays', () => {
    expect(prop('contract')).to.not.have.property('concrete');
    expect(prop('shape')).to.not.have.property('concrete');
    expect(prop('all')).to.not.have.property('concrete');
  });

  it('marks @LazyInject of a non-abstract class concrete, as @Autoinject', () => {
    expect(prop('lazyPlain')).to.deep.include({ lazy: true, concrete: true });
    expect(prop('lazyExplicit')).to.deep.include({ lazy: true, concrete: true });
    expect(prop('lazyContract')).to.not.have.property('concrete');
    expect(prop('lazyAll')).to.not.have.property('concrete');
  });

  it('records @LazyInject(Array.ofType(X)) on a Promise<X[]> property as a list', () => {
    for (const [name, token] of [
      ['lazyContracts', 'Contract'],
      ['lazyPlains', 'Plain'],
    ]) {
      expect(prop(name)).to.deep.include({ token, lazy: true, array: true });
      expect(prop(name)).to.not.have.property('concrete');
      expect(prop(name)).to.not.have.property('tokenRef');
    }
  });

  it('does not report a lazy Array.ofType list that nothing registers (DI001)', () => {
    const ruleCtx = { cwd: '/fixture', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };
    const messages = unresolvedInjection.run(fixture({ services: [consumer] }), ruleCtx).map((d) => d.message);
    expect(messages.filter((m) => m.includes('property lazyContracts)') || m.includes('property lazyPlains)'))).to.deep.equal([]);
    expect(messages.some((m) => m.includes('property lazyContract)'))).to.equal(true);
  });

  it('records { check: true } next to concrete', () => {
    expect(prop('checked')).to.deep.include({ concrete: true, check: true });
    expect(prop('checkedExplicit')).to.deep.include({ concrete: true, check: true });
    expect(prop('plain')).to.not.have.property('check');
  });

  it('marks concrete constructor tokens positionally', () => {
    expect(consumer.ctorInjects).to.deep.equal(['Plain', 'Contract']);
    expect(consumer.ctorConcrete).to.deep.equal([true, false]);
  });
});
