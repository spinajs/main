import { CliCommand, IArgument, ICommand, IOption } from './interfaces.js';
import { META_ARGUMENT, META_COMMAND, META_OPTION } from './decorators.js';
import { CLI_ARGV_PROVIDER } from './tokens.js';
import { AsyncService, Autoinject, Class, ClassInfo, DI, isToken, Token } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { Configuration, pendingPackageConfigDirs } from '@spinajs/configuration';
import { Command, Option, Argument, CommandOptions, InvalidArgumentError } from 'commander';
import { ListFromFiles, SCAN_GLOB } from '@spinajs/reflection';
import { createRequire } from 'module';
import { stripFrameworkOptions } from './argv.js';
import { resolveCliLog } from './cliLog.js';
import { CliCommandHook, optionsOf, runCliHooks } from './hooks.js';

export * from './interfaces.js';
export * from './decorators.js';
export * from './commander.js';
export * from './tokens.js';
export * from './hooks.js';
export { SystemTask, systemTaskOf } from '@spinajs/util';

/**
 * Best-effort lookup of this package version for `--version`.
 * Anchored at cwd so the version is the one the app installed.
 */
function resolveCliVersion(): string {
  try {
    const require = createRequire(`${process.cwd()}/`);
    return (require('@spinajs/cli/package.json') as { version: string }).version;
  } catch {
    return '0.0.0';
  }
}

/**
 * commander's `choices()` replaces any parser set before it, so validate the
 * choice here and then run the parser.
 */
function parseWithChoices(choices: string[], parser: (value: string, previous: any) => unknown) {
  return (value: string, previous: unknown) => {
    if (!choices.includes(value)) {
      throw new InvalidArgumentError(`Allowed choices are ${choices.join(', ')}.`);
    }
    return parser(value, previous);
  };
}

/**
 * The `@Command` classes of a listing, each once: a scan also lists helpers, undecorated bases and barrel re-exports.
 * Of a class listed twice, the entry under the class's own name wins, as the manifest names it, whichever file globs first.
 */
function commandClasses(listed: Array<ClassInfo<CliCommand>>): Array<ClassInfo<CliCommand>> {
  const byType = new Map<unknown, ClassInfo<CliCommand>>();
  for (const entry of listed) {
    const type: unknown = entry.type;
    if (typeof type !== 'function' || Reflect.getMetadata(META_COMMAND, type) === undefined) continue;
    const kept = byType.get(type);
    if (kept === undefined || (kept.name !== type.name && entry.name === type.name)) byType.set(type, entry);
  }
  return [...byType.values()];
}

export class Cli extends AsyncService {
  private log?: Log;

  /** Outside an application no command loads @spinajs/log, and `@Logger` would resolve the abstract class. */
  protected get Log(): Log {
    return (this.log ??= resolveCliLog());
  }

  @Autoinject()
  protected Configuration!: Configuration;

  /**
   * Commands are only LISTED here, never instantiated up front. Instantiation
   * is deferred until a command is actually invoked: constructing a command may
   * have heavy side effects ( eg. `@Autoinject() Orm` opening a database
   * connection ), and eager resolution would make every CLI run — including
   * ones that don't need those services, like cache generation during a docker
   * image build — fail when a dependency is unavailable.
   */
  @ListFromFiles(SCAN_GLOB, 'system.dirs.cli')
  protected Listed!: Promise<Array<ClassInfo<CliCommand>>>;

  /** The `@Command` classes of `Listed`, each once, in the order they were listed. */
  public get Commands(): Promise<Array<ClassInfo<CliCommand>>> {
    return this.Listed.then(commandClasses);
  }

  /**
   * Soft, optional i18n of help text. `@spinajs/intl` installs a global `__`
   * translator when present and configured; when it isn't, this is a no-op so
   * the package carries no hard dependency on intl.
   */
  protected translate(text?: string): string {
    if (!text) {
      return text ?? '';
    }
    const g = globalThis as { __?: (t: string) => string };
    if (typeof g.__ !== 'function') {
      return text;
    }
    // `@spinajs/intl` installs the global at module import, but it throws until
    // the Intl service is actually resolved — treat that as "not configured".
    try {
      return g.__(text);
    } catch {
      return text;
    }
  }

