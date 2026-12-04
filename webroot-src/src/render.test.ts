import { afterEach, describe, expect, it } from "vitest";
import running from "./fixtures/running.json";
import degraded from "./fixtures/degraded.json";
import migration from "./fixtures/migration-required.json";
import stopped from "./fixtures/stopped.json";
import advanced from "./fixtures/advanced.json";
import { parseRuntimeStatus } from "./model";
import { buildUI } from "./render";
import { parseEngineStatus } from "./engine";
import { setLanguage } from "./i18n";

afterEach(() => setLanguage("en"));

function mount(data: unknown) {
  const root = document.createElement("div");
  const ui = buildUI(root);
  ui.renderStatus(parseRuntimeStatus(JSON.stringify(data)), { stale: null });
  return { root, ui };
}

const action = (root: HTMLElement, name: string) => root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`);
/** Hidden within its view; which view is on screen is the controller's concern. */
const visible = (element: Element | null) => {
  for (let node = element as HTMLElement | null; node && !node.classList.contains("view"); node = node.parentElement) if (node.hidden) return false;
  return element !== null;
};

describe("service card", () => {
  it("mirrors the companion headline, DNS name and fact rows", () => {
    const { root } = mount(advanced);
    expect(root.querySelector("h1")?.textContent).toBe("TailMate");
    expect(root.querySelector(".headline")?.textContent).toBe("Connected");
    expect(root.querySelector(".dot")?.getAttribute("data-tone")).toBe("accent");
    expect(root.querySelector(".subtitle")?.textContent).toBe("pkx110.tail10670e.ts.net");
    const facts = [...root.querySelectorAll(".status-card .fact")].map((row) => row.textContent);
    expect(facts).toEqual([
      "Tailscale IP100.64.10.20", "IPv6fd7a:115c:a1e0::1", "TaildropRunning · /sdcard/Download",
      "DNSTailscale for all apps", "ModeNative TUN", "Module4.1.0_tailscale1.104.7",
    ]);
    expect([...root.querySelectorAll(".tool-title")].map((item) => item.textContent)).toEqual(["Module settings", "Open full panel", "Logs", "Diagnostic records"]);
  });

  it.each([
    [stopped, "Disabled"], [migration, "Migration required"], [{ ...running, tailscale: { BackendState: "NeedsLogin", Self: null, Health: [] } }, "Sign-in required"],
    [{ ...running, lifecycle: "failed" }, "Not running"],
  ])("labels state like the companion", (data, label) => {
    expect(mount(data).root.querySelector(".headline")?.textContent).toBe(label);
  });

  it("renders status text without interpreting markup", () => {
    const data = structuredClone(running);
    data.tailscale.Self.DNSName = '<img src=x onerror="alert(1)">';
    const { root } = mount({ ...data, taildrop: { directory: "/sdcard/<img src=x>/下载", receiver: "stopped" } });
    expect(root.querySelector("img")).toBeNull();
    expect(root.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("shows only warnings and errors as callouts, expandable when they carry detail", () => {
    const markup = '<img src=x onerror="alert(1)">';
    const data = { ...degraded, diagnostics: [
      { code: "upstream-health", severity: "warning", message: "Tailscale reports health warnings" },
      { code: "system-dns-other-module", severity: "warning", message: "Another DNS redirect", detail: `Chain TS_DNS_ENFORCE: dormant\n${markup}` },
      { code: "login-required", severity: "info", message: "info only" },
      { code: "plain", severity: "error", message: markup },
    ] };
    const { root } = mount(data);
    expect(root.textContent).not.toContain("info only");
    expect(root.querySelector("img")).toBeNull();
    const conflict = root.querySelector<HTMLButtonElement>('[data-callout="system-dns-other-module"]')!;
    expect(conflict.getAttribute("aria-expanded")).toBe("false");
    expect(visible(root.querySelector(".callout-detail pre"))).toBe(false);
    conflict.click();
    expect(conflict.getAttribute("aria-expanded")).toBe("true");
    expect(root.textContent).toContain("TailMate never edits these rules");
    expect([...root.querySelectorAll(".callout-detail pre")].map((pre) => pre.textContent)).toContain(`Chain TS_DNS_ENFORCE: dormant\n${markup}`);
    root.querySelector<HTMLButtonElement>('[data-callout="upstream-health"]')!.click();
    expect(root.textContent).toContain("DNS server is unreachable");
    expect(root.querySelector('.callout[data-tone="error"]')?.tagName).toBe("P");
  });

  it("keeps a callout expanded when the same status is patched in again", () => {
    const data = { ...running, diagnostics: [{ code: "private-dns-strict", severity: "warning", message: "Private DNS bypasses" }], systemDns: { enabled: true, applied: true, privateDns: "hostname" } };
    const { root, ui } = mount(data);
    root.querySelector<HTMLButtonElement>('[data-callout="private-dns-strict"]')!.click();
    const before = root.querySelector(".alerts")!.firstChild;
    ui.renderStatus(parseRuntimeStatus(JSON.stringify(data)), { stale: null });
    expect(root.querySelector(".alerts")!.firstChild).toBe(before);
    expect(visible(root.querySelector('.alerts [data-action="private-dns-off"]'))).toBe(true);
  });

  it("marks cached status as stale until confirmed", () => {
    const root = document.createElement("div");
    const ui = buildUI(root);
    ui.renderStatus(parseRuntimeStatus(JSON.stringify(running)), { stale: "cached" });
    expect(visible(root.querySelector(".stale"))).toBe(true);
    ui.renderStatus(parseRuntimeStatus(JSON.stringify(running)), { stale: null });
    expect(visible(root.querySelector(".stale"))).toBe(false);
  });

  it("enables only the controls the state permits", () => {
    let { root } = mount(stopped);
    expect(action(root, "enable")!.disabled).toBe(false);
    expect(action(root, "disable")!.disabled).toBe(true);
    expect(action(root, "restart")!.disabled).toBe(true);
    ({ root } = mount(migration));
    expect(action(root, "enable")!.disabled).toBe(true);
    expect(action(root, "restart")!.disabled).toBe(true);
    expect(visible(action(root, "migrate-legacy"))).toBe(true);
    ({ root } = mount({ ...migration, lifecycle: "stopped", diagnostics: [{ code: "migration-awaiting-enable", severity: "info", message: "Explicit enable required" }] }));
    expect(action(root, "enable")!.disabled).toBe(false);
    expect(action(root, "open-panel")!.disabled).toBe(true);
    expect(visible(action(root, "migrate-legacy"))).toBe(false);
  });
});

describe("module settings", () => {
  it("fills sign-in and folder fields and hides Taildrop until migration completes", () => {
    const { root } = mount(advanced);
    expect(root.querySelector<HTMLInputElement>("#login-server")!.value).toBe("https://headscale.example.com");
    expect(root.querySelector<HTMLInputElement>("#taildrop-directory")!.value).toBe("/sdcard/Download");
    expect(root.querySelector('label[for="taildrop-directory"]')?.textContent).toBe("Destination folder");
    expect(visible(root.querySelector("form[data-taildrop]"))).toBe(true);
    expect(visible(mount(migration).root.querySelector("form[data-taildrop]"))).toBe(false);
  });

  it("uses real switches with the contract explanations", () => {
    const { root } = mount(advanced);
    const accept = root.querySelector<HTMLInputElement>('[data-switch="accept-dns"]')!;
    const system = root.querySelector<HTMLInputElement>('[data-switch="system-dns"]')!;
    expect(accept.getAttribute("role")).toBe("switch");
    expect(accept.checked).toBe(true);
    expect(system.checked).toBe(true);
    expect(root.textContent).toContain("Required for the option below.");
    expect(root.textContent).toContain("apps with built-in DNS-over-HTTPS bypass it.");
    expect(root.textContent).toContain("Android Private DNS: off");
  });

  it("blocks daemon settings while the daemon is not running", () => {
    const { root } = mount({ ...running, components: { ...running.components, daemon: "stopped" } });
    expect(root.querySelector<HTMLInputElement>('[data-switch="accept-dns"]')!.disabled).toBe(true);
    expect(root.querySelector<HTMLInputElement>("#login-server")!.disabled).toBe(true);
    expect(root.textContent).toContain("wait for tailscaled to run");
  });

  it("explains enabled-but-unapplied DNS and offers the staged runtime", () => {
    const { root } = mount(degraded);
    expect(visible([...root.querySelectorAll(".help")].find((item) => item.textContent?.includes("enabled but not applied")) ?? null)).toBe(true);
    expect(root.textContent).toContain("2.0.0-beta.2");
    expect(root.textContent).toContain("the staged files alone do not mean the runtime needs a reboot");
    expect(visible(action(root, "apply-staged"))).toBe(true);
  });

  it("shows advanced options with the resolver and private-address sentence", () => {
    const { root } = mount(advanced);
    expect(root.textContent).toContain("For power users.");
    expect(root.querySelector<HTMLInputElement>('input[name="dnsScope"][value="all"]')!.checked).toBe(true);
    expect(visible(root.querySelector('input[name="dnsScope"][value="work"]'))).toBe(true);
    expect(root.textContent).toContain("your tailnet resolver (100.64.0.6).");
    expect(root.textContent).toContain("Your resolver is a private address");
    expect(root.querySelector<HTMLInputElement>('[data-switch="dns-vpn"]')!.checked).toBe(false);
    expect(root.querySelector<HTMLInputElement>('[data-switch="taildrop-mobile"]')!.checked).toBe(false);
  });

  it("hides work-profile scopes without a work profile and the private sentence for public resolvers", () => {
    const data = { ...advanced, advanced: { ...advanced.advanced, workProfile: false }, systemDns: { ...advanced.systemDns, target: "9.9.9.9", privateResolver: false } };
    const { root } = mount(data);
    expect(visible(root.querySelector('input[name="dnsScope"][value="work"]'))).toBe(false);
    expect(visible(root.querySelector('input[name="dnsScope"][value="personal"]'))).toBe(false);
    expect(root.textContent).toContain("(9.9.9.9)");
    expect(root.textContent).not.toContain("Your resolver is a private address");
  });

  it("explains the resolver-outage fallback instead of the stopped-daemon note", () => {
    const down = { ...advanced, systemDns: { ...advanced.systemDns, applied: false, fallback: true },
      advanced: { ...advanced.advanced, dnsOutage: "block" } };
    const { root } = mount(down);
    const notes = [...root.querySelectorAll("p.help")];
    expect(visible(notes.find((p) => p.textContent?.startsWith("Your tailnet resolver is not answering")) ?? null)).toBe(true);
    expect(visible(notes.find((p) => p.textContent?.startsWith("System-wide DNS is enabled but not applied")) ?? null)).toBe(false);
    expect(root.textContent).toContain("Android DNS (tailnet resolver down)");
    expect(root.querySelector<HTMLInputElement>('[data-switch="dns-outage"]')!.checked).toBe(true);
  });

  it("hides the advanced card for older modules", () => {
    expect(visible(mount(running).root.querySelector('[data-switch="dns-vpn"]'))).toBe(false);
  });

  it("renders the language selector in both languages", () => {
    setLanguage("zh-CN");
    const { root } = mount(advanced);
    expect(root.querySelector<HTMLSelectElement>("[data-language]")!.value).toBe("zh-CN");
    expect(root.textContent).toContain("供高级用户使用");
    expect(root.querySelector(".headline")?.textContent).toBe("已连接");
  });
});

describe("engine card", () => {
  it("only offers applying a verified staged version", () => {
    const { root, ui } = mount(running);
    ui.renderEngine(parseEngineStatus('{"current":"1.104.2","latest":"1.106.0","staged":"","updatePolicy":"engine"}'));
    expect(visible(action(root, "engine-prepare"))).toBe(true);
    expect(visible(action(root, "engine-apply"))).toBe(false);
    ui.renderEngine(parseEngineStatus('{"current":"1.104.2","latest":"1.106.0","staged":"1.106.0","updatePolicy":"engine"}'));
    expect(visible(action(root, "engine-apply"))).toBe(true);
  });

  it.each(["en", "zh-CN"] as const)("explains full-module updates in %s without offering standalone engine actions", (language) => {
    setLanguage(language);
    const { root, ui } = mount(running);
    ui.renderEngine(parseEngineStatus('{"current":"1.104.2","latest":"1.106.0","staged":"1.106.0","updatePolicy":"module"}'));
    expect(root.textContent).toContain(language === "en" ? "update the full module" : "更新整个模块");
    expect(root.textContent).toContain("1.106.0");
    expect(root.textContent).not.toContain(language === "en" ? "Verified and ready to install" : "已校验待安装");
    expect(visible(action(root, "engine-check"))).toBe(true);
    expect(visible(action(root, "engine-prepare"))).toBe(false);
    expect(visible(action(root, "engine-apply"))).toBe(false);
  });
});

describe("text view", () => {
  it("renders logs as text", () => {
    const { root, ui } = mount(running);
    ui.renderText("<script>bad()</script>");
    expect(root.querySelector("script")).toBeNull();
    expect(root.querySelector(".output")?.textContent).toBe("<script>bad()</script>");
  });
});
