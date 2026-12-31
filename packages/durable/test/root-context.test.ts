import { AsyncLocalStorage } from 'node:async_hooks';
import { expect } from 'chai';
import { inRootContext } from '../src/index.js';

describe('inRootContext', () => {
  it('runs the function without the store of the caller and returns its result', () => {
    const request = new AsyncLocalStorage<string>();
    request.run('r1', () => {
      expect(inRootContext(() => ({ store: request.getStore() }))).to.deep.eq({ store: undefined });
      expect(request.getStore()).to.eq('r1');
    });
  });
});