  public async resolve(): Promise<void> {

    await super.resolve();

    const listed = await this.Listed;
    // The listing imported every command file, and one of them may be the first to import a package with a config dir.
    if (pendingPackageConfigDirs().length > 0) await this.Configuration.load();
    const commands = commandClasses(listed);
    const hooks = await this.commandHooks();
    if (commands.length === 0) {
      // still build the program so --version / --help keep working.
      this.Log.warn('No registered commands found !');
    }

    // route commander's error output (and after-error help) through the
    // framework logger; normal help/version still go to stdout via writeOut.
    const writeErr = (str: string) => {
      const msg = str.trim();
      if (!msg) {
        return;
      }
      // Without @spinajs/log this is the buffering proxy, and the exit that follows drops what it holds.
      if (DI.check(Log)) {
        this.Log.error(msg);
      } else {
        process.stderr.write(`${msg}\n`);
      }
    };

    const program = new Command();
    program.name('spinajs').description('SpinaJS command line interface').version(resolveCliVersion());
    program.configureOutput({ writeErr });
    program.showSuggestionAfterError(true);
    const globals = hooks.flatMap((hook) => hook.options().map((o) => this.option(o)));
    globals.forEach((o) => program.addOption(o));

    // first pass: build each command in isolation, remembering its parent (if any)
    // so the command tree can be assembled afterwards regardless of iteration order.
    const built: Array<{ name: string; command: Command; parent?: string; opts?: CommandOptions }> = [];

    // lazy, memoized command instances — resolved at most once, and only when
    // the command ( or a parent on its dispatch path ) is actually invoked.
    const lazyInstances = new Map<Command, () => Promise<CliCommand>>();

    const warned = new Set<unknown>();
    for (const entry of listed) {
      const type: unknown = entry.type;
      if (typeof type !== 'function' || !(type.prototype instanceof CliCommand) || commands.some((c) => c.type === type) || warned.has(type)) continue;
      warned.add(type);
      this.Log.warn({ command: entry.name }, 'Command ${command} is not marked as command. Use decorators to add description to command');
    }

    for (const cmd of commands) {
      const cMeta = Reflect.getMetadata(META_COMMAND, cmd.type) as ICommand;

      this.Log.info({ command: cmd.name }, 'Found command ${command}');

      const oMeta = Reflect.getMetadata(META_OPTION, cmd.type) as IOption[];
      const aMeta = Reflect.getMetadata(META_ARGUMENT, cmd.type) as IArgument[];

      const [, name, args] = /([^ ]+) *(.*)/.exec(cMeta.nameAndArgs) ?? [];
      const c = new Command(name);
      if (args) c.arguments(args);
      c.description(this.translate(cMeta.description));

      // exitOverride / output config / suggestions are not inherited by
      // subcommands added via addCommand, so set them here too — otherwise
      // per-command errors (eg. a missing required option) would call
      // process.exit and bypass our handling.
      c.exitOverride();
      c.configureOutput({ writeErr });
      c.showSuggestionAfterError(true);

      if (cMeta.summary) c.summary(this.translate(cMeta.summary));
      if (cMeta.usage) c.usage(cMeta.usage);
      if (cMeta.aliases?.length) c.aliases(cMeta.aliases);
      if (cMeta.allowUnknownOption) c.allowUnknownOption(true);
      if (cMeta.allowExcessArguments !== undefined) c.allowExcessArguments(cMeta.allowExcessArguments);
      if (cMeta.passThroughOptions) c.passThroughOptions(true);
      if (cMeta.enablePositionalOptions) c.enablePositionalOptions(true);
      if (cMeta.configureHelp) c.configureHelp(cMeta.configureHelp);
      cMeta.helpText?.forEach((h) => c.addHelpText(h.position, this.translate(h.text)));

      oMeta?.forEach((o) => c.addOption(this.option(o)));

      aMeta?.forEach((a) => {
        // commander syntax: <name> = required, [name] = optional, trailing ... = variadic.
        // honor the @Argument required/variadic flags unless the name already
        // carries explicit brackets.
        let name: string;
        if (/^[<[].*[>\]]$/.test(a.name)) {
          name = a.name;
        } else {
          const inner = a.variadic ? `${a.name}...` : a.name;
          name = a.required ? `<${inner}>` : `[${inner}]`;
        }

        const arg = new Argument(name, this.translate(a.description));

        if (a.choices) arg.choices(a.choices);
        if (a.parser) {
          const parser = a.choices ? parseWithChoices(a.choices, a.parser) : a.parser;
          arg.argParser(parser as (value: string, previous: unknown) => unknown);
        }
        if (a.defaultValue !== undefined) arg.default(a.defaultValue);

        c.addArgument(arg);
      });

      let instance: Promise<CliCommand> | null = null;
      const getInstance = () => {
        if (!instance) {
          instance = this.resolveCommand(cmd.type, cMeta.dependencies ?? []).catch((err: Error) => {
            this.Log.error({ error: err, command: cmd.name, file: cmd.file }, 'Cannot resolve command ${command} ( ${file} )');
            throw err;
          });
        }
        return instance;
      };
      lazyInstances.set(c, getInstance);

      // lifecycle hooks — always registered, default to no-op on the base class.
      // the instance is resolved lazily; for the invoked command `onCreation`
      // already resolved it in the parent's preSubcommand hook, so these await
      // the memoized promise instead of resolving again.
      c.hook('preAction', async (thisCommand, actionCommand) => (await getInstance()).onPreAction(thisCommand, actionCommand));
      c.hook('postAction', async (thisCommand, actionCommand) => (await getInstance()).onPostAction(thisCommand, actionCommand));

      c.action(async (...args) => {
        const command = await getInstance();
        // A command's own option of a hook option's name never takes the program's place, not even by its default.
        const options = { ...optionsOf(c), ...Object.fromEntries(globals.map((o) => [o.attributeName(), program.getOptionValue(o.attributeName())])) };
        await runCliHooks(hooks, { name, options }, () => command.execute(...args));
      });

      built.push({ name, command: c, parent: cMeta.parent, opts: cMeta.opts });
    }

    // second pass: assemble the command tree. children attach to their parent's
    // command object; everything else is registered at the top level.
    const byName = new Map(built.map((b) => [b.name, b.command]));
    for (const b of built) {
      if (b.parent) {
        const parent = byName.get(b.parent);
        if (parent) {
          parent.addCommand(b.command, b.opts);
          continue;
        }
        this.Log.warn({ parent: b.parent, command: b.name }, 'Parent command ${parent} for ${command} not found; registering at top level');
      }
      program.addCommand(b.command, b.opts);
    }

    // `onCreation` may customize a command ( extra options, help text ) and so
    // must run before that command parses its arguments. commander's
    // preSubcommand hook fires after the subcommand is selected but before it
    // parses — resolve the instance there, only for commands on the actual
    // dispatch path. This is what keeps unrelated commands un-instantiated.
    const lazyOnCreation = (parent: Command) => {
      parent.hook('preSubcommand', async (_thisCommand, subcommand) => {
        const get = lazyInstances.get(subcommand);
        if (get) {
          await (await get()).onCreation(subcommand);
        }
      });
    };
    lazyOnCreation(program);
    built.forEach((b) => lazyOnCreation(b.command));

    program.exitOverride();

    // the provider is registered by the bin ( args.ts ), not by the package entry
    const argv = DI.resolve(CLI_ARGV_PROVIDER) ?? stripFrameworkOptions(process.argv);

    // Commander takes an operand of a program without subcommands as an ignored argument, so a `migrate up` run from
    // the wrong directory would exit 0 having done nothing.
    const operand = commands.length ? undefined : argv.slice(2).find((arg) => !arg.startsWith('-'));
    if (operand) {
      program.error(`error: no application found in ${process.cwd()}: '${operand}' is not a command here. Run spinajs from the application directory.`);
    }

    program.showHelpAfterError();

    // nothing but `node script` → show help rather than silently doing nothing
    if (argv.slice(2).length === 0) {
      program.outputHelp();
      return;
    }

    try {
      await program.parseAsync(argv);
    } catch (err) {
      // commander throws under exitOverride. --help / --version use exitCode 0
      // (output already written) → clean exit. anything else is a real error;
      // commander already routed its message through configureOutput → the
      // framework logger, so just propagate to the bin entry's catch, which
      // sets a non-zero exit code.
      if ((err as { exitCode?: number }).exitCode === 0) {
        return;
      }
      throw err;
    }
  }

