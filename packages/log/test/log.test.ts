/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import "mocha";
import * as sinon from "sinon";
import { expect } from "chai";
import _ from "lodash";
import { DateTime } from "luxon";
import { DI, Injectable } from "@spinajs/di";
import { Configuration, ConfigVariable } from "@spinajs/configuration";
import { TestConfiguration } from "./conf.js";
import { TestWildcard } from "./targets/TestWildcard.js";
import { TestLevel } from "./targets/TestLevel.js";
import { BlackHoleTarget } from "./../src/targets/BlackHoleTarget.js";
import { TestTarget } from "./targets/TestTarget.js";
import { LogLevel, Log, ColoredConsoleTarget } from "../src/index.js";
import { FrameworkLogger } from "../src/log.js";
import { InvalidOption } from "@spinajs/exceptions";



@Injectable(ConfigVariable)
export class CustomVariable extends ConfigVariable {
  public get Name(): string {
    return "custom-var";
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public Value(_option?: string): string {
    return "hello-custom-var";
  }
}

function logger(name?: string) {
  return DI.resolve(Log, [name ?? "TestLogger"]);
}

describe("matchRulesToLogger", () => {
  // drive matchRulesToLogger() directly, without full DI/config resolution
  function match(name: string, rules: Array<{ name: any; level: string; target: string; final?: boolean }>): string[] {
    const log: any = new FrameworkLogger(name);
    log.Options = { targets: rules.map((r) => ({ name: r.target, type: "BlackHoleTarget" })), rules };
    log.matchRulesToLogger();
    return (log.Rules as Array<{ name: string }>).map((r) => r.name);
  }

  it("matches the '*' wildcard", () => {
    expect(match("anything", [{ name: "*", level: "trace", target: "T" }])).to.deep.eq(["*"]);
  });

  it("matches a 'prefix*' wildcard", () => {
    const rules = [{ name: "http*", level: "trace", target: "T" }];
    expect(match("http-server", rules)).to.deep.eq(["http*"]);
    expect(match("db", rules)).to.deep.eq([]);
  });

  it("matches an 'a.b.*' wildcard", () => {
    const rules = [{ name: "a.b.*", level: "trace", target: "T" }];
    expect(match("a.b.c", rules)).to.deep.eq(["a.b.*"]);
    expect(match("a.x.c", rules)).to.deep.eq([]);
  });

  it("matches an exact name", () => {
    const rules = [
      { name: "exact", level: "trace", target: "T" },
      { name: "other", level: "trace", target: "T" },
    ];
    expect(match("exact", rules)).to.deep.eq(["exact"]);
  });

  it("is ADDITIVE: a logger matched by '*' and a specific rule keeps BOTH ( in config order )", () => {
    const rules = [
      { name: "*", level: "trace", target: "All" },
      { name: "http*", level: "info", target: "Http" },
    ];
    // headline footgun fix: the specific rule no longer DROPS the '*' catch-all
    expect(match("http-server", rules)).to.deep.eq(["*", "http*"]);
    // a name only the wildcard matches still gets the wildcard
    expect(match("db", rules)).to.deep.eq(["*"]);
  });

  it("keeps every matching rule additively ( no '*'-drop )", () => {
    const rules = [
      { name: "http*", level: "trace", target: "A" },
      { name: "http-server", level: "info", target: "B" },
      { name: "*", level: "trace", target: "All" },
    ];
    expect(match("http-server", rules)).to.deep.eq(["http*", "http-server", "*"]);
  });

  it("'final: true' stops evaluation of LATER rules ( restores this-rule-only )", () => {
    const rules = [
      { name: "db.pool", level: "trace", target: "X", final: true },
      { name: "*", level: "trace", target: "Y" },
    ];
    // db.pool matches, applies, and STOPS - the later '*' is skipped
    expect(match("db.pool", rules)).to.deep.eq(["db.pool"]);
    // a NON-matching logger still falls through to the '*' catch-all
    expect(match("other", rules)).to.deep.eq(["*"]);
  });

  it("rules BEFORE a final rule still apply; rules AFTER it are skipped", () => {
    const rules = [
      { name: "*", level: "trace", target: "A" },
      { name: "db*", level: "trace", target: "B", final: true },
      { name: "db.pool", level: "trace", target: "C" },
    ];
    // '*' and 'db*' apply ( db* is final ); 'db.pool' ( after the final ) is skipped
    expect(match("db.pool", rules)).to.deep.eq(["*", "db*"]);
  });

  it("throws InvalidOption on a non-string rule name", () => {
    expect(() => match("x", [{ name: 123 as any, level: "trace", target: "T" }])).to.throw(InvalidOption);
  });

  it("throws InvalidOption on an invalid rule level", () => {
    expect(() => match("x", [{ name: "*", level: "verbose" as any, target: "T" }])).to.throw(InvalidOption);
  });
});

describe("logger tests", function () {
  this.timeout(15000);

  before(async () => {
    DI.clearCache();

    DI.register(TestConfiguration).as(Configuration);
    await DI.resolve(Configuration);
  });

  beforeEach(async () => {
    await Log.clearLoggers();
  });

  afterEach(() => {
    sinon.restore();
  });

  after(async () => {
    await Log.clearLoggers();
  });

  it("Should create logger", async () => {
    const log = logger();

    expect(log).to.be.not.null;
    expect(log.Name).to.eq("TestLogger");
  });

  it("Should log proper levels", async () => {
    const log = logger();
    const spy = sinon.spy(BlackHoleTarget.prototype, "write");

    log.trace("Hello world");
    log.debug("Hello world");
    log.info("Hello world");
    log.success("Hello world");
    log.warn("Hello world");
    log.error("Hello world");
    log.fatal("Hello world");
    log.security("Hello world");

    expect((spy.args[0] as any)[0]).to.have.property("Level", LogLevel.Trace);
    expect((spy.args[1] as any)[0]).to.have.property("Level", LogLevel.Debug);
    expect((spy.args[2] as any)[0]).to.have.property("Level", LogLevel.Info);
    expect((spy.args[3] as any)[0]).to.have.property("Level", LogLevel.Success);
    expect((spy.args[4] as any)[0]).to.have.property("Level", LogLevel.Warn);
    expect((spy.args[5] as any)[0]).to.have.property("Level", LogLevel.Error);
    expect((spy.args[6] as any)[0]).to.have.property("Level", LogLevel.Fatal);
    expect((spy.args[7] as any)[0]).to.have.property("Level", LogLevel.Security);
  });

  it("Should log with default layout", () => {
    const log = logger("test-format");
    const spy = sinon.spy(TestTarget.prototype, "sink");

    log.trace("Hello world");
    log.debug("Hello world");
    log.info("Hello world");
    log.success("Hello world");
    log.warn("Hello world");
    log.error("Hello world");
    log.fatal("Hello world");
    log.security("Hello world");

    const now = DateTime.now();

    expect(spy.args[0][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.startsWith(now.toFormat("dd/MM/yyyy")) && msg.endsWith("TRACE Hello world (test-format)"));
    expect(spy.args[1][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.startsWith(now.toFormat("dd/MM/yyyy")) && msg.endsWith("DEBUG Hello world (test-format)"));
    expect(spy.args[2][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.startsWith(now.toFormat("dd/MM/yyyy")) && msg.endsWith("INFO Hello world (test-format)"));
    expect(spy.args[3][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.startsWith(now.toFormat("dd/MM/yyyy")) && msg.endsWith("SUCCESS Hello world (test-format)"));
    expect(spy.args[4][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.startsWith(now.toFormat("dd/MM/yyyy")) && msg.endsWith("WARN Hello world (test-format)"));
    expect(spy.args[5][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.startsWith(now.toFormat("dd/MM/yyyy")) && msg.endsWith("ERROR Hello world (test-format)"));
    expect(spy.args[6][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.startsWith(now.toFormat("dd/MM/yyyy")) && msg.endsWith("FATAL Hello world (test-format)"));
    expect(spy.args[7][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.startsWith(now.toFormat("dd/MM/yyyy")) && msg.endsWith("SECURITY Hello world (test-format)"));
  });

  it("Should not create new logger with same name", () => {
    const log = logger("test-format");
    const log2 = logger("test-format");

    expect(log).to.be.eq(log2);
  });

  it("Should log to multiple targets", () => {
    const spy = sinon.spy(TestTarget.prototype, "sink");
    const spy2 = sinon.spy(TestLevel.prototype, "sink");

    const log = logger("multiple-targets");

    log.info("Hello");

    expect(spy.calledOnce).to.be.true;
    expect(spy2.calledOnce).to.be.true;
  });

  it("Should log from sources by wildcard", () => {
    const spy = sinon.spy(TestWildcard.prototype, "sink");

    const log = logger("multiple-targets");
    const log2 = logger("http/post/controller");
    const log3 = logger("http/get/controller");

    log.info("hello");
    log2.info("world");
    log3.info("from");

    expect(spy.calledTwice).to.be.true;

    expect(spy.args[0][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.includes("world"));
    expect(spy.args[1][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.includes("from"));
  });

  it("Check layout variables are avaible", () => {
    const spy = sinon.spy(TestTarget.prototype, "sink");
    const log = logger("test-layout");
    const date = DateTime.now();

    log.info("Hello");

    expect(spy.args[0][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.includes(`${date.toFormat("dd-MM-yyyy")} ${date.toFormat("HH:mm")} Hello hello-custom-var`));
  });

  it("Should not expand placeholders that a message, an argument or an error brings", () => {
    const spy = sinon.spy(TestTarget.prototype, "sink");
    const log = logger("test-format");
    const text = "x ${env:SPINAJS_LOG_TEST} ${custom-var} ${logger}";

    process.env.SPINAJS_LOG_TEST = "made-up-secret";
    try {
      log.info(text);
      log.info("got %s", text);
      log.info("got", text);
      log.error(new Error(text));
      log.error(new Error(text), "failed");
    } finally {
      delete process.env.SPINAJS_LOG_TEST;
    }

    const lines = spy.args.map((a) => a[0]);
    expect(lines).to.have.length(5);
    for (const line of lines) {
      expect(line).to.include(text).and.not.include("made-up-secret");
      expect(line).to.match(/\(test-format\)$/);
    }
  });

  it("Should format log func arguments", () => {
    const spy = sinon.spy(TestTarget.prototype, "sink");
    const log = logger("test-format");

    log.info("%s %d", "Hello", 666);

    expect(spy.args[0][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.includes("Hello 666"));
  });

  it("keeps a falsy first argument", () => {
    const spy = sinon.spy(TestTarget.prototype, "sink");
    const log = logger("test-format");

    log.info("count %d", 0 as any);
    log.info("flag", false as any);

    expect(spy.args[0][0]).to.contain("INFO count 0 (test-format)");
    expect(spy.args[1][0]).to.contain("INFO flag false (test-format)");
  });

  it("keeps an undefined first argument when others follow", () => {
    const spy = sinon.spy(TestTarget.prototype, "sink");
    const log = logger("test-format");

    log.info("user %s did %s", undefined, "login");

    expect(spy.args[0][0]).to.contain("INFO user undefined did login (test-format)");
  });

  it("Should write log only with specified level", () => {
    const log = logger("test-level");
    const spy = sinon.spy(TestLevel.prototype, "write");

    log.trace("Hello world");
    expect(spy.callCount).to.eq(0);
    log.warn("Hello world");
    expect(spy.calledOnce).to.be.true;
  });

  it("Should write exception message along with user message", () => {
    const err = new Error("error message");
    const spy = sinon.spy(TestTarget.prototype, "sink");
    const log = logger("test-format");

    log.error(err, "hello world err");

    expect(spy.args[0][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.includes("ERROR hello world err Exception: error message"));
  });

  it('Should format message with one argunt', () =>{
    const spy = sinon.spy(TestTarget.prototype, "sink");
    const log = logger("test-format");

    log.info("Hello %s", "world");

    expect(spy.args[0][0])
      .to.be.a("string")
      .and.satisfy((msg: string) => msg.includes("Hello world"));
  })

  it("ConsoleTarget applies a configured theme", async () => {
    const stub = sinon.stub(console, "log");
    try {
      const target = new ColoredConsoleTarget({ name: "Themed", type: "ConsoleTarget", layout: "${message}", theme: { info: "green" } } as any);
      await target.resolve();
      await target.write({ Level: LogLevel.Info, Variables: { message: "hi" } as any });

      expect(stub.args[0][0]).to.eq("\x1b[32mhi\x1b[0m");
    } finally {
      stub.restore();
    }
  });
});
