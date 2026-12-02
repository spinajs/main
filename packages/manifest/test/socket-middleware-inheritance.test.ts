import { expect } from 'chai';
import { inheritSocketHandlers, type SocketControllerEntry } from '../src/index.js';

const source = { file: 'src/s.ts', line: 1, col: 1, package: 'app' };
const entry = (partial: Partial<SocketControllerEntry>): SocketControllerEntry => ({ id: 'app:S', className: 'S', prefix: '', commands: [], events: [], source, ...partial });

describe('inheritSocketHandlers: class middlewares', () => {
  it("mounts the base's before the subclass's own, and merges an already merged entry to itself", () => {
    const base = entry({ id: 'app:Base', className: 'Base', middlewares: [{ type: 'Audit', options: [] }] });
    const merged = inheritSocketHandlers(entry({ middlewares: [{ type: 'Quota', options: [] }] }), [base]);
    expect(merged.middlewares).to.deep.equal([{ type: 'Audit', options: [] }, { type: 'Quota', options: [] }]);
    expect(inheritSocketHandlers(merged, [base]).middlewares).to.deep.equal(merged.middlewares);
  });

  it('leaves the member out when neither has one', () => {
    expect(inheritSocketHandlers(entry({}), [entry({ id: 'app:Base', className: 'Base' })])).to.not.have.property('middlewares');
  });
});
