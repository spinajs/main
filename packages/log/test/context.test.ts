import "mocha";
import { expect } from "chai";
import { AsyncLocalStorage } from "node:async_hooks";
import { DI } from "@spinajs/di";
import { Configuration, FrameworkConfiguration } from "@spinajs/configuration";
import { join, normalize, resolve } from "path";
import { Log } from "../src/index.js";
import { LogContext, scalarContext } from "../src/context.js";
import { setLogContextProvider } from "@spinajs/log-common";
import { MemoryTarget } from "../src/targets/MemoryTarget.js";

function dir(path: string) {
  return resolve(normalize(join(process.cwd(), "test", path)));
}

// single Memory sink capturing every level so we can read entry Variables back.
class ContextConfiguration extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      system: {
        dirs: {
          schemas: [dir("./../src/schemas")],
        },
      },
      logger: {
        targets: [
          {
            name: "Memory",
            type: "MemoryTarget",
          },
        ],
        rules: [{ name: "*", level: "trace", target: "Memory" }],
      },
    };
  }
}

function sink(): MemoryTarget {
  return DI.resolve(MemoryTarget, [{ name: "Memory", type: "MemoryTarget" }]);
}

describe("LogContext ambient async context", () => {
  before(async () => {
    DI.clearCache();
    DI.register(ContextConfiguration).as(Configuration);
    await DI.resolve(Configuration);

    // the LogBotstrapper is not run in this isolated suite, so wire the seam
    // ourselves exactly as bootstrap.ts does.
    setLogContextProvider(() => scalarContext(LogContext.active()));
  });

  beforeEach(async () => {
    await Log.clearLoggers();
    sink().clear();
  });

  // ---- Step 0: shared-singleton proof kept as a regression test ------------
  it("resolves AsyncLocalStorage as a shared singleton with a cross-visible store", () => {
    const a = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<any>;
    const b = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<any>;

    expect(a).to.equal(b);
    expect(a.run({ x: 1 }, () => b.getStore())).to.deep.equal({ x: 1 });
  });

  it("with(...) injects ambient fields into log entries; outside has none", async () => {
    const log = DI.resolve(Log, ["ctx-with"]);

    LogContext.with({ requestId: "abc" }, () => {
      log.info("inside");
    });
    log.info("outside");

    const records = sink().getRecords();
    expect(records.length).to.eq(2);
    expect(records[0].Variables.requestId).to.eq("abc");
    expect(records[1].Variables.requestId).to.be.undefined;
  });

  it("nests: with({a:1}, with({b:2}, active())) => { a:1, b:2 }", () => {
    const nested = LogContext.with({ a: 1 }, () => LogContext.with({ b: 2 }, () => LogContext.active()));
    expect(nested).to.deep.eq({ a: 1, b: 2 });
  });

  it("context survives an await", async () => {
    const seen = await LogContext.with({ requestId: "r" }, async () => {
      await Promise.resolve();
      return LogContext.active().requestId;
    });
    expect(seen).to.eq("r");
  });

  it("bind captures the store and re-attaches it when invoked outside with()", () => {
    let bound: () => string | undefined = () => undefined;

    LogContext.with({ requestId: "bound-req" }, () => {
      bound = LogContext.bind(() => LogContext.active().requestId as string | undefined);
    });

    // invoked with no active context - must still see the captured store
    expect(LogContext.active().requestId).to.be.undefined;
    expect(bound()).to.eq("bound-req");
  });

  it("bind also carries the store into a detached callback that logs", (done) => {
    const log = DI.resolve(Log, ["ctx-bind-log"]);

    let cb: () => void = () => undefined;
    LogContext.with({ requestId: "cb-req" }, () => {
      cb = LogContext.bind(() => {
        log.info("from detached callback");
      });
    });

    setTimeout(() => {
      cb();
      const records = sink().getRecords();
      expect(records.length).to.eq(1);
      expect(records[0].Variables.requestId).to.eq("cb-req");
      done();
    }, 0);
  });

  // ---- http-reuse proof: no import of @spinajs/http --------------------------
  it("http-reuse: als.run(store) from the shared DI singleton feeds logs", () => {
    const log = DI.resolve(Log, ["ctx-http"]);
    const als = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;

    als.run({ requestId: "http-req" }, () => {
      log.info("x");
    });

    const records = sink().getRecords();
    expect(records.length).to.eq(1);
    expect(records[0].Variables.requestId).to.eq("http-req");
  });

  it("set() late-binds a value onto the active store", () => {
    const captured = LogContext.with({ requestId: "s1" }, () => {
      LogContext.set("realIp", "1.2.3.4");
      return LogContext.active();
    });
    expect(captured).to.deep.eq({ requestId: "s1", realIp: "1.2.3.4" });
  });

  // ---- precedence: explicit vars beat ambient context -----------------------
  it("explicit per-call variables override ambient context", () => {
    const log = DI.resolve(Log, ["ctx-precedence"]);

    LogContext.with({ requestId: "ambient" }, () => {
      log.info({ requestId: "explicit" }, "m");
    });

    const records = sink().getRecords();
    expect(records.length).to.eq(1);
    expect(records[0].Variables.requestId).to.eq("explicit");
  });

  // ---- scalar projection: only primitive scalars reach log entries ----------
  it("projects only scalar ambient fields into log entries; drops Date/array/object", () => {
    const log = DI.resolve(Log, ["ctx-scalar"]);

    LogContext.with({ requestId: "r", count: 3, ok: true, when: new Date(), tags: ["a"], obj: { x: 1 } }, () => {
      log.info("m");
    });

    const records = sink().getRecords();
    expect(records.length).to.eq(1);
    const vars = records[0].Variables;
    expect(vars.requestId).to.eq("r");
    expect(vars.count).to.eq(3);
    expect(vars.ok).to.eq(true);
    expect(vars).to.not.have.property("when");
    expect(vars).to.not.have.property("tags");
    expect(vars).to.not.have.property("obj");
  });

  it("preserves a non-http scalar ( jobId ) — not an http-specific allowlist", () => {
    const log = DI.resolve(Log, ["ctx-scalar-custom"]);

    LogContext.with({ jobId: "job-42" }, () => {
      log.info("m");
    });

    const records = sink().getRecords();
    expect(records.length).to.eq(1);
    expect(records[0].Variables.jobId).to.eq("job-42");
  });

  it("scalarContext filters by primitive type", () => {
    const fn = () => 1;
    const out = scalarContext({
      s: "str",
      n: 7,
      b: false,
      big: 10n,
      when: new Date(),
      arr: [1, 2],
      obj: { a: 1 },
      fn,
      nul: null,
      und: undefined,
    });
    expect(out).to.deep.eq({ s: "str", n: 7, b: false, big: 10n });
  });

  describe("acting principal", () => {
    it("projects a principal object as 'type:id'", () => {
      const out = scalarContext({ Principal: { type: "user", id: "42", authenticated: true, attributes: {} } });
      expect(out).to.deep.eq({ Principal: "user:42" });
    });

    it("accepts a finite numeric id", () => {
      expect(scalarContext({ Principal: { type: "user", id: 42 } })).to.deep.eq({ Principal: "user:42" });
    });

    it("escapes the type like principalKey", () => {
      expect(scalarContext({ Principal: { type: "a:b%c", id: "1" } })).to.deep.eq({ Principal: "a%3Ab%25c:1" });
    });

    it("escapes control characters so an id cannot forge a log line", () => {
      expect(scalarContext({ Principal: { type: "user", id: "1\nFAKE line\r\u0000" } })).to.deep.eq({ Principal: "user:1\\u000aFAKE line\\u000d\\u0000" });
    });

    it("drops a malformed principal", () => {
      for (const bad of [{}, { type: "user" }, { id: "1" }, { type: 1, id: "1" }, { type: "user", id: NaN }, { type: "user", id: {} }, ["user", "1"], null]) {
        expect(scalarContext({ Principal: bad })).to.deep.eq({});
      }
    });

    it("keeps a scalar Principal as is and drops other objects", () => {
      expect(scalarContext({ Principal: "x", Other: { type: "user", id: "1" } })).to.deep.eq({ Principal: "x" });
    });

    it("puts the principal on a log line written inside LogContext.with", () => {
      const log = DI.resolve(Log, ["ctx-principal"]);

      LogContext.with({ Principal: { type: "user", id: "42", authenticated: true, attributes: {} } }, () => {
        log.info("m");
      });

      const records = sink().getRecords();
      expect(records.length).to.eq(1);
      expect(records[0].Variables.Principal).to.eq("user:42");
    });
  });

  describe("tenant scope", () => {
    it("projects a tenant scope as the tenant id", () => {
      expect(scalarContext({ Tenant: { kind: "tenant", tenant: { id: "acme" } } })).to.deep.eq({ Tenant: "acme" });
    });

    it("projects the cross-tenant scope as *", () => {
      expect(scalarContext({ Tenant: { kind: "all", reason: "nightly billing" } })).to.deep.eq({ Tenant: "*" });
    });

    it("escapes control characters of an id it did not validate", () => {
      expect(scalarContext({ Tenant: { kind: "tenant", tenant: { id: "a\nb" } } })).to.deep.eq({ Tenant: "a\\u000ab" });
    });

    it("drops a malformed scope and leaves a store without the key as it was", () => {
      for (const bad of [{}, { kind: "tenant" }, { kind: "tenant", tenant: null }, { kind: "tenant", tenant: { id: 7 } }, { kind: "other" }, ["acme"], null]) {
        expect(scalarContext({ Tenant: bad })).to.deep.eq({});
      }
      expect(scalarContext({ requestId: "r-1" })).to.deep.eq({ requestId: "r-1" });
    });

    it("drops a scope @spinajs/tenancy would not accept: no reason across tenants, an empty id", () => {
      for (const bad of [{ kind: "all" }, { kind: "all", reason: "" }, { kind: "all", reason: 7 }, { kind: "tenant", tenant: { id: "" } }]) {
        expect(scalarContext({ Tenant: bad })).to.deep.eq({});
      }
    });

    it("puts the tenant on a log line written inside LogContext.with", () => {
      const log = DI.resolve(Log, ["ctx-tenant"]);

      LogContext.with({ Tenant: { kind: "tenant", tenant: { id: "acme" } } }, () => {
        log.info("m");
      });
      LogContext.with({ Tenant: { kind: "all", reason: "nightly billing" } }, () => {
        log.info("m");
      });

      const records = sink().getRecords();
      expect(records.map((r) => r.Variables.Tenant)).to.deep.eq(["acme", "*"]);
    });
  });

  after(() => {
    // restore the default no-op provider so sibling suites in a shared process
    // are not affected by this suite's wiring.
    setLogContextProvider(() => ({}));
  });
});
