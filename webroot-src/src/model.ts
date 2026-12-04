export type ComponentState = "running" | "stopped" | "unknown";
const LIFECYCLES = ["disabled", "stopped", "starting", "running", "degraded", "failed", "migration-required"] as const;
export type Lifecycle = typeof LIFECYCLES[number];

export interface Diagnostic {
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
  detail: string | null;
}

export interface RuntimeComponents {
  supervisor: ComponentState;
  daemon: ComponentState;
  dataPlane: ComponentState;
  web: ComponentState;
}

export type DnsScope = "all" | "personal" | "work";
export type DnsVpn = "skip" | "redirect";
export type DnsOutage = "fallback" | "block";
export type TaildropMobile = "allow" | "refuse";

export interface AdvancedSettings {
  dnsScope: DnsScope;
  dnsVpn: DnsVpn;
  dnsOutage: DnsOutage;
  taildropMobile: TaildropMobile;
  workProfile: boolean;
}

export interface SystemDns {
  enabled: boolean;
  applied: boolean;
  /** The redirect is lifted because the tailnet resolver does not answer. */
  fallback: boolean;
  privateDns: "off" | "opportunistic" | "hostname" | null;
  /** IPv4 resolver the redirect targets; null when unknown or unreported. */
  target: string | null;
  /** The resolver is reachable only through the tailnet or LAN. */
  privateResolver: boolean;
  /** Active non-Tailscale VPN interface, or null. */
  vpn: string | null;
}

export interface RuntimeStatus {
  schemaVersion: 2;
  enabled: boolean;
  lifecycle: Lifecycle;
  mode: "native" | "userspace";
  panelURL: string;
  /** MagicDNS name without the trailing dot, else the reported host name. */
  dnsName: string | null;
  backendState: string;
  ipv4: string | null;
  ipv6: string | null;
  acceptRoutes: boolean | null;
  acceptDNS: boolean | null;
  systemDns: SystemDns | null;
  /** Absent on modules older than 4.1.0. */
  advanced: AdvancedSettings | null;
  exitNode: string | null;
  controlURL: string | null;
  moduleVersion: string;
  tailscaleVersion: string;
  components: RuntimeComponents;
  runtime: { activeVersion: string | null; stagedVersion: string | null; previousVersion: string | null };
  taildrop: { directory: string; receiver: ComponentState };
  diagnostics: Diagnostic[];
  health: string[];
  migrationRequired: boolean;
  awaitingEnable: boolean;
}

type JsonObject = Record<string, unknown>;

function invalid(): never {
  throw new Error("Invalid runtime status");
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(object: JsonObject, key: string): string {
  const value = object[key];
  return typeof value === "string" ? value : invalid();
}

function requireComponent(value: unknown): ComponentState {
  return value === "running" || value === "stopped" || value === "unknown" ? value : invalid();
}

function nullableString(value: unknown): string | null {
  if (value !== null && typeof value !== "string") invalid();
  return value;
}

function optionalString(value: unknown): string | null {
  return value === undefined ? null : nullableString(value);
}

function stringList(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) invalid();
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  if (value === undefined) return fallback;
  return allowed.includes(value as T) ? value as T : invalid();
}

function parseSystemDns(raw: unknown): SystemDns | null {
  if (raw === undefined) return null;
  if (!isObject(raw) || typeof raw.enabled !== "boolean" || typeof raw.applied !== "boolean") invalid();
  const privateDns = raw.privateDns;
  if (privateDns !== undefined && privateDns !== "off" && privateDns !== "opportunistic" && privateDns !== "hostname") invalid();
  if (raw.privateResolver !== undefined && typeof raw.privateResolver !== "boolean") invalid();
  if (raw.fallback !== undefined && typeof raw.fallback !== "boolean") invalid();
  return {
    enabled: raw.enabled,
    applied: raw.applied,
    fallback: raw.fallback === true,
    privateDns: privateDns ?? null,
    target: optionalString(raw.target) || null,
    privateResolver: raw.privateResolver === true,
    vpn: optionalString(raw.vpn) || null,
  };
}

function parseAdvanced(raw: unknown): AdvancedSettings | null {
  if (raw === undefined || raw === null) return null;
  if (!isObject(raw)) invalid();
  if (raw.workProfile !== undefined && typeof raw.workProfile !== "boolean") invalid();
  return {
    dnsScope: oneOf(raw.dnsScope, ["all", "personal", "work"] as const, "all"),
    dnsVpn: oneOf(raw.dnsVpn, ["skip", "redirect"] as const, "skip"),
    dnsOutage: oneOf(raw.dnsOutage, ["fallback", "block"] as const, "fallback"),
    taildropMobile: oneOf(raw.taildropMobile, ["allow", "refuse"] as const, "allow"),
    workProfile: raw.workProfile === true,
  };
}

