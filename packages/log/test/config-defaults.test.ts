import "mocha";
import { expect } from "chai";
import { DI, IContainer } from "@spinajs/di";
import { Configuration, FrameworkConfiguration, InvalidConfiguration } from "@spinajs/configuration";
import { FrameworkLogger } from "../src/index.js";
import CONFIGURATION_SCHEMA from "../src/schemas/log.configuration.js";

const shipped = {
  logger: {
    exitOnUncaught: true,
    file: {
      fs: "fs-log-default",
      compress: false,
      maxSize: 1048576,
      maxBufferSize: 100,
      maxQueueSize: 100000,
      flushInterval: 1000,
      archiveInterval: 60,
      archiveStrategy: "SizeLogArchiveStrategy",
      retentionStrategies: ["CountLogRetentionStrategy"],
      maxArchiveFiles: 5,
      maxAge: 604800,
    },
    perf: {
      enabled: true,
      thresholds: { "orm.query": 200, "http.request": 1000, default: 0 },
      overThresholdLevel: "warn",
      underThresholdLevel: "trace",
      logUnderThreshold: false,
      logCounters: false,
      sqlMaxLength: 2000,
    },
  },
};

class RoutedLogger extends FrameworkLogger {
  public routes() {
    return this.Targets.map((t) => ({ rule: t.rule.name, target: t.rule.target }));
  }
}

describe("logger shipped config and schema defaults", () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(logger: Record<string, unknown> | undefined): Promise<Configuration> {
    const child = DI.child();
    children.push(child);
    child.register(CONFIGURATION_SCHEMA).asValue("__configurationSchema__");
    child
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected onLoad(): unknown {
            return logger === undefined ? {} : { logger };
          }
        },
      )
      .as(Configuration);
    return child.resolve(Configuration);
  }

  async function violationsOf(logger: Record<string, unknown>): Promise<string[]> {
    try {
      await boot(logger);
      return [];
    } catch (e) {
      if (e instanceof InvalidConfiguration) return e.violations.map((v) => v.path);
      throw e;
    }
  }

  it("fills exitOnUncaught, file and perf", async () => {
    const config = await boot(undefined);
    expect(config.get("logger.exitOnUncaught")).to.eq(shipped.logger.exitOnUncaught);
    expect(config.get("logger.file")).to.deep.eq(shipped.logger.file);
    expect(config.get("logger.perf")).to.deep.eq(shipped.logger.perf);
  });

  it("keeps the shipped slow thresholds when an app adds one of its own", async () => {
    const config = await boot({ perf: { thresholds: { "report.build": 5000 } } });
    expect(config.get("logger.perf.thresholds")).to.deep.eq({ "orm.query": 200, "http.request": 1000, default: 0, "report.build": 5000 });
  });

  it("fills targets, rules and filters", async () => {
    const config = await boot(undefined);
    expect(config.get("logger.targets")).to.deep.eq([{ name: "Console", type: "ConsoleTarget" }]);
    expect(config.get("logger.rules")).to.deep.eq([{ name: "*", level: "trace", target: "Console" }]);
    expect(config.get("logger.filters")).to.deep.eq([]);
  });

  it("logs to the console without a schema check, as in the browser, whose configuration has none", async () => {
    const child = DI.child();
    children.push(child);
    child
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected validate(): void {}
        },
      )
      .as(Configuration);
    const config = await child.resolve(Configuration);
    expect(config.get("logger")).to.eq(undefined);

    expect(child.resolve(RoutedLogger, ["config-defaults"]).routes()).to.deep.eq([{ rule: "*", target: "Console" }]);
  });

  it("fills the other thresholds when the app lists one of the shipped names", async () => {
    const config = await boot({ perf: { thresholds: { "orm.query": 50 } } });
    expect(config.get("logger.perf.thresholds")).to.deep.eq({ "orm.query": 50, "http.request": 1000, default: 0 });
  });

  it("takes a list of metric names for logUnderThreshold", async () => {
    const config = await boot({ perf: { logUnderThreshold: ["orm.query"] } });
    expect(config.get("logger.perf.logUnderThreshold")).to.deep.eq(["orm.query"]);
  });

  it("refuses a negative threshold and a zero sqlMaxLength", async () => {
    expect(await violationsOf({ perf: { thresholds: { "orm.query": -1 }, sqlMaxLength: 0 } })).to.have.members([
      "logger.perf.thresholds.orm.query",
      "logger.perf.sqlMaxLength",
    ]);
  });

  it("refuses a bad logger.file value", async () => {
    expect(await violationsOf({ file: { maxBufferSize: 0 } })).to.deep.eq(["logger.file.maxBufferSize"]);
  });
});
