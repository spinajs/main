import { Command } from '../../src/decorators.js';
import { CliCommand } from '../../src/interfaces.js';

export function scanHelper(): string {
  return 'helper';
}

export abstract class ScanBaseCommand extends CliCommand {}

@Command('scan-cmd', 'command next to a helper and a base class')
export class ScanCommand extends ScanBaseCommand {
  public execute(): Promise<void> {
    return Promise.resolve();
  }
}
