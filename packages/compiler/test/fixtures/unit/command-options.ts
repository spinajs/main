import { Argument, CliCommand, Command, Option } from '@spinajs/cli';

declare function textOf(): string;

@Command('notes:list')
@Option(textOf(), false)
@Argument(textOf(), false)
@Argument({ name: 'folder', description: 'Where to look' })
export class NotesListCommand extends CliCommand {
  public async execute(): Promise<void> {}
}
