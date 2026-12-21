import "mocha";
import { expect } from "chai";
import { DI } from "@spinajs/di";
import { Configuration, FrameworkConfiguration } from "@spinajs/configuration";
import { join, normalize, resolve } from "path";
// side-effect import registers all targets + filters ( LevelFilter, MatchFilter,
// RateLimitFilter, WhenRepeatedFilter ) under their DI string names.
import { Log } from "../src/index.js";
import { MemoryTarget } from "../src/targets/MemoryTarget.js";

function dir(path: string) {
  return resolve(normalize(join(process.cwd(), "test", path)));
}

// A logger with a filter pipeline: level gate ( warn+ ) then a drop-on-match
// filter. Routed to a single Memory sink.
class FiltersPipelineConfiguration extends FrameworkConfiguration {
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
        filters: [
          { type: "LevelFilter", min: "warn" },
          { type: "MatchFilter", pattern: "drop-me", mode: "drop" },
        ],
        targets: [
          {
            name: "Memory",
            type: "MemoryTarget",
          },
        ],
        rules: [{ name: "*", level: "trace", target: "Memory" }],
      },
    };
  }
}

describe("filter pipeline wire-in", () => {
  before(async () => {
    DI.clearCache();
    DI.register(FiltersPipelineConfiguration).as(Configuration);
    await DI.resolve(Configuration);
  });

  beforeEach(async () => {
    await Log.clearLoggers();
    DI.resolve(MemoryTarget, [{ name: "Memory", type: "MemoryTarget" }]).clear();
  });

  it("applies the configured filters IN ORDER; only the kept entry lands", async () => {
    const log = DI.resolve(Log, ["fp-order"]);
    const sink = DI.resolve(MemoryTarget, [{ name: "Memory", type: "MemoryTarget" }]);

    await log.debug("debug-line"); // dropped by LevelFilter ( below warn )
    await log.warn("keep"); // passes both filters
    await log.warn("drop-me now"); // dropped by MatchFilter ( drop mode )

    const records = sink.getRecords();
    expect(records.length).to.eq(1);
    expect(records[0].Variables.message).to.eq("keep");
  });
});

