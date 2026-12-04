import { describe, expect, it } from "vitest";
import needsLogin from "./fixtures/needs-login.json";
import running from "./fixtures/running.json";
import stopped from "./fixtures/stopped.json";
import degraded from "./fixtures/degraded.json";
import migration from "./fixtures/migration-required.json";
import advanced from "./fixtures/advanced.json";
import { daemonControlsBlocked, parseRuntimeStatus } from "./model";

describe("parseRuntimeStatus", () => {
  it("uses a validated custom loopback panel endpoint", () => {
    expect(parseRuntimeStatus(JSON.stringify({ ...running, webListen: "127.0.0.1:9099" })).panelURL).toBe("http://127.0.0.1:9099/");
    expect(() => parseRuntimeStatus(JSON.stringify({ ...running, webListen: "example.com:8088" }))).toThrow();
    expect(() => parseRuntimeStatus(JSON.stringify({ ...running, webListen: "127.0.0.1:99999" }))).toThrow();
  });

  it("maps a connected native runtime", () => {
    expect(parseRuntimeStatus(JSON.stringify(running))).toMatchObject({
      enabled: true,
      mode: "native",
      dnsName: "pkx110.tail10670e.ts.net",
      backendState: "Running",
      ipv4: "100.64.10.20",
      ipv6: "fd7a:115c:a1e0::1",
      acceptRoutes: false,
      acceptDNS: false,
      exitNode: null,
      schemaVersion: 2,
      lifecycle: "running",
      moduleVersion: "2.0.0-beta.1",
      tailscaleVersion: "1.102.3",
      taildrop: { directory: "/sdcard/Download", receiver: "running" },
      migrationRequired: false,
      awaitingEnable: false,
    });
  });

  it("treats NeedsLogin as a healthy daemon without an identity", () => {
    const model = parseRuntimeStatus(JSON.stringify(needsLogin));
    expect(model.backendState).toBe("NeedsLogin");
    expect(model.dnsName).toBeNull();
    expect(model.ipv4).toBeNull();
    expect(model.components.daemon).toBe("running");
  });

  it("falls back to the reported hostname when the backend DNS name is absent", () => {
    const data = structuredClone(running);
    data.tailscale.Self.HostName = "phone-fallback";
    data.tailscale.Self.DNSName = "";
    expect(parseRuntimeStatus(JSON.stringify(data)).dnsName).toBe("phone-fallback");
  });

  it("maps a disabled runtime without inventing Tailscale fields", () => {
    const model = parseRuntimeStatus(JSON.stringify(stopped));
    expect(model.enabled).toBe(false);
    expect(model.backendState).toBe("Stopped");
    expect(model.acceptRoutes).toBeNull();
    expect(model.acceptDNS).toBeNull();
    expect(daemonControlsBlocked(model)).toBe(true);
  });

  it("rejects trailing output after the JSON document", () => {
    expect(() => parseRuntimeStatus(`${JSON.stringify(running)}\nnoise`)).toThrow("Invalid runtime status");
  });

  it("rejects invalid component states", () => {
    const invalid = structuredClone(running);
    invalid.components.web = "unhealthy";
    expect(() => parseRuntimeStatus(JSON.stringify(invalid))).toThrow("Invalid runtime status");
  });

  it("preserves lifecycle, unknown health, diagnostics and effective preferences", () => {
    expect(parseRuntimeStatus(JSON.stringify(degraded))).toMatchObject({
      lifecycle: "degraded", backendState: "Running", health: ["DNS server is unreachable"],
      components: { dataPlane: "unknown", web: "stopped" }, acceptRoutes: true,
      acceptDNS: true, exitNode: "exit-node-id", runtime: degraded.runtime,
      diagnostics: degraded.diagnostics.map((item) => ({ ...item, detail: null })),
    });
  });

  it("keeps migration intent distinct from running and permits absent runtime metadata", () => {
    const model = parseRuntimeStatus(JSON.stringify(migration));
    expect(model).toMatchObject({
      enabled: true, lifecycle: "migration-required", backendState: "Unknown",
      runtime: { activeVersion: null }, dnsName: null, migrationRequired: true,
    });
    expect(daemonControlsBlocked(model)).toBe(true);
  });

  it("retains the admin name even when IPs are null", () => {
    const data = { ...running, tailscale: { ...running.tailscale, Self: { ...running.tailscale.Self, TailscaleIPs: null } } };
    expect(parseRuntimeStatus(JSON.stringify(data)).dnsName).toBe("pkx110.tail10670e.ts.net");
  });

  it("parses opt-in system-wide DNS state and tolerates older status", () => {
    const empty = { fallback: false, target: null, privateResolver: false, vpn: null };
    expect(parseRuntimeStatus(JSON.stringify(running)).systemDns).toEqual({ enabled: false, applied: false, privateDns: null, ...empty });
    expect(parseRuntimeStatus(JSON.stringify(degraded)).systemDns).toEqual({ enabled: true, applied: false, privateDns: null, ...empty });
    const strict = { ...structuredClone(running), systemDns: { enabled: true, applied: true, privateDns: "hostname" } };
    expect(parseRuntimeStatus(JSON.stringify(strict)).systemDns?.privateDns).toBe("hostname");
    const unknownMode = { ...structuredClone(running), systemDns: { enabled: true, applied: true, privateDns: "dot" } };
    expect(() => parseRuntimeStatus(JSON.stringify(unknownMode))).toThrow("Invalid runtime status");
    const legacy = structuredClone(running);
    delete (legacy as { systemDns?: unknown }).systemDns;
    expect(parseRuntimeStatus(JSON.stringify(legacy)).systemDns).toBeNull();
    const invalid = { ...structuredClone(running), systemDns: { enabled: "yes", applied: true } };
    expect(() => parseRuntimeStatus(JSON.stringify(invalid))).toThrow("Invalid runtime status");
  });

  it("parses the 4.1.0 resolver, VPN and advanced fields", () => {
    const model = parseRuntimeStatus(JSON.stringify(advanced));
    expect(model.systemDns).toEqual({ enabled: true, applied: true, fallback: false, privateDns: "off", target: "100.64.0.6", privateResolver: true, vpn: "tun0" });
    expect(model.advanced).toEqual({ dnsScope: "all", dnsVpn: "skip", dnsOutage: "fallback", taildropMobile: "allow", workProfile: true });
    expect(model.controlURL).toBe("https://headscale.example.com");
  });

  it("parses the resolver-outage fallback state and setting", () => {
    const down = { ...advanced, systemDns: { ...advanced.systemDns, applied: false, fallback: true },
      advanced: { ...advanced.advanced, dnsOutage: "block" } };
    const model = parseRuntimeStatus(JSON.stringify(down));
    expect(model.systemDns).toMatchObject({ enabled: true, applied: false, fallback: true });
    expect(model.advanced?.dnsOutage).toBe("block");
  });

  it("treats absent or null new fields as an older module", () => {
    expect(parseRuntimeStatus(JSON.stringify(running)).advanced).toBeNull();
    expect(parseRuntimeStatus(JSON.stringify({ ...advanced, advanced: null })).advanced).toBeNull();
    const nulls = { ...advanced, systemDns: { enabled: true, applied: true, target: null, vpn: null } };
    expect(parseRuntimeStatus(JSON.stringify(nulls)).systemDns).toMatchObject({ target: null, vpn: null, privateResolver: false });
    const partial = { ...advanced, advanced: { dnsVpn: "redirect" } };
    expect(parseRuntimeStatus(JSON.stringify(partial)).advanced).toEqual({ dnsScope: "all", dnsVpn: "redirect", dnsOutage: "fallback", taildropMobile: "allow", workProfile: false });
  });

  it.each([
    { schemaVersion: 1 }, { lifecycle: "fictional" }, { runtime: {} },
    { taildrop: undefined }, { taildrop: { directory: 42, receiver: "running" } },
    { taildrop: { directory: "/sdcard/Download", receiver: "unhealthy" } },
    { diagnostics: [{ code: "x", severity: "fatal", message: "bad" }] },
    { tailscale: { BackendState: "Running", Health: [42] } },
    { advanced: { dnsScope: "everyone" } }, { advanced: { dnsVpn: true } }, { advanced: { dnsOutage: "ignore" } }, { advanced: { workProfile: "yes" } }, { advanced: [] },
    { systemDns: { enabled: true, applied: true, target: 6 } }, { systemDns: { enabled: true, applied: true, privateResolver: "yes" } },
    { systemDns: { enabled: true, applied: false, fallback: "yes" } },
  ])("rejects malformed schema fields: %j", (change) => {
    expect(() => parseRuntimeStatus(JSON.stringify({ ...advanced, ...change }))).toThrow("Invalid runtime status");
  });
});
