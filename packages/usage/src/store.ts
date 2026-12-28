import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export interface UsageState {
  machineId?: string;
  /** Salts the path fallback of the project id; never sent, so the id cannot be checked against guessed paths. */
  pathSalt?: string;
  noticeShown?: boolean;
  /** Hand-edited: null, objects and arrays disable; scalars follow truthy(). */
  disabled?: unknown;
  lastSent?: Record<string, string>;
}

export function defaultStoreDir(env: Record<string, string | undefined>, platform: string, home: string): string {
  if (platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'spinajs');
  const xdg = env.XDG_CONFIG_HOME;
  return join(xdg !== undefined && isAbsolute(xdg) ? xdg : join(home, '.config'), 'spinajs');
}

export class UsageStore {
  public readonly file: string;

  constructor(private readonly dir: string) {
    this.file = join(dir, 'usage.json');
  }

  /** `{}` when there is no file; undefined when a file exists but cannot be used, so a broken opt-out fails closed. */
  public async read(): Promise<UsageState | undefined> {
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8')) as unknown;
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
    } catch (error) {
      // A path below a regular file: Linux answers ENOTDIR where Windows answers ENOENT.
      const code = (error as NodeJS.ErrnoException).code;
      return code === 'ENOENT' || code === 'ENOTDIR' ? {} : undefined;
    }
  }

  public async write(state: UsageState): Promise<boolean> {
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(this.file, JSON.stringify(state, null, 2));
      return true;
    } catch {
      return false;
    }
  }
}
