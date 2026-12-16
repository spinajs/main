import { Command } from '../../src/decorators.js';
import { CliCommand } from '../../src/interfaces.js';
import { FailingProbe, order } from './order.js';

@Command({ nameAndArgs: 'failing-deps-cmd', description: 'command whose dependency fails', dependencies: [FailingProbe] })
export class FailingDepsCommand extends CliCommand {
  public override async resolve(): Promise<void> {
    order.push('failing-command');
    await super.resolve();
  }

  public execute(): Promise<void> {
    order.push('failing-execute');
    return Promise.resolve();
  }
}
