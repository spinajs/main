import "mocha";
import { expect } from "chai";
import { DI, Singleton } from "@spinajs/di";
import { Log } from "@spinajs/log-common";
import { AuthzService, AuthzDomains, DefaultAuthzDomains, SYSTEM } from "@spinajs/authz";
import type { Principal } from "@spinajs/authz";
import { ElectronIpcBridge } from "../src/ipc-bridge.js";
import { exposeIpcBridge } from "../src/ipc.js";
// Brings the window.ipc global declaration into the type-checked program.
import type {} from "../src/renderer.js";
import { ElectronRendererLogger } from "../src/electronRendererLogger.js";

const runs: Array<{ principal: Principal; reason: string }> = [];

@Singleton()
class FakeAuthz extends (AuthzService as any) {
  public domain = "root";

  public runAs(principal: Principal, reason: string, fn: () => Promise<unknown>) {
    runs.push({ principal, reason });
    return fn();
  }
}

class FakeLog extends (Log as any) {
  public trace() {}
  public error() {}
  public info() {}
  public addVariable() {}
}

class Greeter {
  public hello(name: string) {
    return `hello ${name}`;
  }

  public fail() {
    throw new Error("nope");
  }

  public failWithCause() {
    throw new Error("nope", { cause: { retry: () => 1 } });
  }

  public later() {
    return Promise.resolve("later");
  }
}

class GreeterOnlyBridge extends ElectronIpcBridge {
  public override callSync(method: string, service: string, ...args: unknown[]) {
    if (service !== "Greeter") {
      throw new Error(`${service} is not for this window`);
    }
    return super.callSync(method, service, ...args);
  }
}

class BrokenBridge extends ElectronIpcBridge {
  constructor() {
    super();
    throw new Error("broken");
  }
}

const bridge = () => DI.resolve(ElectronIpcBridge);

/** The channels on a fake ipcMain, with a `returnValue` that takes only what the structured clone takes, as in Electron. */
function channels() {
  type Handler = (event: unknown, ...args: unknown[]) => unknown;
  const handlers = new Map<string, Handler>();
  const add = (channel: string, handler: Handler) => handlers.set(channel, handler);
  exposeIpcBridge({ handle: add, on: add } as unknown as Parameters<typeof exposeIpcBridge>[0]);

  return {
    call: (...args: unknown[]) => handlers.get("__spinajsIpcBridge:call")!({}, ...args),
    callSync: (...args: unknown[]) => {
      let answer: unknown;
      const event = {
        set returnValue(value: unknown) {
          answer = structuredClone(value);
        },
      };
      handlers.get("__spinajsIpcBridge:callSync")!(event, ...args);
      return answer;
    },
  };
}

async function registerAuthz() {
  DI.register(FakeAuthz).as(AuthzService);
  const fake = (await DI.resolve(AuthzService)) as unknown as AuthzService;
  const domains = (await DI.resolve(AuthzDomains)) as DefaultAuthzDomains;
  domains.enter(DI.RootContainer, fake);
  domains.attach("root", fake);
}

function unregisterAuthz() {
  DI.uncache(DefaultAuthzDomains);
  DI.uncache(AuthzDomains);
  DI.uncache(FakeAuthz);
  DI.uncache(AuthzService);
  DI.unregister(FakeAuthz);
}

describe("electron IPC calls without a log package", () => {
  before(() => DI.register(Greeter).as("Greeter"));

  after(() => {
    DI.uncache("Greeter");
    DI.unregister(Greeter);
  });

  it("answers both channels", async () => {
    const { call, callSync } = channels();
    expect(await call("hello", "Greeter", [], "x")).to.eq("hello x");
    expect(callSync("hello", "Greeter", "x")).to.eq("hello x");
    expect(callSync("missing", "Greeter")).to.be.instanceOf(Error);
  });
});

