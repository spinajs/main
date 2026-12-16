import { CacheScope } from '@spinajs/cache';

/** Keys of their own for every case, and no cache at all for the reads that give the expected answer. */
export class TransparencyScope extends CacheScope {
  private caseSegments: readonly string[] = [];

  private bypass = false;

  public segments(): readonly string[] | null {
    return this.bypass ? null : this.caseSegments;
  }

  public enter(caseNumber: number): void {
    this.caseSegments = ['transparency', String(caseNumber)];
  }

  public async bypassing<T>(read: () => Promise<T>): Promise<T> {
    this.bypass = true;
    try {
      return await read();
    } finally {
      this.bypass = false;
    }
  }
}
