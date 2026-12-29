/**
 * Re-export of the commander surface that this package exposes
 * (eg. the command handed to `CliCommand.onCreation`, or the error
 * types thrown during parsing). Consumers can import these from
 * `@spinajs/cli` without taking a direct dependency on commander.
 *
 * The `Command` and `Option` classes are aliased with a `Commander` prefix
 * because those names are already taken by this package's `@Command` /
 * `@Option` decorators.
 */
export {
  Command as CommanderCommand,
  Option as CommanderOption,
  CommanderError,
  InvalidArgumentError,
} from 'commander';

export type { CommandOptions, HelpConfiguration, AddHelpTextPosition } from 'commander';
