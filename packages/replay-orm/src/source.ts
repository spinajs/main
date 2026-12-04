import { Injectable } from '@spinajs/di';
import { StateSource } from '@spinajs/replay';
import type { ReplayBudget, ReplayWindow, StateView } from '@spinajs/replay';

import { HistoryChangeReader } from './reader.js';
import { HistoryStateView } from './view.js';

/** The process's `StateSource`: every entity registered with `registerReplayState` or `declareReplayState`, at an instant. */
@Injectable(StateSource)
export class HistoryStateSource extends StateSource {
  view(at: Date, window: ReplayWindow, budget: ReplayBudget, signal: AbortSignal): StateView {
    return new HistoryStateView(new HistoryChangeReader(), at, window, budget, signal);
  }
}
