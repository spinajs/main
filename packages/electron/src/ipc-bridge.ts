import { Autoinject, Container, IContainer, Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { AuthzConfigError, SYSTEM, authz } from '@spinajs/authz';

/**
 * What a renderer may do in the main process. Extend it to restrict the calls. A subclass must stay synchronous, not an
 * `AsyncService`: `callSync` cannot wait for the bridge to resolve.
 */
@Injectable()
export class ElectronIpcBridge {
  @Logger('ipc')
  protected Log!: Log;

  @Autoinject(Container)
  protected Container!: IContainer;

  /** Resolves `service` by its DI name, creating it when needed, and awaits `method`. Runs as `SYSTEM`, except for `Log`. */
  public call(method: string, service: string, resolveArgs: unknown[], ...args: unknown[]): Promise<unknown> {
    const run = async () => {
      const target = await this.Container.resolve<unknown>(service, resolveArgs ?? undefined);
      const fn = this.method(target, method, service);

      try {
        return await fn(...args);
      } catch (err) {
        throw this.failed(err, method, service);
      }
    };

    // Renderer log lines read no scoped data; as SYSTEM each one would write a runAs audit entry.
    return service === 'Log' ? run() : this.asSystem(run);
  }

  /**
   * Calls `method` on an instance that is already resolved. It cannot await runAs, so it runs unattended: a scoped ORM
   * query or an authz check inside it fails closed.
   */
  public callSync(method: string, service: string, ...args: unknown[]): unknown {
    const fn = this.method(this.Container.get<unknown>(service), method, service);

    try {
      return fn(...args);
    } catch (err) {
      throw this.failed(err, method, service);
    }
  }

  private method(target: unknown, method: string, service: string): (...args: unknown[]) => unknown {
    this.Log.trace({ method, service }, 'call on __spinajsIpcBridge::call(), method: ${method}, service: ${service}');

    if (!target) {
      this.Log.error({ method, service }, 'call on __spinajsIpcBridge::call() failed, method: ${method}, no service named: ${service} exists in DI container');
      throw new Error(`call on __spinajsIpcBridge::call() failed, method: ${method}, no service named: ${service} exists in DI container`);
    }

    const fn = (target as Record<string, unknown>)[method];
    if (typeof fn !== 'function') {
      this.Log.error({ method, service }, 'call on __spinajsIpcBridge::call() failed, method: ${method}, not found in service named: ${service}');
      throw new Error(`call on __spinajsIpcBridge::call() failed, method: ${method}, not found in service named: ${service}`);
    }

    return (...args) => Reflect.apply(fn, target, args) as unknown;
  }

  private failed(err: unknown, method: string, service: string): Error {
    this.Log.error({ error: err, method, service }, 'call on __spinajsIpcBridge::call() failed, method: ${method}, on service: ${service}');
    return new Error(`call on __spinajsIpcBridge::call() failed, method: ${method}, on service: ${service}, cause: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }

  // An app that never booted authz makes authz() throw; the call then runs as is.
  private asSystem<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return authz().runAs(SYSTEM, 'electron-ipc', fn);
    } catch (err) {
      if (err instanceof AuthzConfigError) {
        return fn();
      }
      throw err;
    }
  }
}
