import 'mocha';
import { expect } from 'chai';

import * as cli from '../src/cli/base.js';
import * as api from '../src/index.js';

describe('@spinajs/replay-orm exports', () => {
  it('names every runtime export', () => {
    expect(Object.keys(api).sort()).to.deep.eq(['HistoryChangeReader', 'HistoryStateSource', 'ReplayReadInTransaction', 'declareReplayState', 'registerReplayState']);
  });

  it('names every runtime export of the cli subpath', () => {
    expect(Object.keys(cli).sort()).to.deep.eq(['REPLAY_FAIL_ON', 'REPLAY_FORMATS', 'ReplayCliCommand']);
  });
});
