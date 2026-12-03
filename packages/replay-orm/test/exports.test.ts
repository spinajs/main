import 'mocha';
import { expect } from 'chai';

import * as api from '../src/index.js';

describe('@spinajs/replay-orm exports', () => {
  it('names every runtime export', () => {
    expect(Object.keys(api).sort()).to.deep.eq(['HistoryChangeReader', 'HistoryStateSource', 'ReplayReadInTransaction', 'declareReplayState', 'registerReplayState']);
  });
});
