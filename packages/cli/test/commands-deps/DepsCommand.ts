import { Command } from '../../src/decorators.js';
import { CliCommand } from '../../src/interfaces.js';
import { DependencyProbe, order } from './order.js';

@Command({ nameAndArgs: 'deps-cmd', description: 'command with a dependency', dependencies: [DependencyProbe] })
export class DepsCommand extends CliCommand {
  public override async resolve(): Promise<void> {
    order.push('command');
    await super.resolve();
  }

  public execute(): Promise<void> {
    order.push('execute');
    return Promise.resolve();
  }
}