  /** One after another: a later dependency may need an earlier one started. */
  protected async resolveCommand(type: Class<CliCommand>, dependencies: ReadonlyArray<Class<unknown> | Token<unknown>>): Promise<CliCommand> {
    for (const dependency of dependencies) {
      await (isToken(dependency) ? DI.resolve(dependency) : DI.resolve(dependency));
    }
    return DI.resolve(type);
  }

  /** Resolved once per run, before the program is built, because hooks add options to it. */
  protected async commandHooks(): Promise<CliCommandHook[]> {
    const registered: CliCommandHook[] = (await DI.resolve(Array.ofType(CliCommandHook))) ?? [];
    return [...registered].sort((a, b) => a.order - b.order);
  }

  protected option(o: IOption): Option {
    const opt = new Option(o.flags, this.translate(o.description));

    if (o.choices) opt.choices(o.choices);
    if (o.parser) {
      const parser = o.choices ? parseWithChoices(o.choices, o.parser) : o.parser;
      opt.argParser(parser as (value: string, previous: unknown) => unknown);
    }
    if (o.env) opt.env(o.env);
    if (o.conflicts) opt.conflicts(o.conflicts);
    if (o.implies) opt.implies(o.implies);
    if (o.preset !== undefined) opt.preset(o.preset);

    // an explicit default wins; otherwise fall back to a configuration value.
    const cfgDefault = o.configKey !== undefined ? this.Configuration.get<unknown>(o.configKey) : undefined;
    const defaultValue = o.defaultValue !== undefined ? o.defaultValue : cfgDefault;

    if (o.required) {
      opt.makeOptionMandatory(true);
      // a required option can't meaningfully carry a default — the default
      // would satisfy the requirement and make it optional. drop it.
      if (defaultValue !== undefined) {
        this.Log.warn({ flags: o.flags }, 'Option ${flags} is required; ignoring its default value');
      }
    } else if (defaultValue !== undefined) {
      opt.default(defaultValue);
    }

    return opt;
  }
}
