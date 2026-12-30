import "mocha";
import { expect } from "chai";
import { DI, IContainer } from "@spinajs/di";
import { ILogEntry, Log, Logger, LogLevel } from "../src/index.js";

class RecordingLog extends Log {
  public static Lines: unknown[][] = [];

  constructor(name: string) {
    super();
    this.Name = name;
  }

  public warn(...args: unknown[]): void {
    RecordingLog.Lines.push([this.Name, ...args]);
  }

  public trace(): void {}
  public debug(): void {}
  public info(): void {}
  public success(): void {}
  public error(): void {}
  public fatal(): void {}
  public security(): void {}

  public write(_entry: ILogEntry): Promise<PromiseSettledResult<void>[]> {
    return Promise.resolve([]);
  }
}

const recordingLogFactory = (_container: IContainer, name: string) => new RecordingLog(name);

describe("@Logger without a log package", () => {
  let worker: { Log: Log };

  beforeEach(() => {
    class Worker {
      @Logger("worker")
      public Log!: Log;
    }
    worker = new Worker();
    RecordingLog.Lines = [];
  });

  afterEach(async () => {
    DI.unregister(recordingLogFactory);
    await Log.clearLoggers();
  });

  it("stays silent on every method", async () => {
    const log = worker.Log;

    for (const level of ["trace", "debug", "info", "success", "warn", "error", "fatal", "security"] as const) {
      expect(() => log[level](new Error("boom"), "failed"), level).to.not.throw();
    }
    expect(await log.write({ Level: LogLevel.Info, Variables: { error: undefined, level: "INFO", logger: "worker", message: "" } })).to.deep.equal([]);
    expect(() => log.child("part").child("detail").warn("quiet")).to.not.throw();
    await log.flush();
  });

  it("reports no level as enabled, so a guard skips costly arguments", () => {
    expect(worker.Log.getLevel()).to.be.greaterThan(LogLevel.Security);
  });

  it("writes through the log package once one is registered", () => {
    worker.Log.warn("before");

    DI.register(recordingLogFactory).as(Log);
    worker.Log.warn("after");

    expect(RecordingLog.Lines).to.deep.equal([["worker", "after"]]);
  });

  it("does not use up a warnOnce key while silent", () => {
    expect(worker.Log.warnOnce("setting", "setting is missing")).to.equal(false);

    DI.register(recordingLogFactory).as(Log);

    expect(worker.Log.warnOnce("setting", "setting is missing")).to.equal(true);
    expect(RecordingLog.Lines).to.deep.equal([["worker", "setting is missing"]]);
  });

  it("keeps a timer that was started while silent", () => {
    worker.Log.timeStart("job");

    expect(worker.Log.Timers.has("job")).to.equal(true);
  });
});
