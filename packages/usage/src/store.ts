import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface UsageState {
  machineId?: string;
  noticeShown?: boolean;
  disabled?: boolean;
  lastSent?: Record<string, string>;
}

export function defaultStoreDir(env: Record<string, string | undefined>, platform: string, home: string): string {
  if (platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'spinajs');
  return join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'spinajs');
}

export class UsageStore {
  public readonly file: string;

  constructor(private readonly dir: string) {
    this.file = join(dir, 'usage.json');
  }

  public async read(): Promise<UsageState> {
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8')) as unknown;
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      return {};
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