describe("electron IPC calls", () => {
  before(() => {
    DI.register(FakeLog).as(Log);
    DI.register(Greeter).as("Greeter");
    // callSync finds only an instance that exists.
    DI.resolve("Greeter");
  });

  after(() => {
    DI.unregister(FakeLog);
    DI.uncache(Log);
    DI.uncache("Greeter");
    DI.unregister(Greeter);
  });

  beforeEach(() => {
    runs.length = 0;
  });

  describe("with an AuthzService", () => {
    before(registerAuthz);
    after(unregisterAuthz);

    it("call runs as SYSTEM with reason electron-ipc", async () => {
      expect(await bridge().call("hello", "Greeter", [], "x")).to.eq("hello x");
      expect(runs.length).to.eq(1);
      expect(runs[0].principal).to.equal(SYSTEM);
      expect(runs[0].reason).to.eq("electron-ipc");
    });

    it("call on Log does not call runAs (one audit entry per renderer log line otherwise)", async () => {
      await bridge().call("info", "Log", ["renderer"], "a line");
      expect(runs.length).to.eq(0);
    });

    it("callSync does not call runAs", () => {
      expect(bridge().callSync("hello", "Greeter", "y")).to.eq("hello y");
      expect(runs.length).to.eq(0);
    });
  });

  describe("without an AuthzService", () => {
    it("call still runs", async () => {
      expect(await bridge().call("hello", "Greeter", [], "z")).to.eq("hello z");
      expect(runs.length).to.eq(0);
    });
  });

  describe("error paths", () => {
    it("call throws for an unknown service", async () => {
      let err: Error | undefined;
      try {
        await bridge().call("hello", "NoSuchService", []);
      } catch (e) {
        err = e as Error;
      }
      expect(err?.message).to.match(/no service named: NoSuchService/);
    });

    it("call throws for an unknown method", async () => {
      let err: Error | undefined;
      try {
        await bridge().call("missing", "Greeter", []);
      } catch (e) {
        err = e as Error;
      }
      expect(err?.message).to.match(/not found in service named: Greeter/);
    });

    it("call throws a wrapped error when the method throws", async () => {
      let err: Error | undefined;
      try {
        await bridge().call("fail", "Greeter", []);
      } catch (e) {
        err = e as Error;
      }
      expect(err?.message).to.match(/cause: nope/);
    });

    it("callSync throws for an unknown method", () => {
      expect(() => bridge().callSync("missing", "Greeter")).to.throw(/not found in service named: Greeter/);
    });

    it("callSync throws for an unknown service", () => {
      expect(() => bridge().callSync("hello", "NoSuchService")).to.throw(/no service named: NoSuchService/);
    });

    it("callSync names the service and the cause when the method throws", () => {
      expect(() => bridge().callSync("fail", "Greeter")).to.throw(/on service: Greeter, cause: nope/);
    });
  });

  describe("channels", () => {
    it("answers call with the result of the method", async () => {
      expect(await channels().call("hello", "Greeter", [], "x")).to.eq("hello x");
    });

    it("answers callSync with the result of the method", () => {
      expect(channels().callSync("hello", "Greeter", "x")).to.eq("hello x");
    });

    it("answers callSync with the error of a failed call", () => {
      expect(channels().callSync("fail", "Greeter")).to.be.instanceOf(Error).with.property("message").that.matches(/cause: nope/);
    });

    it("answers callSync with the text of an error only, also when its cause cannot be cloned", () => {
      const answer = channels().callSync("failWithCause", "Greeter");
      expect(answer).to.be.instanceOf(Error).with.property("message").that.matches(/cause: nope/);
      expect(answer).not.to.have.property("cause");
    });

    it("answers callSync with an error when the result cannot be cloned", () => {
      expect(channels().callSync("later", "Greeter")).to.be.instanceOf(Error).with.property("message").that.matches(/could not be cloned/);
    });

    describe("with a bridge of the application", () => {
      afterEach(() => {
        DI.uncache(ElectronIpcBridge);
        DI.uncache(GreeterOnlyBridge);
        DI.uncache(BrokenBridge);
        DI.unregister(GreeterOnlyBridge);
        DI.unregister(BrokenBridge);
      });

      it("uses the bridge registered after the channels", async () => {
        const { call, callSync } = channels();
        DI.uncache(ElectronIpcBridge);
        DI.register(GreeterOnlyBridge).as(ElectronIpcBridge);

        expect(callSync("hello", "Greeter", "x")).to.eq("hello x");
        expect(callSync("info", "Log", "x")).to.be.instanceOf(Error).with.property("message", "Log is not for this window");
        expect(await call("hello", "Greeter", [], "x")).to.eq("hello x");
      });

      it("answers callSync with an error when the bridge cannot be built", () => {
        const { callSync } = channels();
        DI.uncache(ElectronIpcBridge);
        DI.register(BrokenBridge).as(ElectronIpcBridge);

        expect(callSync("hello", "Greeter", "x")).to.be.instanceOf(Error);
      });
    });
  });
});

describe("electron renderer logger", () => {
  after(() => {
    Log.Loggers.delete("renderer-a");
    Log.Loggers.delete("renderer-b");
  });

  it("gives each name its own logger and registers it in Log.Loggers", async () => {
    const a = await DI.resolve(ElectronRendererLogger, ["renderer-a"]);
    const b = await DI.resolve(ElectronRendererLogger, ["renderer-b"]);
    expect(a.Name).to.eq("renderer-a");
    expect(b.Name).to.eq("renderer-b");
    expect(Log.Loggers.get("renderer-a")).to.equal(a);
  });

  describe("with a bridge in the window", () => {
    const calls: unknown[][] = [];
    const warnings: unknown[][] = [];
    const warn = console.warn;
    let answer: () => Promise<unknown>;

    before(() => {
      console.warn = (...args: unknown[]) => warnings.push(args);
      (globalThis as { window?: unknown }).window = {
        ipc: {
          __spinaJsIpcBridge: {
            call: (...args: unknown[]) => {
              calls.push(args);
              return answer();
            },
          },
        },
      };
    });

    after(() => {
      console.warn = warn;
      delete (globalThis as { window?: unknown }).window;
    });

    beforeEach(() => {
      calls.length = 0;
      warnings.length = 0;
    });

    for (const level of ["trace", "debug", "info", "warn", "error", "fatal", "security", "success"] as const) {
      it(`sends ${level} to the logger of the same name`, () => {
        answer = () => Promise.resolve();
        DI.resolve(ElectronRendererLogger, ["renderer-a"])[level]({ id: 1 }, "a line");
        expect(calls).to.deep.eq([[level, "Log", ["renderer-a"], { id: 1 }, "a line"]]);
      });
    }

    it("reports a line that does not reach the main process in the console", async () => {
      const lost = new Error("An object could not be cloned.");
      answer = () => Promise.reject(lost);
      DI.resolve(ElectronRendererLogger, ["renderer-a"]).info({ id: 1 }, "a line");
      await new Promise((resolve) => setImmediate(resolve));
      expect(warnings).to.deep.eq([["log line lost", lost]]);
    });

    it("does not throw into the caller when the preload refuses the call or is missing", () => {
      const refused = new Error("IPC call Log.info() is not allowed from this window");
      answer = () => {
        throw refused;
      };
      const logger = DI.resolve(ElectronRendererLogger, ["renderer-a"]);
      logger.info("a line");
      expect(warnings).to.deep.eq([["log line lost", refused]]);

      delete (globalThis as unknown as { window: { ipc?: unknown } }).window.ipc;
      logger.info("a line");
      expect(warnings).to.have.length(2);
    });
  });
});
