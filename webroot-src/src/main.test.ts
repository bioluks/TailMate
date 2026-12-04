import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exec, toast } from "kernelsu";
import running from "./fixtures/running.json";
import degraded from "./fixtures/degraded.json";
import migration from "./fixtures/migration-required.json";
import stopped from "./fixtures/stopped.json";
import advanced from "./fixtures/advanced.json";

vi.mock("kernelsu", () => ({ exec: vi.fn(), toast: vi.fn() }));
interface TestCommandResult { stdout: string; stderr: string; errno: number }
const result = (stdout: string, errno = 0): TestCommandResult => ({ stdout, stderr: "", errno });
const button = (action: string) => document.querySelector<HTMLButtonElement>(`#app [data-action="${action}"]`)!;
const toggle = (name: string) => document.querySelector<HTMLInputElement>(`[data-switch="${name}"]`)!;
const input = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
const commands = () => vi.mocked(exec).mock.calls.map(([command]) => command.split(" ").at(-1));
const settled = async () => vi.waitFor(() => expect(document.querySelector("#app")?.getAttribute("aria-busy")).toBe("false"));
const visible = (element: Element | null) => {
  for (let node = element as HTMLElement | null; node; node = node.parentElement) if (node.hidden) return false;
  return element !== null;
};

// main.ts runs its startup on import; each test re-imports it after resetModules to boot a fresh app.
async function boot(data: unknown = running) {
  vi.mocked(exec).mockResolvedValue(result(JSON.stringify(data)));
  await import("./main");
  await settled();
}

async function openSettings() {
  vi.mocked(exec).mockResolvedValueOnce(result('{"current":"1.104.2","latest":"","staged":"","updatePolicy":"engine"}'));
  button("open-settings").click();
  await settled();
}

function flip(element: HTMLInputElement) {
  element.click();
}

function submit(selector: string) {
  document.querySelector(selector)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  localStorage.clear();
  document.body.innerHTML = '<main id="app"></main>';
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("startup and navigation", () => {
  it("draws the cached status at once, marks it stale, then confirms it", async () => {
    localStorage.setItem("tm-status", JSON.stringify(advanced));
    const status = Promise.withResolvers<TestCommandResult>();
    vi.mocked(exec).mockReturnValueOnce(status.promise);
    await import("./main");
    expect(document.querySelector(".headline")?.textContent).toBe("Connected");
    expect(visible(document.querySelector(".stale"))).toBe(true);
    expect(button("restart").disabled).toBe(false);
    status.resolve(result(JSON.stringify(stopped)));
    await settled();
    expect(document.querySelector(".headline")?.textContent).toBe("Disabled");
    expect(visible(document.querySelector(".stale"))).toBe(false);
    expect(localStorage.getItem("tm-status")).toBe(JSON.stringify(stopped));
  });

  it("ignores an unreadable cache", async () => {
    localStorage.setItem("tm-status", "{broken");
    await boot();
    expect(document.querySelector(".headline")?.textContent).toBe("Connected");
  });

  it("opens Module settings without re-reading fresh status, then returns", async () => {
    await boot();
    await openSettings();
    expect(commands()).toEqual(["status-json", "engine-status"]);
    expect(document.querySelector("h1")?.textContent).toBe("Module settings");
    expect(visible(document.querySelector("form[data-server]"))).toBe(true);
    button("back").click();
    await vi.waitFor(() => expect(document.querySelector("h1")?.textContent).toBe("TailMate"));
    await settled();
    expect(commands()).toEqual(["status-json", "engine-status"]);
  });

  it("re-reads status on navigation once it is older than five seconds", async () => {
    await boot();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6_000);
    await openSettings();
    expect(commands()).toContain("status-json");
    expect(commands().filter((command) => command === "status-json")).toHaveLength(2);
  });

  it("shows malformed status as an error with a usable retry", async () => {
    vi.mocked(exec).mockResolvedValue(result("not json"));
    await import("./main");
    await settled();
    expect(document.body.textContent).toContain("Invalid runtime status");
    expect(button("refresh").disabled).toBe(false);
  });

  it("keeps the last status and marks it stale when a refresh fails", async () => {
    await boot();
    vi.mocked(exec).mockResolvedValueOnce(result("status failed", 1));
    button("refresh").click();
    await settled();
    expect(document.querySelector(".headline")?.textContent).toBe("Connected");
    expect(document.querySelector(".stale")?.textContent).toContain("refresh failed");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("status failed");
  });
});

