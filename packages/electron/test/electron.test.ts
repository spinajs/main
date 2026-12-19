import "mocha";
import { expect } from "chai";
import { DI, Singleton } from "@spinajs/di";
import { Orm } from "@spinajs/orm";
import { Log } from "@spinajs/log-common";
import { AuthzService, AuthzDomains, DefaultAuthzDomains, SYSTEM } from "@spinajs/authz";
import type { Principal } from "@spinajs/authz";
import { callOnOrmConnection, callOnOrmSchema, callService, callServiceSync } from "../src/ipc-calls.js";
// Brings the window.ipc global declaration into the type-checked program.
import type { IpcRenderer } from "../src/renderer.js";
import { ElectronRendererLogger } from "../src/electronRendererLogger.js";
import { RendererOrmDriverBridge, RendererSchemaQueryBuilder } from "../src/electronRendererOrm.js";

const runs: Array<{ principal: Principal; reason: string }> = [];

@Singleton()
class FakeAuthz extends (AuthzService as any) {
  public domain = "root";

  public runAs(principal: Principal, reason: string, fn: () => Promise<unknown>) {
    runs.push({ principal, reason });
    return fn();
  }
}

class FakeSchemaBuilder {
  public known = "tenant_a";

  public async schemaExists(schema: string) {
    return schema === this.known;
  }

  // a builder is a thenable: awaiting it would run its statement
  public dropTable() {
    return { then: () => Promise.reject(new Error("executed")) };
  }
}

