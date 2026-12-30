import "mocha";
import { expect } from "chai";
import { DI, IContainer } from "@spinajs/di";
import { Configuration, ConfigurationSource, FrameworkConfiguration, IConfigLike, InvalidConfiguration } from "@spinajs/configuration";
import CONFIGURATION_SCHEMA from "../src/schemas/log.configuration.js";

class NoSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({} as IConfigLike);
  }
}

const rules = [{ name: "*", level: "trace", target: "t" }];

describe("logger configuration schema", () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(targets: unknown[], other: object = {}): Promise<Configuration> {
    const child = DI.child();
    children.push(child);
    child.register(CONFIGURATION_SCHEMA).asValue("__configurationSchema__");
    child.register(NoSource).as(ConfigurationSource);
    child
      .register(
        class extends FrameworkConfiguration {
          protected loadSources(): void {
            this.Sources = [];
          }

          protected onLoad(): unknown {
            return { logger: { targets, rules, ...other } };
          }
        },
      )
      .as(Configuration);
    return child.resolve(Configuration);
  }

  async function refusalsOf(targets: unknown[], other?: object) {
    try {
      await boot(targets, other);
      return [];
    } catch (e) {
      if (e instanceof InvalidConfiguration) return e.violations;
      throw e;
    }
  }

  const violationsOf = async (targets: unknown[], other?: object) => (await refusalsOf(targets, other)).map((v) => v.path);
  const messagesOf = async (targets: unknown[], other?: object) => (await refusalsOf(targets, other)).map((v) => `${v.path} ${v.message}`);

  it("takes options without a path on a target that is not a file target", async () => {
    expect(await violationsOf([{ name: "t", type: "LokiTarget", options: { host: "http://localhost:3100", interval: 5 } }])).to.deep.equal([]);
  });

  it("still takes the `variables` key that nothing reads", async () => {
    expect(await violationsOf([{ name: "t", type: "BlackHoleTarget" }], { variables: { app: "shop" } })).to.deep.equal([]);
  });

  const mem = { name: "mem", type: "MemoryTarget" };
  const all = { name: "*", level: "trace", target: "mem" };

  it("refuses a rule that names an unknown target, by the path and the name of the rule", async () => {
    const orders = (target: string | string[]) => ({ rules: [all, { name: "orders", level: "warn", target }] });

    expect(await messagesOf([mem], orders("Nope"))).to.deep.equal(["logger.rules.1.target names Nope, but targets has no entry of that name (in orders)"]);
    expect(await violationsOf([mem], orders(["mem", "Nope"]))).to.deep.equal(["logger.rules.1.target"]);
    expect(await violationsOf([mem], orders(["mem"]))).to.deep.equal([]);
  });

  it("refuses targets without a Console when no rule is set: the default rule names it", async () => {
    expect(await messagesOf([mem], { rules: undefined })).to.deep.equal(["logger.rules.0.target names Console, but targets has no entry of that name (in *)"]);
  });

  it("takes a rule for a target that is switched off", async () => {
    expect(await violationsOf([{ ...mem, enabled: false }], { rules: [all] })).to.deep.equal([]);
  });

  it("refuses a rule set at run time and keeps the rules before it", async () => {
    const config = await boot([mem], { rules: [all] });

    expect(() => config.set("logger.rules", [{ ...all, target: "Nope" }])).to.throw(InvalidConfiguration, "names Nope");
    expect(config.get("logger.rules")).to.deep.equal([all]);
  });

  it("replaces the name of a target in one call, which keeps the other keys", async () => {
    const config = await boot([mem], { rules: [all], exitOnUncaught: false });
    const next = { targets: [{ ...mem, name: "next" }], rules: [{ ...all, target: "next" }] };

    config.set("logger", { ...config.get<object>("logger"), ...next });

    expect(config.get("logger")).to.deep.include({ ...next, exitOnUncaught: false });
  });

  it("still checks the option values it describes", async () => {
    expect(await violationsOf([{ name: "t", type: "FileTarget", options: { path: "a.log", maxSize: 0 } }])).to.deep.equal(["logger.targets.0.options.maxSize"]);
  });
});