export function parseRuntimeStatus(input: string): RuntimeStatus {
  try {
    const raw: unknown = JSON.parse(input);
    if (!isObject(raw) || raw.schemaVersion !== 2 || typeof raw.enabled !== "boolean" || !isObject(raw.components) || !isObject(raw.runtime) || !isObject(raw.taildrop)) invalid();
    if (!LIFECYCLES.includes(raw.lifecycle as Lifecycle) || !Array.isArray(raw.diagnostics)) invalid();
    const lifecycle = raw.lifecycle as Lifecycle;
    const diagnostics: Diagnostic[] = raw.diagnostics.map((item: unknown) => {
      if (!isObject(item) || !["info", "warning", "error"].includes(String(item.severity))) invalid();
      const detail = item.detail === undefined ? null : requireString(item, "detail");
      return { code: requireString(item, "code"), severity: item.severity as Diagnostic["severity"], message: requireString(item, "message"), detail };
    });
    const runtime = {
      activeVersion: nullableString(raw.runtime.activeVersion),
      stagedVersion: nullableString(raw.runtime.stagedVersion),
      previousVersion: nullableString(raw.runtime.previousVersion),
    };
    const mode = raw.mode;
    if (mode !== "native" && mode !== "userspace") invalid();
    const components: RuntimeComponents = {
      supervisor: requireComponent(raw.components.supervisor),
      daemon: requireComponent(raw.components.daemon),
      dataPlane: requireComponent(raw.components.dataPlane),
      web: requireComponent(raw.components.web),
    };

    let backendState = raw.enabled ? "Unknown" : "Stopped";
    let dnsName: string | null = null;
    let ipv4: string | null = null;
    let ipv6: string | null = null;
    let health: string[] = [];
    if (raw.tailscale !== null) {
      if (!isObject(raw.tailscale)) invalid();
      backendState = requireString(raw.tailscale, "BackendState");
      health = stringList(raw.tailscale.Health);
      const self = raw.tailscale.Self;
      if (self !== null && self !== undefined) {
        if (!isObject(self)) invalid();
        const hostName = requireString(self, "HostName");
        const dnsNameValue = self.DNSName;
        if (dnsNameValue !== undefined && typeof dnsNameValue !== "string") invalid();
        const ips = stringList(self.TailscaleIPs);
        dnsName = dnsNameValue?.replace(/\.$/, "") || hostName || null;
        ipv4 = ips.find((value) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) ?? null;
        ipv6 = ips.find((value) => value.includes(":")) ?? null;
      }
    }

    let acceptRoutes: boolean | null = null;
    let acceptDNS: boolean | null = null;
    let exitNode: string | null = null;
    let controlURL: string | null = null;
    if (raw.prefs !== null) {
      if (!isObject(raw.prefs) || typeof raw.prefs.RouteAll !== "boolean" || typeof raw.prefs.CorpDNS !== "boolean") invalid();
      acceptRoutes = raw.prefs.RouteAll;
      acceptDNS = raw.prefs.CorpDNS;
      const exitNodeID = raw.prefs.ExitNodeID;
      if (typeof exitNodeID !== "string") invalid();
      exitNode = exitNodeID || null;
      if (raw.prefs.ControlURL !== undefined) controlURL = nullableString(raw.prefs.ControlURL);
    }

    const webListen = raw.webListen ?? "127.0.0.1:8088";
    if (typeof webListen !== "string" || !/^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(webListen) || Number(webListen.split(":")[1]) > 65535) invalid();
    return {
      schemaVersion: 2,
      enabled: raw.enabled,
      lifecycle,
      mode,
      panelURL: `http://${webListen}/`,
      dnsName,
      backendState,
      ipv4,
      ipv6,
      acceptRoutes,
      acceptDNS,
      systemDns: parseSystemDns(raw.systemDns),
      advanced: parseAdvanced(raw.advanced),
      exitNode,
      controlURL,
      moduleVersion: requireString(raw, "moduleVersion"),
      tailscaleVersion: requireString(raw, "tailscaleVersion"),
      components,
      runtime,
      taildrop: { directory: requireString(raw.taildrop, "directory"), receiver: requireComponent(raw.taildrop.receiver) },
      diagnostics,
      health,
      migrationRequired: lifecycle === "migration-required" || diagnostics.some((item) => item.code === "migration-required"),
      awaitingEnable: diagnostics.some((item) => item.code === "migration-awaiting-enable"),
    };
  } catch {
    throw new Error("Invalid runtime status");
  }
}

/** Sign-in, DNS and folder changes need the owned daemon and a settled identity (companion: daemonControlsBlocked). */
export function daemonControlsBlocked(status: RuntimeStatus): boolean {
  return !status.enabled || status.components.daemon !== "running" || status.migrationRequired || status.awaitingEnable;
}
