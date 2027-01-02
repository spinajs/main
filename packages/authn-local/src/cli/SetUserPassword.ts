import { StringDecoder } from 'node:string_decoder';
import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';
import { Argument, CliCommand, Command, Option } from '@spinajs/cli';
import { IdentityStore, PasswordService } from '@spinajs/authn/contracts';
import { CLI_ACTOR, cliContext } from '@spinajs/authn/boot';

import { LocalPasswordPolicy } from '../policy.js';

export interface SetUserPasswordOptions {
  readonly generate?: boolean;
}

/** The first line, without its line ending and nothing else removed: passwords are never trimmed (D5). */
export async function readPasswordLine(input: NodeJS.ReadableStream): Promise<string> {
  const decoder = new StringDecoder('utf8');
  let text = '';
  for await (const chunk of input) {
    text += typeof chunk === 'string' ? chunk : decoder.write(chunk as Buffer);
    const end = text.indexOf('\n');
    if (end >= 0) {
      text = text.slice(0, end);
      return text.endsWith('\r') ? text.slice(0, -1) : text;
    }
  }
  text += decoder.end();
  return text.endsWith('\r') ? text.slice(0, -1) : text;
}

/**
 * Sets a password through `PasswordService.set` (D17). The password comes from stdin or `--generate`, never from an argument,
 * which would stay in the shell history. Exits non-zero when nothing was set.
 */
@Command({
  nameAndArgs: 'authn:password',
  description: 'Sets the password of an identity; reads it from the first stdin line unless --generate is given',
  // A password typed as a second argument must fail loudly, not be dropped while the command waits on stdin.
  allowExcessArguments: false,
})
@Argument('login', true, 'login of the identity')
@Option('-g, --generate', false, 'generate a password and print it once')
export class SetUserPassword extends CliCommand {
  @Logger('authn-local')
  protected Log: Log;

  @Autoinject(Container)
  protected Container: IContainer;

  public async execute(login: string, options: SetUserPasswordOptions): Promise<void> {
    // Per call: the CLI boots only this command, so `--help` must not build services that can fail on a bad policy.
    const store = await this.Container.resolve(IdentityStore);
    const id = await store.findByLogin(login);
    if (!id) {
      this.Log.error('No identity has this login; no password was set');
      throw new InvalidArgument('no identity has this login');
    }

    const generated = options.generate === true;
    const password = generated ? this.Container.resolve(LocalPasswordPolicy).generate() : await this.readPassword();
    const service = await this.Container.resolve(PasswordService);
    const result = await service.set(id, password, cliContext(), { actor: CLI_ACTOR });
    if (result.status === 'rejected') {
      const violations = result.violations.join(', ');
      this.Log.error({ violations: result.violations }, 'The password was rejected (${violations}); the stored password is unchanged');
      throw new InvalidArgument(`password rejected: ${violations}`);
    }
    if (result.status === 'refused') {
      this.Log.error({ code: result.code }, 'An action hook refused the password (${code}); the stored password is unchanged');
      throw new InvalidArgument(`password refused: ${result.code}`);
    }

    this.Log.success({ identityType: id.type, identityId: id.id }, 'Password set for ${identityType} ${identityId}');
    if (generated) {
      // Straight to stdout, not the logger: log targets may persist it.
      this.print(`Password (copy it now, it is not shown again): ${password}\n`);
    }
  }

  protected async readPassword(): Promise<string> {
    const input = this.input();
    if ((input as { isTTY?: boolean }).isTTY) {
      this.prompt('Password (shown as you type; pipe it or use --generate): ');
    }
    return readPasswordLine(input);
  }

  protected input(): NodeJS.ReadableStream {
    return process.stdin;
  }

  protected print(text: string): void {
    process.stdout.write(text);
  }

  protected prompt(text: string): void {
    process.stderr.write(text);
  }
}
