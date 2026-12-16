import { Command } from '../../src/decorators.js';
import { CliCommand } from '../../src/interfaces.js';
import { order } from './order.js';

@Command({ nameAndArgs: 'plain-cmd', description: 'command without dependencies' })
export class PlainCommand extends CliCommand {
  public execute(): Promise<void> {
    order.push('plain');
    return Promise.resolve();
  }
}
