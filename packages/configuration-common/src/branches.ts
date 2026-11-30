/** The root key under which any configuration source gives values of named branches: `{ $branches: { 'region:eu': { mail: { from } } } }`. */
export const BRANCHES_KEY = '$branches';

// Lower case only: a case-insensitive store (MySQL) must not hold two spellings of one branch.
export const BRANCH_NAME_PATTERN = '^[a-z][a-z0-9_-]{0,31}:[a-z0-9_-]{1,64}$';

const BRANCH_NAME = new RegExp(BRANCH_NAME_PATTERN);

export const isBranchName = (value: unknown): value is string => typeof value === 'string' && BRANCH_NAME.test(value);

/**
 * Names the configuration branch the current unit of work reads (`region:eu`), for example from an AsyncLocalStorage
 * scope; undefined outside one. Called on every read of a branched root: keep it cheap.
 */
export abstract class ConfigurationBranchResolver {
  /** Where two active branches set the same path, the higher priority wins. */
  public abstract readonly priority: number;

  public abstract current(): string | undefined;
}
