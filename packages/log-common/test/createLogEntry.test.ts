import "mocha";
import { expect } from "chai";
import { createLogEntry, LogLevel } from "../src/index.js";

const entry = (err: unknown, message?: unknown, ...args: unknown[]) => createLogEntry(err, message, LogLevel.Info, "orders", { app: "shop" }, args).Variables;

describe("createLogEntry", () => {
  it("formats the message form and keeps the variables of the logger", () => {
    expect(entry("order %d of %s", 7, "ann")).to.include({ message: "order 7 of ann", logger: "orders", level: "INFO", app: "shop" });
    expect(entry("ready").message).to.eq("ready");
  });

  it("keeps a first argument that is falsy, or undefined when others follow", () => {
    expect(entry("count %d", 0).message).to.eq("count 0");
    expect(entry("user %s did %s", undefined, "login").message).to.eq("user undefined did login");
  });

  it("takes an error with and without a message", () => {
    expect(entry(new Error("boom"), "import %d failed", 3).message).to.eq("import 3 failed");
    expect(entry(new Error("boom"))).to.have.nested.include({ message: "boom", "error.message": "boom" });
  });

  it("renders fields into the template, and fields do not replace logger, level or message", () => {
    const fields = { sku: "A-1", logger: "other", level: "x", message: "y" };

    expect(entry(fields, "sold ${sku}, ${message}, %d", 2)).to.include({ message: "sold A-1, y, 2", sku: "A-1", logger: "orders", level: "INFO" });
    expect(fields).to.have.property("logger", "other");
  });
});
