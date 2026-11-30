import { describe, expect, it } from "vitest";
import { parseEngineStatus } from "./engine";

describe("engine updates", () => {
  it("rejects unexpected version content", () => {
    expect(() => parseEngineStatus('{"current":"1.104.2","latest":"1.2.3;id","staged":"","updatePolicy":"engine"}')).toThrow();
  });
  it.each([undefined, null, "", "automatic", true])("rejects missing or unknown update policy %s", (updatePolicy) => {
    expect(() => parseEngineStatus(JSON.stringify({ current: "1.104.2", latest: "", staged: "", updatePolicy }))).toThrow();
  });
  it.each(["engine", "module"])("accepts the explicit %s update policy", (updatePolicy) => {
    expect(parseEngineStatus(JSON.stringify({ current: "1.104.2", latest: "", staged: "", updatePolicy })).updatePolicy).toBe(updatePolicy);
  });
});
