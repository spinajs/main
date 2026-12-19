import { DI } from "@spinajs/di";
import { Orm } from "@spinajs/orm";
import { Log } from "@spinajs/log-common";
import { AuthzConfigError, SYSTEM, authz } from "@spinajs/authz";

const log = () => DI.resolve(Log, ["ipc"]);

// An app that never booted authz makes authz() throw; the call then runs as is.
function asSystem<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return authz().runAs(SYSTEM, "electron-ipc", fn);
  } catch (err) {
    if (err instanceof AuthzConfigError) {
      return fn();
    }
    throw err;
  }
}

async function ormConnectionOf(connection: string, method: string) {
  const _s = await DI.get(Orm);
  if (!_s) {
    const msg = `call on __spinajsIpcBridge::callOnOrmConnection() failed, method: ${method}`;
    const error = new Error(msg);
    log().error({ method }, "call on __spinajsIpcBridge::callOnOrmConnection() failed, method: ${method}");

    // inform render process
    throw error;
  }

  const _conn = _s.Connections.get(connection);
  if (!_conn) {
    const msg = `call on __spinajsIpcBridge::callOnOrmConnection() failed, method: ${method}, connection: ${connection}"`;
    const error = new Error(msg);
    log().error({ method, connection }, "call on __spinajsIpcBridge::callOnOrmConnection() failed, method: ${method}, connection: ${connection}");

    // inform render process
    throw error;
  }

  return _conn;
}

export function callOnOrmConnection(connection: string, method: string, ...args: any[]): Promise<any> {
  return asSystem(async () => {
    log().trace({ method }, "call on __spinajsIpcBridge::callOnOrmConnection(), method: ${method}");

    const _conn = await ormConnectionOf(connection, method);

    return (_conn as any)
      [method](...args)
      .then((result: any) => {
        return result;
      })
      .catch((err: unknown) => {
        const msg = `call on __spinajsIpcBridge::callOnOrmConnection() failed, method: ${method}, connection: ${connection}`;
        const error = new Error(msg, {
          cause: err,
        });
        log().error({ method, connection }, "call on __spinajsIpcBridge::callOnOrmConnection() failed, method: ${method}, connection: ${connection}");

        // inform render process
        throw error;
      });
  });
}

/** Calls `connection.schema()[method](...args)`; only a method that returns a promise. */
export function callOnOrmSchema(connection: string, method: string, ...args: unknown[]): Promise<unknown> {
  return asSystem(async () => {
    log().trace({ method }, "call on __spinajsIpcBridge::callOnOrmSchema(), method: ${method}");

    const conn = await ormConnectionOf(connection, method);
    const failed = (reason: string, cause?: unknown) => {
      log().error({ method, connection }, "call on __spinajsIpcBridge::callOnOrmSchema() failed");
      return new Error(`call on __spinajsIpcBridge::callOnOrmSchema() failed, method: ${method}, connection: ${connection}${reason}`, { cause });
    };

    const builder: unknown = conn.schema();
    const fn: unknown = builder !== null && typeof builder === "object" ? Reflect.get(builder, method) : undefined;
    const result: unknown = typeof fn === "function" ? Reflect.apply(fn, builder, args) : undefined;
    // a builder is a thenable, not a Promise: awaiting one here would run a statement the renderer only named
    if (!(result instanceof Promise)) {
      throw failed(`: ${method} is not an asynchronous method of the schema builder`);
    }

    const answer: Promise<unknown> = result;
    return answer.catch((err: unknown) => {
      throw failed("", err);
    });
  });
}

export function callService(method: string, service: string, resolveArgs: any[], ...args: any[]): Promise<any> {
  // Renderer log lines read no scoped data; as SYSTEM each one would write a runAs audit entry.
  const run = service === "Log" ? <T>(fn: () => Promise<T>) => fn() : asSystem;
  return run(async () => {
    log().trace({ method, service }, "call on __spinajsIpcBridge::call(), method: ${method}, service: ${service}");

    const _s = await DI.resolve<any>(service, resolveArgs ?? undefined);
    if (!_s) {
      const msg = `call on __spinajsIpcBridge::call() failed, method: ${method}, no service named: ${service} exists in DI container`;
      const error = new Error(msg);
      log().error({ method, service }, "call on __spinajsIpcBridge::call() failed, method: ${method}, no service named: ${service} exists in DI container");

      // inform render process
      throw error;
    }

    if (method in _s && typeof _s[method] === "function") {
      try {
        return await _s[method](...args);
      } catch (err) {
        const msg = `call on __spinajsIpcBridge::call() failed, method: ${method}, on service: ${service}, cause: ${err instanceof Error ? err.message : String(err)}`;
        log().error({ error: err, method, service }, "call on __spinajsIpcBridge::call() failed, method: ${method}, on service: ${service}");

        throw new Error(msg, {
          cause: err,
        });
      }
    } else {
      const msg = `call on __spinajsIpcBridge::call() failed, method: ${method}, not found in service named: ${service}`;
      log().error({ method, service }, "call on __spinajsIpcBridge::call() failed, method: ${method}, not found in service named: ${service}");

      throw new Error(msg);
    }
  });
}

// Answers through event.returnValue, so it cannot await runAs: it runs unattended,
// and a scoped ORM query or an authz check inside it fails closed.
export function callServiceSync(event: { returnValue: unknown }, method: string, service: string, ...args: any[]): void {
  log().trace({ method, service }, "call on __spinajsIpcBridge::callSync(), method: ${method}, service: ${service}");

  const _s = DI.get<any>(service);
  if (!_s) {
    const msg = `call on __spinajsIpcBridge::call() failed, method: ${method}, no service named: ${service} exists in DI container`;
    log().error({ method, service }, "call on __spinajsIpcBridge::call() failed, method: ${method}, no service named: ${service} exists in DI container");

    // we return error, in render process preload we check & throw
    event.returnValue = new Error(msg);
    return;
  }

  if (method in _s && typeof _s[method] === "function") {
    try {
      event.returnValue = _s[method](...args);
    } catch (err) {
      const msg = `call on __spinajsIpcBridge::call() failed, method: ${method}, no service named: ${service}, cause: ${err instanceof Error ? err.message : String(err)}`;
      log().error({ error: err, method, service }, "call on __spinajsIpcBridge::call() failed, method: ${method}, no service named: ${service}");

      // we return error, in render process preload we check & throw
      event.returnValue = new Error(msg);
    }
  } else {
    const msg = `call on __spinajsIpcBridge::call() failed, method: ${method}, not found in service named: ${service}`;
    log().error({ method, service }, "call on __spinajsIpcBridge::call() failed, method: ${method}, not found in service named: ${service}");

    // we return error, in render process preload we check & throw
    event.returnValue = new Error(msg);
  }
}
