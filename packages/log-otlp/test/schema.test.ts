import "mocha";
import { expect } from "chai";
import { DI, IContainer } from "@spinajs/di";
import { Configuration, FrameworkConfiguration, InvalidConfiguration } from "@spinajs/configuration";
import { LOG_OTLP_CONFIGURATION_SCHEMA } from "../src/index.js";

describe("OtlpLogTarget configuration schema", () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function violationsOf(targets: unknown[]): Promise<string[]> {
    const child = DI.child();
    children.push(child);
    child.register(LOG_OTLP_CONFIGURATION_SCHEMA).asValue("__configurationSchema__");
    child
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected onLoad(): unknown {
            return { logger: { targets } };
          }
        },
      )
      .as(Configuration);
    try {
      await child.resolve(Configuration);
      return [];
    } catch (e) {
      if (e instanceof InvalidConfiguration) return e.violations.map((v) => v.path);
      throw e;
    }
  }

  it("takes a definition with its options flat or nested", async () => {
    expect(await violationsOf([{ name: "flat", type: "OtlpLogTarget", endpoint: "http://localhost:4318", interval: 500, headers: { "x-api-key": "k" } }, { name: "nested", type: "OtlpLogTarget", options: { endpoint: "http://localhost:4318", bufferSize: 50, timeout: 0, resource: { "service.name": "svc", replicas: 3 } } }])).to.deep.eq([]);
  });

  // Ajv also reports the item itself, for its failed `then`.
  it("refuses a bad value in either form", async () => {
    expect(await violationsOf([{ name: "a", type: "OtlpLogTarget", interval: 0 }, { name: "b", type: "OtlpLogTarget", options: { bufferSize: 0, timeout: -1 } }])).to.have.members([
      "logger.targets.0",
      "logger.targets.0.interval",
      "logger.targets.1",
      "logger.targets.1.options.bufferSize",
      "logger.targets.1.options.timeout",
    ]);
  });

  it("leaves the definitions of other target types alone", async () => {
    expect(await violationsOf([{ name: "c", type: "OtherTarget", options: { interval: 0, timeout: -1 } }])).to.deep.eq([]);
  });
});
