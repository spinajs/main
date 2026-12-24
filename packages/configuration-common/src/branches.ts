import type { Configuration } from './definitions.js';

/** The root key under which any configuration source gives values of named branches: `{ $branches: { 'region:eu': { mail: { from } } } }`. */
export const BRANCHES_KEY = '$branches';

// Lower case only: a case-insensitive store (MySQL) must not hold two spellings of one branch.
export const BRANCH_NAME_PATTERN = '^[a-z][a-z0-9_-]{0,31}:[a-z0-9_-]{1,64}$';

const BRANCH_NAME = new RegExp(BRANCH_NAME_PATTERN);

export const isBranchName = (value: unknown): value is string => typeof value === 'string' && BRANCH_NAME.test(value);

/**
 * Names the configuration branch the current unit of work reads (`region:eu`), for example from an AsyncLocalStorage
 * scope; undefined outside one. Any other name that is no branch name makes the read throw. Called on every read of a
 * branched root: keep it cheap.
 */
export abstract class ConfigurationBranchResolver {
  /** Where two active branches set the same path, the higher priority wins. */
  public abstract readonly priority: number;

  public abstract current(): string | undefined;
}

/**
 * Values of configuration branches that are not known when the configuration loads (loaded later and cached by the
 * provider). The configuration checks what `valuesOf` answers, once per returned map, so a provider answers the same map
 * until its values change.
 */
export abstract class ConfigurationBranchProvider {
  /**
   * Called once the configuration has loaded, and again after every reload. It may be called for a reload that is then
   * refused, in which case the previous configuration stays and `attach` is called again by the next load.
   */
  public abstract attach(configuration: Configuration): void;

  /** The root keys this provider may answer; read after attach. Called on no read of another root. */
  public abstract roots(): ReadonlySet<string>;

  public abstract provides(branch: string): boolean;

  /**
   * The values of `branch` by dotted path, unchecked; undefined or empty when it has none. Synchronous: throws when the
   * branch should have values that are not loaded yet (the read throws too). Must not call `Configuration.get`.
   */
  public abstract valuesOf(branch: string): ReadonlyMap<string, unknown> | undefined;
}
