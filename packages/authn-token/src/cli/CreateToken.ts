import { Log, Logger } from '@spinajs/log-common';
import { Argument, CliCommand, Command, Option } from '@spinajs/cli';
import { Config } from '@spinajs/configuration';
import '../register-schema.js';
import { Autoinject } from '@spinajs/di';
import { errorClassOf, errorCode, InvalidArgument, InvalidOperation, InvalidOption, UnexpectedServerError } from '@spinajs/exceptions';
import { TokenService, cliContext } from '@spinajs/authn/contracts';
import type { TokenCreateOptions, TokenKind } from '@spinajs/authn/contracts';
import { DateTime } from 'luxon';

/** Agent tokens are minted for a running agent, never by hand. */
const CLI_KINDS = ['pat', 'service'] as const satisfies readonly TokenKind[];
type CliKind = (typeof CLI_KINDS)[number];

interface ICreateTokenOptions {
  name: string;
  roles?: string;
  kind: CliKind;
  profile?: string;
  expires?: string;
}

const DAY_MS = 86_400_000;

/**
 * A database error's message can quote the query's bindings, among them the new token's hash, or a duplicate value;
 * only the exceptions the service itself throws are printed as they are.
 */
const PRINTABLE_ERRORS = [InvalidArgument, InvalidOption, InvalidOperation, UnexpectedServerError];

function reasonOf(e: unknown): string {
  if (PRINTABLE_ERRORS.some((c) => e instanceof c)) {
    return (e as Error).message;
  }
  const code = errorCode(e);
  return code === undefined ? errorClassOf(e) : `${errorClassOf(e)} (${code})`;
}

@Command('authn:token-create', 'Creates an API token for a user and prints it to stdout, once')
@Argument('ownerUuid', true, 'uuid of the owning user')
@Option('-n, --name <name>', true, 'token label')
@Option('-r, --roles <roles>', false, 'roles the token may use, comma separated; omit for no role ceiling')
@Option({ flags: '-k, --kind <kind>', description: 'kind of the token', choices: [...CLI_KINDS], defaultValue: 'pat' })
@Option('-p, --profile <profile>', false, 'profile to pin the token to')
@Option('-e, --expires <expires>', false, "ISO expiry instant, in this machine's local time when it has no offset; omit for authn.token.defaultTtlDays from now")
export class CreateToken extends CliCommand {
  @Logger('authn-token')
  protected Log: Log;

  @Config('authn.token.defaultTtlDays')
  protected DefaultTtlDays: number;

  @Autoinject(TokenService)
  protected Tokens: TokenService;

  public async execute(ownerUuid: string, options: ICreateTokenOptions): Promise<void> {
    const ctx = cliContext();
    const opts: TokenCreateOptions = {
      name: options.name,
      kind: options.kind,
      expiresAt: this.expiryOf(options.expires, ctx.now),
      ...(options.roles !== undefined
        ? {
            roles: options.roles
              .split(',')
              .map((r) => r.trim())
              .filter((r) => r.length > 0),
          }
        : {}),
      ...(options.profile !== undefined ? { profile: options.profile } : {}),
    };

    const result = await this.Tokens.create({ type: 'user', id: ownerUuid }, opts, ctx).catch((e: unknown) => {
      // Without the error as its cause: the runner logs the whole error it gets.
      throw new InvalidOperation(`Token not created: ${reasonOf(e)}`);
    });
    if (!result.ok) {
      throw new InvalidArgument(`Token not created: ${result.reason}`);
    }

    // Not through the logger: its targets may be files or a remote store, and the plaintext is never logged.
    this.write(`Token ${result.token.id} created, expires ${result.token.expiresAt.toISOString()}`);
    this.write('Copy the token now, it will not be shown again:');
    this.write(result.plaintext);
    this.Log.info({ tokenId: result.token.id, userUuid: ownerUuid }, 'Token ${tokenId} created for user ${userUuid}');
  }

  protected write(line: string): void {
    process.stdout.write(`${line}\n`);
  }

  /** An empty `--expires` was meant as a date, so it is refused rather than read as absent. */
  protected expiryOf(expires: string | undefined, now: Date): Date {
    if (expires === undefined) {
      return new Date(now.getTime() + this.DefaultTtlDays * DAY_MS);
    }

    const parsed = DateTime.fromISO(expires);
    if (!parsed.isValid) {
      throw new InvalidArgument('Token not created: invalid_expiry (--expires is not an ISO instant)');
    }
    return parsed.toJSDate();
  }
}
