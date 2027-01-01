import "mocha";
import { expect } from "chai";
import { DI, IContainer } from "@spinajs/di";
import { Configuration, FrameworkConfiguration, InvalidConfiguration } from "@spinajs/configuration";
import { LOG_LOKI_CONFIGURATION_SCHEMA } from "../src/index.js";

describe("GraphanaLogTarget configuration schema", () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function violationsOf(targets: unknown[]): Promise<string[]> {
    const child = DI.child();
    children.push(child);
    child.register(LOG_LOKI_CONFIGURATION_SCHEMA).asValue("__configurationSchema__");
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
    expect(await violationsOf([{ name: "flat", type: "GraphanaLogTarget", host: "http://localhost:3100", interval: 500, labels: { app: "svc" } }, { name: "nested", type: "GraphanaLogTarget", options: { host: "http://localhost:3100", auth: { username: "u", password: "p" }, timeout: 0 } }])).to.deep.eq([]);
  });

  // Ajv also reports the item itself, for its failed `then`.
  it("refuses a bad value in either form", async () => {
    expect(await violationsOf([{ name: "a", type: "GraphanaLogTarget", interval: 0 }, { name: "b", type: "GraphanaLogTarget", options: { bufferSize: 0, timeout: -1 } }])).to.have.members([
      "logger.targets.0",
      "logger.targets.0.interval",
      "logger.targets.1",
      "logger.targets.1.options.bufferSize",
      "logger.targets.1.options.timeout",
    ]);
  });

  it("refuses a password whose protocol is not registered, and keeps one that holds :// further on", async () => {
    const auth = (password: string) => ({ username: "u", password });
    const targets = (password: string) => [{ name: "a", type: "GraphanaLogTarget", auth: auth(password) }, { name: "b", type: "GraphanaLogTarget", options: { auth: auth(password) } }];

    expect(await violationsOf(targets("aws-secrets://prod/loki#password"))).to.include.members(["logger.targets.0.auth.password", "logger.targets.1.options.auth.password"]);
    expect(await violationsOf(targets("a+b/c=://d"))).to.deep.eq([]);
  });

  it("leaves the definitions of other target types alone", async () => {
    expect(await violationsOf([{ name: "c", type: "OtherTarget", options: { interval: 0, timeout: -1 } }])).to.deep.eq([]);
  });
});
