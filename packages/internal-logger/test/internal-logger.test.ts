/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { Configuration, FrameworkConfiguration } from "@spinajs/configuration";
import type { IConfigLike } from "@spinajs/configuration";
import { DI } from "@spinajs/di";
import * as chai from "chai";
import * as sinon from "sinon";
import { BlackHoleTarget, LogLevel } from "@spinajs/log";
import { InternalLogger, InternalLoggerProxy } from "../src/index.js";

const expect = chai.expect;

export class ConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): IConfigLike {
    return {
      logger: {
        targets: [
          {
            name: "Empty",
            type: "BlackHoleTarget",
          },
        ],

        rules: [{ name: "*", level: "trace", target: "Empty" }],
      },
    };
  }
}

describe("@spinajs/internal-logger", () => {
  before(() => {
    DI.register(ConnectionConf).as(Configuration);
  });

  afterEach(() => {
    sinon.restore();
  });

  it("attaches one beforeExit dump per process, however many bootstrappers run", () => {
    new InternalLogger().bootstrap();
    const attached = process.listenerCount("beforeExit");
    new InternalLogger().bootstrap();
    new InternalLogger().bootstrap();
    expect(process.listenerCount("beforeExit")).to.equal(attached);
  });

  it("should write logs before configuration is resolved and logger botstrapped", async () => {
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");

    InternalLogger.info("hello world", "test");

    const bootstrappers = DI.resolve(InternalLogger);
    bootstrappers.bootstrap();

    await DI.resolve(Configuration);

    // The first resolve of Configuration also flushes its own load entries through the same buffer.
    const ours = spy.args.map((args: any[]) => args[0] as { Level: LogLevel; Variables: { message?: string } }).filter((entry) => entry.Variables.message === "hello world");
    expect(ours).to.have.length(1);
    expect(ours[0]).to.have.property("Level", LogLevel.Info);
  });

  it("Shold write log after botstrapped & before configuration", async () => {
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");
    const bootstrappers = DI.resolve(InternalLogger);
    bootstrappers.bootstrap();

    await DI.resolve(Configuration);

    InternalLogger.info("hello world", "test");

    expect(spy.calledOnce).to.be.true;
    expect((spy.args[0] as any)[0]).to.have.property("Level", LogLevel.Info);
  });

  it("Shold write multiple logs", async () => {
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");
    const bootstrappers = DI.resolve(InternalLogger);
    bootstrappers.bootstrap();

    InternalLogger.info("hello world", "test");
    InternalLogger.info("hello world 2", "test");
    InternalLogger.info("hello world 3", "test");
    InternalLogger.info("hello world 4", "test");

    await DI.resolve(Configuration);

    expect(spy.callCount).to.eq(4);
  });

  it("should write logs after configuration is resolved", async () => {
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");
    const bootstrappers = DI.resolve(InternalLogger);
    bootstrappers.bootstrap();
    await DI.resolve(Configuration);

    InternalLogger.info("hello world", "test");
    InternalLogger.info("hello world", "test");
    InternalLogger.info("hello world", "test");
    InternalLogger.info("hello world", "test");

    expect(spy.callCount).to.eq(4);
  });

  it("should plumb logger name and formatted message correctly ( non-Error overloads )", async () => {
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");

    // buffered before Configuration resolves
    InternalLogger.debug("hello %s", "myLogger", "world");
    InternalLogger.trace("hello %s", "myLogger", "world");

    const bootstrappers = DI.resolve(InternalLogger);
    bootstrappers.bootstrap();

    await DI.resolve(Configuration);

    expect(spy.callCount).to.eq(2);

    const debugVars = (spy.args[0] as any)[0].Variables;
    const traceVars = (spy.args[1] as any)[0].Variables;

    expect(debugVars.logger).to.eq("myLogger");
    expect(debugVars.message).to.eq("hello world");
    expect(traceVars.logger).to.eq("myLogger");
    expect(traceVars.message).to.eq("hello world");

    // no logger should be named after the message text
    expect(spy.args.some((a: any) => a[0].Variables.logger === "hello world")).to.be.false;
  });

  it("should merge a fields object ( bunyan style ) into the log variables", async () => {
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");
    const bootstrappers = DI.resolve(InternalLogger);
    bootstrappers.bootstrap();
    await DI.resolve(Configuration);

    // merging-object form: fields object first, format string, then name.
    InternalLogger.info({ reqId: "abc", sku: "A-1" }, "checkout %s", "myLogger", "started");

    const vars = (spy.args[0] as any)[0].Variables;
    expect(vars.reqId).to.eq("abc");
    expect(vars.sku).to.eq("A-1");
    expect(vars.message).to.eq("checkout started");
    // the name must stay in the name slot, not be mistaken for a field
    expect(vars.logger).to.eq("myLogger");
  });

  it("should keep its own logger, level and message when fields use those names", async () => {
    DI.resolve(InternalLogger).bootstrap();
    await DI.resolve(Configuration);
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");

    const fields = { logger: "other", level: "x", message: "y", sku: "A-1" };
    InternalLogger.info(fields, "real ${message}", "myLogger");
    new InternalLoggerProxy("proxied").info(fields, "real ${message}");

    const [own, proxied] = spy.args.map(([entry]: unknown[]) => (entry as { Variables: object }).Variables);
    expect(own).to.include({ logger: "myLogger", level: "INFO", message: "real y", sku: "A-1" });
    expect(proxied).to.include({ logger: "proxied", level: "INFO", message: "real y", sku: "A-1" });
  });

  it("should carry error on the Error overload", async () => {
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");
    const bootstrappers = DI.resolve(InternalLogger);
    bootstrappers.bootstrap();
    await DI.resolve(Configuration);

    const err = new Error("boom");
    InternalLogger.error(err, "something failed", "myLogger");

    const vars = (spy.args[0] as any)[0].Variables;
    // createLogMessageObject now applies the serializer registry, so `error`
    // is the structured record ( { name, message, stack, ... } ) instead of the
    // raw Error instance.
    expect(vars.error).to.not.be.instanceOf(Error);
    expect(vars.error).to.include({ name: "Error", message: "boom" });
    expect(vars.error.stack).to.be.a("string").and.contain("boom");
    expect(vars.logger).to.eq("myLogger");
    expect(vars.message).to.eq("something failed");
  });

  it("should take the logger name from the second argument of the string form", async () => {
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");
    DI.resolve(InternalLogger).bootstrap();
    await DI.resolve(Configuration);

    InternalLogger.warn("No protocols registered", "myLogger");

    const vars = (spy.args[0] as any)[0].Variables;
    expect(vars.logger).to.eq("myLogger");
    expect(vars.message).to.eq("No protocols registered");
  });

  it("should resolve a proxy per name", () => {
    expect(DI.resolve(InternalLoggerProxy, ["CLI"]).Name).to.eq("CLI");
    expect(DI.resolve(InternalLoggerProxy, ["reflection"]).Name).to.eq("reflection");
  });

  it("should add proxy and child variables to level method entries", async () => {
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");
    DI.resolve(InternalLogger).bootstrap();
    await DI.resolve(Configuration);

    const proxy = new InternalLoggerProxy("parent", { app: "a" });
    proxy.addVariable("host", "h");
    proxy.child("sub", { req: "r" } as any).info("hello %s", "world");

    const vars = (spy.args[0] as any)[0].Variables;
    expect(vars).to.include({ logger: "parent.sub", message: "hello world", app: "a", host: "h", req: "r" });
  });

  it("should print the buffer without expanding placeholders of a message or a logger name", () => {
    DI.clearCache();
    const print = sinon.stub(console, "log");
    new InternalLogger().bootstrap();

    process.env.SPINAJS_INTERNAL_LOG_TEST = "made-up-secret";
    try {
      InternalLogger.info("got ${env:SPINAJS_INTERNAL_LOG_TEST}", "name${env:SPINAJS_INTERNAL_LOG_TEST}");
      InternalLogger.flush();
    } finally {
      delete process.env.SPINAJS_INTERNAL_LOG_TEST;
      print.restore();
    }

    const line = print.args.map((a) => String(a[0])).find((l) => l.includes("got "));
    expect(line).to.include("INFO got ${env:SPINAJS_INTERNAL_LOG_TEST}").and.include("(name${env:SPINAJS_INTERNAL_LOG_TEST})");
  });
});
