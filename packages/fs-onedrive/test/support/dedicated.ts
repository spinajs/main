import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fs, fsWrapper, getFs } from '@spinajs/fs';

interface IDedicatedProbeOptions {
  name: string;
  provider: string;
  /** The provider every action goes to, as for a tenant with a dedicated provider of fsTenant. */
  dedicated: string;
}

/** Reports `provider` as its backend and sends every action to `dedicated`, as fsTenant does for such a tenant. */
@Injectable('fs')
@PerInstanceCheck()
export class fsDedicatedProbe extends fsWrapper<IDedicatedProbeOptions> {
  protected Shared?: fs;

  public override get Backend(): fs | undefined {
    return this.Shared;
  }

  public override async resolve(): Promise<void> {
    await super.resolve();
    this.Shared = this.Provider;
    this.Provider = getFs(this.Options.dedicated);
  }
}
