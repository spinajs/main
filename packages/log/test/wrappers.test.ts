import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";
import { DI, Injectable } from "@spinajs/di";
import { Configuration, FrameworkConfiguration } from "@spinajs/configuration";
import { InvalidOption } from "@spinajs/exceptions";
import { createLogMessageObject, ICommonTargetOptions, ILogEntry, LogLevel, LogTarget } from "@spinajs/log-common";
import { join, normalize, resolve } from "path";
import { Log } from "../src/index.js";
import { MemoryTarget } from "../src/targets/MemoryTarget.js";
import { BlackHoleTarget } from "../src/targets/BlackHoleTarget.js";

function dir(path: string) {
  return resolve(normalize(join(process.cwd(), "test", path)));
}

// SplitGroupTarget fans one configured target out to two DIFFERENT inner types
// ( Memory + BlackHole ) so their @Singleton prototypes can be spied separately.
class SplitGroupConfiguration extends FrameworkConfiguration {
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
            name: "Split",
            type: "SplitGroupTarget",
            options: {
              targets: [
                { name: "Mem", type: "MemoryTarget" },
                { name: "Hole", type: "BlackHoleTarget" },
              ],
            },
          },
        ],
        rules: [{ name: "*", level: "trace", target: "Split" }],
      },
    };
  }
}

// AutoFlushTarget wrapping a single MemoryTarget with flushLevel error.
class AutoFlushConfiguration extends FrameworkConfiguration {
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
            name: "Auto",
            type: "AutoFlushTarget",
            options: {
              flushLevel: "error",
              target: { name: "Mem", type: "MemoryTarget" },
            },
          },
        ],
        rules: [{ name: "*", level: "trace", target: "Auto" }],
      },
    };
  }
}

describe("SplitGroupTarget fan-out", () => {
  let memWrite: sinon.SinonSpy;
  let holeWrite: sinon.SinonSpy;
  let memFlush: sinon.SinonSpy;
  let holeFlush: sinon.SinonSpy;

  before(async () => {
    DI.clearCache();
    DI.register(SplitGroupConfiguration).as(Configuration);
    await DI.resolve(Configuration);
  });

  beforeEach(async () => {
    await Log.clearLoggers();
    memWrite = sinon.spy(MemoryTarget.prototype, "write");
    holeWrite = sinon.spy(BlackHoleTarget.prototype, "write");
    memFlush = sinon.spy(MemoryTarget.prototype, "forceFlush");
    holeFlush = sinon.spy(BlackHoleTarget.prototype, "forceFlush");
  });

  afterEach(() => {
    memWrite.restore();
    holeWrite.restore();
    memFlush.restore();
    holeFlush.restore();
  });

  it("routes one log entry to BOTH inner targets", async () => {
    const log = DI.resolve(Log, ["split-fanout"]);
    await log.info("hello %s", "world");

    expect(memWrite.callCount).to.eq(1);
    expect(holeWrite.callCount).to.eq(1);

    const memEntry = memWrite.firstCall.args[0];
    const holeEntry = holeWrite.firstCall.args[0];
    expect(memEntry.Variables.message).to.eq("hello world");
    // both children received the SAME entry
    expect(holeEntry).to.eq(memEntry);
  });

  it("forceFlush fans out to each inner target", async () => {
    DI.resolve(Log, ["split-flush"]);
    // resolve the wrapper instance and drain it
    const split = DI.resolve<any>("SplitGroupTarget", [{ name: "Split", type: "SplitGroupTarget", options: { targets: [] } }]);

    await split.forceFlush();

    expect(memFlush.callCount).to.eq(1);
    expect(holeFlush.callCount).to.eq(1);
  });

  it("writes to the other targets when one throws", () => {
    memWrite.restore();
    memWrite = sinon.stub(MemoryTarget.prototype, "write").throws(new Error("sync sink"));
    const log = DI.resolve(Log, ["split-throwing"]);

    expect(() => log.info("hello")).to.not.throw();

    expect(holeWrite.callCount).to.eq(1);
  });
});

describe("AutoFlushTarget threshold", () => {
  let flushSpy: sinon.SinonSpy;
  let writeSpy: sinon.SinonSpy;

  before(async () => {
    DI.clearCache();
    DI.register(AutoFlushConfiguration).as(Configuration);
    await DI.resolve(Configuration);
  });

  beforeEach(async () => {
    await Log.clearLoggers();
    writeSpy = sinon.spy(MemoryTarget.prototype, "write");
    flushSpy = sinon.spy(MemoryTarget.prototype, "forceFlush");
  });

  afterEach(() => {
    writeSpy.restore();
    flushSpy.restore();
  });

  it("does NOT flush inner on a below-threshold entry", async () => {
    const log = DI.resolve(Log, ["auto-info"]);
    await log.info("just info");

    expect(writeSpy.callCount).to.eq(1);
    expect(flushSpy.callCount).to.eq(0);
  });

  it("flushes inner once on an at-threshold entry", async () => {
    const log = DI.resolve(Log, ["auto-error"]);
    await log.error(new Error("boom"), "crash");

    expect(writeSpy.callCount).to.eq(1);
    expect(flushSpy.callCount).to.eq(1);
  });
});

describe("a wrapper around an unregistered target type", () => {
  const child = { name: "Mem", type: "MemroyTarget" };

  before(() => {
    DI.clearCache();
  });

  for (const type of ["SplitGroupTarget", "FallbackGroupTarget"]) {
    it(`${type} refuses to start`, () => {
      const options = { targets: [{ name: "Hole", type: "BlackHoleTarget" }, child] };
      expect(() => DI.resolve(type, [{ name: "Wrapper", type, options }])).to.throw(InvalidOption, "Log target Mem has unregistered type 'MemroyTarget'");
    });
  }

  for (const type of ["AutoFlushTarget", "RetryingTarget"]) {
    it(`${type} refuses to start`, () => {
      expect(() => DI.resolve(type, [{ name: "Wrapper", type, options: { target: child } }])).to.throw(InvalidOption, "Log target Mem has unregistered type 'MemroyTarget'");
    });
  }
});

// No lifetime decorator: it gets the one of LogTarget.
@Injectable("PlainTarget")
class PlainTarget extends LogTarget<ICommonTargetOptions> {
  public Records: ILogEntry[] = [];
  public write(entry: ILogEntry): void {
    this.Records.push(entry);
  }
}

describe("two targets of one type", () => {
  const plain = (name: string) => DI.resolve<PlainTarget>("PlainTarget", [{ name, type: "PlainTarget" }]);

  beforeEach(() => {
    DI.clearCache();
  });

  for (const type of ["SplitGroupTarget", "FallbackGroupTarget", "AutoFlushTarget", "RetryingTarget"]) {
    it(`${type}: each definition writes to its own inner target`, async () => {
      const wrapper = (name: string, inner: string) => {
        const target = { name: inner, type: "PlainTarget" };
        return DI.resolve<LogTarget<ICommonTargetOptions>>(type, [{ name, type, options: { target, targets: [target] } }]);
      };
      const first = wrapper("First", "A");
      const second = wrapper("Second", "B");
      const entry = createLogMessageObject("hello", "", LogLevel.Info, "app", {});

      await second.write(entry);

      expect(plain("A").Records).to.deep.eq([]);
      expect(plain("B").Records).to.deep.eq([entry]);
      expect(wrapper("First", "A")).to.eq(first);
    });
  }

  it("a target without a lifetime decorator has one instance per name", () => {
    expect(plain("A")).to.eq(plain("A"));
    expect(plain("A")).to.not.eq(plain("B"));
  });
});
