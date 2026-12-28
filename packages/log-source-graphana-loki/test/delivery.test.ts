import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";
import { ILogEntry, LogLevel } from "@spinajs/log";
import { ResiliencePipelineBuilder } from "@spinajs/util";

import { GraphanaLokiLogTarget } from "../src/index.js";

class StubbedLokiTarget extends GraphanaLokiLogTarget {
  public readonly post = sinon.stub();

  constructor() {
    super({
      name: "Graphana",
      type: "GraphanaLogTarget",
      enabled: true,
      layout: "${message}",
      interval: 100000,
      bufferSize: 100000,
      maxBufferSize: 1000,
      timeout: 1000,
      host: "http://localhost",
      auth: { username: "", password: "" },
    });
    // `Log` is an accessor installed by @Logger; a direct `new` gets no logger.
    Object.defineProperty(this, "Log", { value: { trace: sinon.stub(), error: sinon.stub() } });
    this.resolve();
  }

  public resolve(): void {
    super.resolve();
    this.RetryPipeline = new ResiliencePipelineBuilder<void>().build();
    this.AxiosInstance.post = this.post;
  }
}

const entry = (logger: string, message: string): ILogEntry => ({ Level: LogLevel.Trace, Variables: { error: undefined, logger, level: "TRACE", message } });

describe("loki delivery", () => {
  it("hands the batch to OnDropped when the final flush in dispose() fails with a retryable error", async () => {
    const target = new StubbedLokiTarget();
    target.post.rejects({ response: { status: 503, headers: {} } });
    const dropped: unknown[] = [];
    target.OnDropped = (e) => dropped.push(e.Variables.message);

    target.write(entry("app", "last"));
    await target.dispose();

    expect(dropped).to.deep.eq(["last"]);
  });

  it("does not push entries of its own logger", async () => {
    const target = new StubbedLokiTarget();
    target.post.resolves({});

    target.write(entry("LogLokiTarget", "Wrote buffered messages"));
    await target.forceFlush();

    expect(target.post.called).to.eq(false);
  });
});
