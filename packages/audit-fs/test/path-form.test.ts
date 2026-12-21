import 'mocha';
import { expect } from 'chai';

import { fsPathForm } from '../src/rules.js';

const lists = (omit: string[], mask: string[], hash: string[]) => ({ omit, mask, hash });

describe('fsPathForm', () => {
  it('is clear when no list reaches data.path', () => {
    expect(fsPathForm(lists([], [], []))).to.equal('clear');
    expect(fsPathForm(lists(['data.ms'], ['data.path.x'], ['data.*.path', 'actor']))).to.equal('clear');
  });

  it('is hashed when the hash list names data.path or data.*', () => {
    expect(fsPathForm(lists([], [], ['data.path']))).to.equal('hashed');
    expect(fsPathForm(lists([], [], ['data.*']))).to.equal('hashed');
  });

  it('is hidden when omit or mask reaches data.path, whatever hash says', () => {
    expect(fsPathForm(lists(['data.path'], [], []))).to.equal('hidden');
    expect(fsPathForm(lists([], ['data.*'], ['data.path']))).to.equal('hidden');
  });
});
