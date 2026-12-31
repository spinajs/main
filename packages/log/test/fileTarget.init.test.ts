import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";
import { DI } from "@spinajs/di";
import { Configuration, FrameworkConfiguration } from "@spinajs/configuration";
import { FsBootstrapper, fsService } from "@spinajs/fs";
import { existsSync, readFileSync, rmSync, mkdirSync } from "fs";
import { dir } from "./conf.js";
import { FileTarget, Log, SizeLogArchiveStrategy } from "../src/index.js";

// a `*` rule also routes the target's own diagnostics logger ( LogFileTarget ) to it
class RootFileConfiguration extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      system: { dirs: { schemas: [dir("./../src/schemas")] } },
      fs: { defaultProvider: "init-logs", providers: [{ service: "fsNative", name: "init-logs", basePath: dir("./init-logs") }] },
      logger: {
        targets: [{ name: "Root", type: "FileTarget", options: { fs: "init-logs", path: "root.txt" } }],
        rules: [{ name: "*", level: "trace", target: "Root" }],
      },
    };
  }
}

async function bootFs() {
  const svc = new fsService();
  Object.defineProperty(svc, "Config", { value: DI.get<any>(Configuration).get("fs"), configurable: true });
  await svc.resolve();
}

function readRoot() {
  const p = dir("./init-logs/root.txt");
  return existsSync(p) ? readFileSync(p, "utf8") : "";
}

describe("file target init", function () {
  this.timeout(10000);

  beforeEach(async () => {
    await Log.clearLoggers();
    DI.clearCache();
    DI.uncache(Configuration);
    DI.uncache("__file_provider_instance__");
    DI.uncache(FileTarget);
    DI.uncache("FileTarget");
    mkdirSync(dir("./init-logs"), { recursive: true });
    DI.resolve(FsBootstrapper).bootstrap();
    DI.register(RootFileConfiguration).as(Configuration);
    await DI.resolve(Configuration);
  });

  afterEach(async () => {
    await Log.clearLoggers();
    rmSync(dir("./init-logs"), { recursive: true, force: true });
  });

  it("writes when a `*` rule routes its own logger to it and the path has no directory", async () => {
    await bootFs();
    DI.resolve(Log, ["init-root"]).info("hello root");
    await Log.flushAll();

    expect(readRoot()).to.contain("hello root");
  });

  it("writes entries logged before the fs provider was registered", async () => {
    DI.resolve(Log, ["init-late"]).info("before fs");
    await Log.flushAll();
    expect(readRoot()).to.eq("");

    await bootFs();
    await Log.flushAll();

    expect(readRoot()).to.contain("before fs");
  });

  it("dispose reports how many lines it could not write", async () => {
    await bootFs();
    const log = DI.resolve(Log, ["init-lost"]);
    await Log.flushAll();
    log.info("last line");
    const target = DI.get(FileTarget)!;
    const append = sinon.stub(target["Fs"], "append").rejects(new Error("disk is gone"));
    const error = sinon.spy(DI.resolve(Log, ["LogFileTarget"]), "error");

    await target.dispose();
    append.restore();

    expect(error.args.at(-1)?.[0]).to.deep.eq({ target: "Root", lines: 1 });
  });

  it("logs a failing append once until an append succeeds again", async () => {
    await bootFs();
    const log = DI.resolve(Log, ["init-failing"]);
    await Log.flushAll();
    const target = DI.get(FileTarget)!;
    const append = sinon.stub(target["Fs"], "append").rejects(new Error("disk is full"));
    const error = sinon.spy(DI.resolve(Log, ["LogFileTarget"]), "error");

    log.info("kept line");
    for (let i = 0; i < 3; i++) await Log.flushAll();
    expect(error.callCount).to.eq(1);

    append.restore();
    await Log.flushAll();
    expect(readRoot()).to.contain("kept line");

    sinon.stub(target["Fs"], "append").rejects(new Error("disk is full again"));
    log.info("next line");
    await Log.flushAll();
    sinon.restore();

    expect(error.callCount).to.eq(2);
  });

  it("logs a failing append also when the first init found no fs provider", async () => {
    const error = sinon.spy(DI.resolve(Log, ["LogFileTarget"]), "error");
    DI.resolve(Log, ["init-late-failing"]).info("kept line");
    await Log.flushAll();
    // a directory in the place of the file makes every append fail
    mkdirSync(dir("./init-logs/root.txt"));
    await bootFs();

    for (let i = 0; i < 3; i++) await Log.flushAll();
    error.restore();

    expect(error.args.map((args) => args[1])).to.deep.eq(["Cannot initialize file target ${target}", "Cannot write log messages to file target at path ${path}"]);
  });

  it("stops its rotation schedule when it is disposed while it initializes", async () => {
    await bootFs();
    const target = DI.resolve<FileTarget>("FileTarget", [{ name: "Disposed", type: "FileTarget", options: { fs: "init-logs", path: "disposed.txt" } }]);

    await target.dispose();
    await target["Ready"];

    expect((target["ArchiveService"]["ArchiveStrategy"] as SizeLogArchiveStrategy)["timer"]).to.eq(null);
  });
});