describe("service controls", () => {
  it("confirms restart and disables only the service buttons while it runs", async () => {
    await boot();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const restart = Promise.withResolvers<TestCommandResult>();
    vi.mocked(exec).mockClear();
    vi.mocked(exec).mockReturnValueOnce(restart.promise);
    button("restart").click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(button("restart").disabled).toBe(true);
    expect(button("disable").disabled).toBe(true);
    expect(button("open-settings").disabled).toBe(false);
    expect(button("logs").disabled).toBe(false);
    restart.resolve(result("restarted"));
    await settled();
    expect(commands()).toEqual(["restart", "status-json"]);
    expect(button("restart").disabled).toBe(false);
  });

  it("restores buttons after a failing command without losing the dashboard", async () => {
    await boot();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(exec).mockResolvedValueOnce(result("restart failed", 1));
    button("restart").click();
    await settled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("restart failed");
    expect(button("restart").disabled).toBe(false);
    expect(button("refresh").disabled).toBe(false);
    expect(document.querySelector(".headline")?.textContent).toBe("Connected");
  });

  it("keeps intrinsic disabled controls disabled after failure", async () => {
    await boot(stopped);
    vi.mocked(exec).mockResolvedValueOnce(result("enable failed", 1));
    button("enable").click();
    await settled();
    expect(button("enable").disabled).toBe(false);
    expect(button("restart").disabled).toBe(true);
    expect(button("disable").disabled).toBe(true);
  });

  it("recovers buttons after a mutation callback exceeds its deadline", async () => {
    await boot();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.useFakeTimers();
    vi.mocked(exec).mockReturnValueOnce(new Promise(() => {}));
    button("restart").click();
    expect(button("restart").disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(button("restart").disabled).toBe(false);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("timed out");
  });

  it("does not run a disable the user cancels", async () => {
    await boot();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    vi.mocked(exec).mockClear();
    button("disable").click();
    await settled();
    expect(commands()).toEqual([]);
  });
});

describe("module settings", () => {
  it("switches language without dropping form drafts or re-executing commands", async () => {
    await boot();
    await openSettings();
    input("login-server").value = "https://draft.example.com";
    input("login-server").dispatchEvent(new Event("input", { bubbles: true }));
    input("taildrop-directory").value = "/sdcard/草稿/It's mine";
    input("taildrop-directory").dispatchEvent(new Event("input", { bubbles: true }));
    const calls = vi.mocked(exec).mock.calls.length;
    const select = document.querySelector<HTMLSelectElement>("[data-language]")!;
    select.value = "zh-CN";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(input("login-server").value).toBe("https://draft.example.com");
    expect(input("taildrop-directory").value).toBe("/sdcard/草稿/It's mine");
    expect(document.querySelector('label[for="taildrop-directory"]')?.textContent).toBe("保存文件夹");
    expect(document.querySelector("h1")?.textContent).toBe("模块设置");
    expect(document.querySelector<HTMLSelectElement>("[data-language]")!.value).toBe("zh-CN");
    expect(vi.mocked(exec).mock.calls).toHaveLength(calls);
    button("back").click();
    await vi.waitFor(() => expect(document.querySelector(".headline")?.textContent).toBe("已连接"));
  });

  it("keeps a draft through a status refresh", async () => {
    await boot();
    await openSettings();
    input("taildrop-directory").value = "/sdcard/Draft";
    input("taildrop-directory").dispatchEvent(new Event("input", { bubbles: true }));
    button("reload").click();
    await settled();
    expect(input("taildrop-directory").value).toBe("/sdcard/Draft");
  });

  it("saves a Taildrop folder, busying only that form, and uses refreshed status", async () => {
    await boot();
    await openSettings();
    const directory = "/sdcard/下载/It's mine";
    input("taildrop-directory").value = directory;
    const updated = { ...running, taildrop: { directory, receiver: "running" } };
    const save = Promise.withResolvers<TestCommandResult>();
    vi.mocked(exec).mockClear();
    vi.mocked(exec).mockReturnValueOnce(save.promise).mockResolvedValueOnce(result(JSON.stringify(updated)));
    const confirm = vi.spyOn(window, "confirm");
    submit("form[data-taildrop]");
    expect(input("taildrop-directory").disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>("form[data-taildrop] button")!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>("form[data-server] button")!.disabled).toBe(false);
    expect(button("restart").disabled).toBe(false);
    save.resolve(result(`Taildrop folder saved: ${directory}`));
    await settled();
    expect(input("taildrop-directory").value).toBe(directory);
    expect(input("taildrop-directory").disabled).toBe(false);
    expect(document.querySelector('[role="status"]')?.textContent).toContain("Taildrop folder saved");
    expect(commands()).toEqual(["taildrop-save-dir", "status-json"]);
    expect(confirm).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalled();
  });

  it("keeps the folder draft and recovers controls after a rejected destination", async () => {
    await boot();
    await openSettings();
    input("taildrop-directory").value = "/sdcard/Unavailable";
    vi.mocked(exec).mockClear();
    vi.mocked(exec).mockResolvedValueOnce(result("Destination is not writable; files remain in the inbox", 1));
    submit("form[data-taildrop]");
    await settled();
    expect(input("taildrop-directory").value).toBe("/sdcard/Unavailable");
    expect(input("taildrop-directory").disabled).toBe(false);
    expect(document.querySelector<HTMLButtonElement>("form[data-taildrop] button")!.disabled).toBe(false);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("not writable");
    expect(vi.mocked(exec)).toHaveBeenCalledOnce();
  });

  it("rejects an invalid folder before any command", async () => {
    await boot();
    await openSettings();
    input("taildrop-directory").value = "/data/adb";
    vi.mocked(exec).mockClear();
    submit("form[data-taildrop]");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("shared-storage folder");
    expect(exec).not.toHaveBeenCalled();
  });

  it("confirms a server change and never renders an executable auth URL", async () => {
    await boot();
    await openSettings();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    submit("form[data-server]");
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockReturnValue(true);
    vi.mocked(exec).mockResolvedValueOnce(result(JSON.stringify({ controlURL: "https://example.com", authURL: "javascript:alert(1)" })));
    submit("form[data-server]");
    await settled();
    expect(document.querySelector(".login-result a")).toBeNull();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>("form[data-server] button")!.disabled).toBe(false);
  });

  it("shows a safe sign-in link after connecting", async () => {
    await boot();
    await openSettings();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(exec).mockResolvedValueOnce(result(JSON.stringify({ controlURL: "https://hs.example.com", authURL: "https://hs.example.com/register/abc" })));
    input("login-server").value = "https://hs.example.com/";
    submit("form[data-server]");
    await settled();
    expect(document.querySelector<HTMLAnchorElement>(".login-result a")?.href).toBe("https://hs.example.com/register/abc");
  });

  it("flips Tailscale DNS optimistically and keeps it after the module confirms", async () => {
    await boot(running);
    await openSettings();
    const dns = toggle("accept-dns");
    expect(dns.checked).toBe(false);
    const enable = Promise.withResolvers<TestCommandResult>();
    vi.mocked(exec).mockClear();
    vi.mocked(exec).mockReturnValueOnce(enable.promise).mockResolvedValueOnce(result(JSON.stringify({ ...running, prefs: { ...running.prefs, CorpDNS: true } })));
    flip(dns);
    expect(dns.checked).toBe(true);
    expect(dns.disabled).toBe(true);
    expect(toggle("system-dns").disabled).toBe(false);
    enable.resolve(result(""));
    await settled();
    expect(commands()).toEqual(["enable-dns", "status-json"]);
    expect(dns.checked).toBe(true);
    expect(dns.disabled).toBe(false);
    expect(toast).toHaveBeenCalledWith("Tailscale DNS enabled");
  });

  it("rolls a switch back when its command fails", async () => {
    await boot(running);
    await openSettings();
    vi.mocked(exec).mockResolvedValueOnce(result("The tailnet has no IPv4 DNS nameserver", 1));
    flip(toggle("system-dns"));
    expect(toggle("system-dns").checked).toBe(true);
    await settled();
    expect(toggle("system-dns").checked).toBe(false);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("no IPv4 DNS nameserver");
  });

  it("confirms turning Private DNS off", async () => {
    await boot({ ...running, systemDns: { enabled: true, applied: true, privateDns: "hostname" } });
    await openSettings();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    vi.mocked(exec).mockClear();
    document.querySelector<HTMLButtonElement>('.sub-block [data-action="private-dns-off"]')!.click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(exec).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    document.querySelector<HTMLButtonElement>('.sub-block [data-action="private-dns-off"]')!.click();
    await settled();
    expect(commands()).toEqual(["private-dns-off", "status-json"]);
  });

  it("saves advanced settings through set-advanced with one stdin line", async () => {
    await boot(advanced);
    await openSettings();
    vi.mocked(exec).mockClear();
    const updated = { ...advanced, advanced: { ...advanced.advanced, dnsVpn: "redirect" } };
    vi.mocked(exec).mockResolvedValueOnce(result("Saved")).mockResolvedValueOnce(result(JSON.stringify(updated)));
    flip(toggle("dns-vpn"));
    await settled();
    expect(vi.mocked(exec).mock.calls[0]![0]).toMatch(/^printf '%s\\n' 'dnsVpn=redirect' \| .* set-advanced$/);
    expect(toggle("dns-vpn").checked).toBe(true);
    vi.mocked(exec).mockClear();
    vi.mocked(exec).mockResolvedValueOnce(result("invalid", 2)).mockResolvedValueOnce(result(JSON.stringify(updated)));
    document.querySelector<HTMLInputElement>('input[name="dnsScope"][value="work"]')!.click();
    await settled();
    expect(vi.mocked(exec).mock.calls[0]![0]).toContain("'dnsScope=work'");
    expect(document.querySelector<HTMLInputElement>('input[name="dnsScope"][value="all"]')!.checked).toBe(true);
  });

  it("saves the resolver-outage mode from its switch", async () => {
    await boot(advanced);
    await openSettings();
    vi.mocked(exec).mockClear();
    const updated = { ...advanced, advanced: { ...advanced.advanced, dnsOutage: "block" } };
    vi.mocked(exec).mockResolvedValueOnce(result("Saved")).mockResolvedValueOnce(result(JSON.stringify(updated)));
    flip(toggle("dns-outage"));
    await settled();
    expect(vi.mocked(exec).mock.calls[0]![0]).toMatch(/^printf '%s\\n' 'dnsOutage=block' \| .* set-advanced$/);
    expect(toggle("dns-outage").checked).toBe(true);
  });

  it("checks and prepares engines through fixed actions without applying automatically", async () => {
    await boot();
    await openSettings();
    vi.mocked(exec).mockResolvedValueOnce(result('{"current":"1.104.2","latest":"1.106.0","staged":"","updatePolicy":"engine"}'));
    button("engine-check").click();
    await settled();
    vi.mocked(exec).mockResolvedValueOnce(result('{"current":"1.104.2","latest":"1.106.0","staged":"1.106.0","updatePolicy":"engine"}'));
    button("engine-prepare").click();
    await settled();
    expect(visible(button("engine-apply"))).toBe(true);
    expect(commands()).not.toContain("engine-apply");
    vi.spyOn(window, "confirm").mockReturnValue(false);
    button("engine-apply").click();
    await settled();
    expect(commands()).not.toContain("engine-apply");
  });

  it.each([
    ["migrate-legacy", migration], ["apply-staged", degraded],
  ] as const)("cancels confirmation for %s without executing", async (action, data) => {
    await boot(data);
    await openSettings();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const previousCalls = vi.mocked(exec).mock.calls.length;
    button(action).click();
    await settled();
    expect(confirm).toHaveBeenCalledOnce();
    expect(vi.mocked(exec).mock.calls).toHaveLength(previousCalls);
    expect(button(action).disabled).toBe(false);
  });

  it("migrates only after confirmation and never starts the imported identity", async () => {
    await boot(migration);
    await openSettings();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const imported = { ...migration, lifecycle: "stopped", diagnostics: [{ code: "migration-awaiting-enable", severity: "info", message: "Explicit enable required" }] };
    vi.mocked(exec).mockResolvedValueOnce(result("copied")).mockResolvedValueOnce(result(JSON.stringify(imported)));
    button("migrate-legacy").click();
    await settled();
    expect(commands()).toContain("migrate-legacy");
    expect(commands().some((command) => /^(enable|restart|start)$/.test(command!))).toBe(false);
    expect(button("enable").disabled).toBe(false);
  });

  it("applies a staged runtime only after confirmation and refreshes actual state", async () => {
    await boot(degraded);
    await openSettings();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.mocked(exec).mockResolvedValueOnce(result("applied")).mockResolvedValueOnce(result(JSON.stringify(running)));
    button("apply-staged").click();
    await settled();
    expect(commands()).toContain("apply-staged");
    expect(visible(button("apply-staged"))).toBe(false);
  });

  it("reports migration status", async () => {
    await boot();
    await openSettings();
    vi.mocked(exec).mockResolvedValueOnce(result('{"state":"no-legacy-identity"}'));
    document.querySelector<HTMLButtonElement>('[data-view="settings"] [data-action="migration-status"]')!.click();
    await settled();
    expect(document.querySelector('[role="status"]')?.textContent).toBe("No legacy identity found");
  });
});

