import { Argument, Command, Option } from '@spinajs/cli';

// The command is the only part of the package a Cli process loads: the index registers the state source and the replay service.
import '../../index.js';
import { REPLAY_FAIL_ON, REPLAY_FORMATS, ReplayCliCommand } from '../base.js';
import type { ReplayCliOptions } from '../base.js';

@Command('replay', 'Replays a recording of a domain at its instant: faithful, divergent or unreplayable, with every gap named')
@Argument('domain', true, 'the domain of the recording (authz, or the domain of an application package)')
@Argument('id', true, 'the id of the recording')
@Option({ flags: '-f, --format <format>', defaultValue: 'text', choices: [...REPLAY_FORMATS] })
@Option('--max-changes <n>', false, 'history changes the replay may scan (default replay.domains.<domain>.maxChanges, else replay.maxChanges)')
@Option({ flags: '--fail-on <verdict>', defaultValue: 'divergent', choices: [...REPLAY_FAIL_ON] })
export class ReplayCommand extends ReplayCliCommand {
  public async execute(domain: string, id: string, options: ReplayCliOptions = {}): Promise<void> {
    await this.replayAndReport(domain, id, options);
  }
}