@Singleton()
class FakeOrm {
  public Connections = new Map<string, unknown>([
    ["ok", { query: async (x: number) => x * 2 }],
    ["bad", { query: async () => Promise.reject(new Error("boom")) }],
    ["schemas", { schema: () => new FakeSchemaBuilder() }],
  ]);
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

describe("electron IPC calls", () => {
  before(async () => {
    DI.register(FakeLog).as(Log);
    DI.register(FakeOrm).as(Orm);
    DI.register(Greeter).as("Greeter");
    await DI.resolve(Orm);
  });

  after(() => {
    DI.unregister(FakeLog);
    DI.unregister(FakeOrm);
    DI.uncache(Orm);
    DI.uncache(Log);
    DI.uncache(FakeOrm);
    DI.uncache("Greeter");
    DI.unregister(Greeter);
  });

  beforeEach(() => {
    runs.length = 0;
  });

  describe("with an AuthzService", () => {
    before(registerAuthz);
    after(unregisterAuthz);

    it("callService runs as SYSTEM with reason electron-ipc", async () => {
      expect(await callService("hello", "Greeter", [], "x")).to.eq("hello x");
      expect(runs.length).to.eq(1);
      expect(runs[0].principal).to.equal(SYSTEM);
      expect(runs[0].reason).to.eq("electron-ipc");
    });

    it("callOnOrmConnection runs as SYSTEM with reason electron-ipc", async () => {
      expect(await callOnOrmConnection("ok", "query", 21)).to.eq(42);
      expect(runs.length).to.eq(1);
      expect(runs[0].principal).to.equal(SYSTEM);
      expect(runs[0].reason).to.eq("electron-ipc");
    });

    it("callService on Log does not call runAs (one audit entry per renderer log line otherwise)", async () => {
      await callService("info", "Log", ["renderer"], "a line");
      expect(runs.length).to.eq(0);
    });

    it("callServiceSync does not call runAs", () => {
      const event = { returnValue: undefined as unknown };
      callServiceSync(event, "hello", "Greeter", "y");
      expect(event.returnValue).to.eq("hello y");
      expect(runs.length).to.eq(0);
    });
  });

  describe("without an AuthzService", () => {
    it("callService and callOnOrmConnection still run", async () => {
      expect(await callService("hello", "Greeter", [], "z")).to.eq("hello z");
      expect(await callOnOrmConnection("ok", "query", 2)).to.eq(4);
      expect(runs.length).to.eq(0);
    });

    it("callOnOrmSchema calls an asynchronous method of the connection's schema builder", async () => {
      expect(await callOnOrmSchema("schemas", "schemaExists", "tenant_a")).to.eq(true);
      expect(await callOnOrmSchema("schemas", "schemaExists", "other")).to.eq(false);
    });

    it("callOnOrmSchema refuses a member that returns no promise, without awaiting it", async () => {
      const refused = (method: string) => callOnOrmSchema("schemas", method, "users").then(() => undefined, (err: unknown) => err);
      expect(await refused("dropTable")).to.be.instanceOf(Error).and.have.property("message").that.matches(/method: dropTable, .*not an asynchronous method/);
      expect(await refused("missing")).to.be.instanceOf(Error).and.have.property("message").that.matches(/method: missing/);
    });
  });

  describe("error paths", () => {
    it("callService throws for an unknown service", async () => {
      let err: Error | undefined;
      try {
        await callService("hello", "NoSuchService", []);
      } catch (e) {
        err = e as Error;
      }
      expect(err?.message).to.match(/no service named: NoSuchService/);
    });

    it("callService throws for an unknown method", async () => {
      let err: Error | undefined;
      try {
        await callService("missing", "Greeter", []);
      } catch (e) {
        err = e as Error;
      }
      expect(err?.message).to.match(/not found in service named: Greeter/);
    });

    it("callService throws a wrapped error when the method throws", async () => {
      let err: Error | undefined;
      try {
        await callService("fail", "Greeter", []);
      } catch (e) {
        err = e as Error;
      }
      expect(err?.message).to.match(/cause: nope/);
    });

    it("callOnOrmConnection throws for an unknown connection and for a failing call", async () => {
      let err: Error | undefined;
      try {
        await callOnOrmConnection("none", "query");
      } catch (e) {
        err = e as Error;
      }
      expect(err?.message).to.match(/connection: none/);

      err = undefined;
      try {
        await callOnOrmConnection("bad", "query");
      } catch (e) {
        err = e as Error;
      }
      expect((err?.cause as Error).message).to.eq("boom");
    });

    it("callServiceSync reports an unknown method through returnValue", () => {
      const event = { returnValue: undefined as unknown };
      callServiceSync(event, "missing", "Greeter");
      expect(event.returnValue).to.be.instanceOf(Error);
    });

    it("callServiceSync reports an unknown service through returnValue", () => {
      const event = { returnValue: undefined as unknown };
      callServiceSync(event, "hello", "NoSuchService");
      expect(event.returnValue).to.be.instanceOf(Error);
      expect((event.returnValue as Error).message).to.match(/no service named: NoSuchService/);
    });
  });
});

describe("electron renderer ORM bridge", () => {
  const calls: Array<{ connection: string; method: string; args: unknown[] }> = [];
  const answers = new Map<string, unknown>([
    ["schemaExists", true],
    ["tablesIn", new Set(["users", "orders"])],
    ["tableInfo", [{ Name: "Id" }]],
  ]);
  const ipc: IpcRenderer = {
    __spinaJsIpcBridge: {
      call: () => Promise.reject(new Error("unexpected call")),
      callSync: () => {
        throw new Error("unexpected callSync");
      },
      callOnOrmConnection: () => Promise.reject(new Error("unexpected callOnOrmConnection")),
      callOnOrmSchema: <T>(connection: string, method: string, ...args: unknown[]): Promise<T> => {
        calls.push({ connection, method, args });
        return Promise.resolve(answers.get(method) as T);
      },
    },
  };
  let bridge: RendererOrmDriverBridge;

  // node has no window; the renderer builder reads window.ipc on each call
  before(async () => {
    Object.defineProperty(globalThis, "window", { value: { ipc }, configurable: true });
    DI.register(FakeLog).as(Log);
    bridge = await DI.resolve(RendererOrmDriverBridge, [{ Name: "renderer-db", Driver: "orm-driver-renderer" }]);
  });

  after(() => {
    Reflect.deleteProperty(globalThis, "window");
    DI.unregister(FakeLog);
    DI.uncache(Log);
  });

  beforeEach(() => {
    calls.length = 0;
  });

  it("forwards schema().tableInfo() to its connection's schema builder", async () => {
    expect(await bridge.schema().tableInfo("users", "main")).to.deep.equal([{ Name: "Id" }]);
    expect(calls).to.deep.equal([{ connection: "renderer-db", method: "tableInfo", args: ["users", "main"] }]);
  });

  it("answers driver.schema() with RendererSchemaQueryBuilder", () => {
    expect(bridge.schema()).to.be.instanceOf(RendererSchemaQueryBuilder);
  });

  it("forwards schemaExists to its connection's schema builder and returns the answer", async () => {
    expect(await bridge.schema().schemaExists("tenant_a")).to.eq(true);
    expect(calls).to.deep.equal([{ connection: "renderer-db", method: "schemaExists", args: ["tenant_a"] }]);
  });

  it("forwards tablesIn to its connection's schema builder and returns the answer", async () => {
    expect([...(await bridge.schema().tablesIn("tenant_a"))]).to.deep.equal(["users", "orders"]);
    expect(calls).to.deep.equal([{ connection: "renderer-db", method: "tablesIn", args: ["tenant_a"] }]);
  });

  it("forwards tablesIn without a schema", async () => {
    await bridge.schema().tablesIn();
    expect(calls).to.deep.equal([{ connection: "renderer-db", method: "tablesIn", args: [undefined] }]);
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
});
