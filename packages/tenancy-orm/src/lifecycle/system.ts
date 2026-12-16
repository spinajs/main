import { DI, Injectable } from '@spinajs/di';

/** Runs the steps that read or write every row of a tenant (export, delete) with the rights of a system task. */
export abstract class TenantSystemScope {
  public abstract run<T>(fn: () => Promise<T>): Promise<T>;
}

/** Without authz there are no rights to take: the steps run as they are. */
@Injectable(TenantSystemScope)
export class AmbientTenantSystemScope extends TenantSystemScope {
  public run<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }
}

export async function withSystemScope<T>(fn: () => Promise<T>): Promise<T> {
  return (await DI.resolve(TenantSystemScope)).run(fn);
}