describe("logs and panel", () => {
  it("shows logs as text and retains them when log refresh fails", async () => {
    await boot();
    vi.mocked(exec).mockResolvedValueOnce(result("<script>bad()</script>\nlog line"));
    button("logs").click();
    await settled();
    expect(document.querySelector(".output")?.textContent).toContain("<script>bad()</script>");
    expect(document.querySelector("script")).toBeNull();
    vi.mocked(exec).mockResolvedValueOnce(result("logs failed", 1));
    button("reload").click();
    await settled();
    expect(document.querySelector(".output")?.textContent).toContain("log line");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("logs failed");
    expect(button("reload").disabled).toBe(false);
    expect(button("back").disabled).toBe(false);
  });

  it("renders diagnostic output as plain text", async () => {
    await boot();
    vi.mocked(exec).mockResolvedValueOnce(result("{\"schemaVersion\":2}\nredacted diagnostic log"));
    button("diagnostics").click();
    await settled();
    expect(document.querySelector(".output")?.textContent).toContain("redacted diagnostic log");
  });

  it("opens a running panel without extra commands", async () => {
    await boot();
    vi.mocked(exec).mockClear();
    button("open-panel").click();
    await settled();
    expect(commands()).toEqual([]);
  });

  it("bounds the complete wait for the panel even when status never returns", async () => {
    await boot(degraded);
    vi.useFakeTimers();
    vi.mocked(exec).mockResolvedValueOnce(result("web started")).mockReturnValueOnce(new Promise(() => {}));
    button("open-panel").click();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(button("open-panel").disabled).toBe(false);
    expect(vi.mocked(exec).mock.calls.filter(([command]) => command.endsWith(" status-json"))).toHaveLength(2);
  });

  it("stops polling after the panel budget expires without restarting the VPN", async () => {
    await boot(degraded);
    vi.useFakeTimers();
    vi.mocked(exec).mockResolvedValueOnce(result("web started")).mockResolvedValue(result(JSON.stringify(degraded)));
    button("open-panel").click();
    await vi.advanceTimersByTimeAsync(20_000);
    const calls = vi.mocked(exec).mock.calls.length;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(vi.mocked(exec).mock.calls).toHaveLength(calls);
    expect(commands()).not.toContain("restart");
    expect(button("open-panel").disabled).toBe(false);
  });
});
