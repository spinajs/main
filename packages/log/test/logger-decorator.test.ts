import "mocha";
import { expect } from "chai";
import { DI, Injectable, NewInstance } from "@spinajs/di";
import { Configuration, FrameworkConfiguration } from "@spinajs/configuration";
import { ICommonTargetOptions, ILogEntry, LogTarget } from "@spinajs/log-common";
import { join, normalize, resolve } from "path";
import { Log, Logger } from "../src/index.js";

function dir(path: string) {
  return resolve(normalize(join(process.cwd(), "test", path)));
}

const written = new Map<string, string[]>();

function messagesOf(target: string): string[] {
  return written.get(target) ?? [];
}

@NewInstance()
@Injectable("DecoratorRecordingTarget")
export class DecoratorRecordingTarget extends LogTarget<ICommonTargetOptions> {
  public write(data: ILogEntry): void {
    const list = written.get(this.Options.name) ?? [];
    list.push(String(data.Variables.message));
    written.set(this.Options.name, list);
  }
}
void DecoratorRecordingTarget;

function configurationWith(target: string) {
  return class extends FrameworkConfiguration {
    protected onLoad() {
      return {
        system: { dirs: { schemas: [dir("./../src/schemas")] } },
        logger: {
          targets: [{ name: target, type: "DecoratorRecordingTarget" }],
          rules: [{ name: "*", level: "trace", target }],
        },
      };
    }
  };
}

async function boot(target: string) {
  DI.clearCache();
  DI.register(configurationWith(target)).as(Configuration);
  await DI.resolve(Configuration);
}

class Worker {
  @Logger("decorated")
  public Log!: Log;
}

class RenamedWorker extends Worker {
  @Logger("decorated.sub")
  public Log!: Log;
}

describe("@Logger after Log.clearLoggers()", function () {
  this.timeout(15000);

  beforeEach(async () => {
    await Log.clearLoggers();
    written.clear();
    await boot("A");
  });

  after(async () => {
    await Log.clearLoggers();
    DI.clearCache();
  });

  it("resolves again, so entries reach the new configuration's target and not the old one", async () => {
    const worker = new Worker();
    worker.Log.info("under A");

    await Log.clearLoggers();
    await boot("B");
    worker.Log.info("under B");

    expect(messagesOf("A")).to.deep.eq(["under A"]);
    expect(messagesOf("B")).to.deep.eq(["under B"]);
  });

  it("resolves again after a clear also when the property was read while the clear was running", async () => {
    const worker = new Worker();
    const before = worker.Log;

    const clearing = Log.clearLoggers();
    expect(worker.Log).to.eq(before);
    await clearing;
    await boot("B");

    expect(worker.Log).to.not.eq(before);
    worker.Log.info("after a read during the clear");
    expect(messagesOf("B")).to.deep.eq(["after a read during the clear"]);
  });

  it("returns the logger a resolve of the same name returns, before and after the clear", async () => {
    const worker = new Worker();
    const before = worker.Log;
    expect(before).to.eq(DI.resolve(Log, ["decorated"]));

    await Log.clearLoggers();
    await boot("B");

    expect(worker.Log).to.not.eq(before);
    expect(worker.Log).to.eq(DI.resolve(Log, ["decorated"]));
  });

  it("gives two instances of the class the same, new logger", async () => {
    const first = new Worker();
    const second = new Worker();
    expect(first.Log).to.eq(second.Log);

    await Log.clearLoggers();
    await boot("B");

    const renewed = first.Log;
    expect(second.Log).to.eq(renewed);
    second.Log.info("second under B");
    expect(messagesOf("B")).to.deep.eq(["second under B"]);
  });

  it("resolves a subclass that redeclares the property under its own name, also after the clear", async () => {
    const sub = new RenamedWorker();
    expect(sub.Log.Name).to.eq("decorated.sub");

    await Log.clearLoggers();
    await boot("B");

    sub.Log.info("sub under B");
    expect(sub.Log.Name).to.eq("decorated.sub");
    expect(messagesOf("A")).to.deep.eq([]);
    expect(messagesOf("B")).to.deep.eq(["sub under B"]);
    expect(new Worker().Log.Name).to.eq("decorated");
  });

  it("keeps the logger across DI.dispose() without a clear, like a resolve of the same name", async () => {
    const worker = new Worker();
    const before = worker.Log;

    await DI.dispose();
    await boot("B");

    expect(worker.Log).to.eq(before);
    expect(worker.Log).to.eq(DI.resolve(Log, ["decorated"]));
  });
});
