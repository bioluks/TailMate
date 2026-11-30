import { expect, test, type Page } from "@playwright/test";
import running from "../src/fixtures/running.json" with { type: "json" };
import degraded from "../src/fixtures/degraded.json" with { type: "json" };
import migration from "../src/fixtures/migration-required.json" with { type: "json" };
import advanced from "../src/fixtures/advanced.json" with { type: "json" };
import stopped from "../src/fixtures/stopped.json" with { type: "json" };

interface Fixture {
  status: unknown;
  commands: string[];
  inputs: string[];
  failures: Record<string, string>;
  hanging: string[];
  delay: number;
}
declare global { interface Window { __tm: Fixture } }

async function installBridge(page: Page, status: unknown, options: { cached?: unknown; delay?: number } = {}) {
  await page.addInitScript(({ status, running, cached, delay }) => {
    const fixture: Fixture = { status, commands: [], inputs: [], failures: {}, hanging: [], delay };
    window.__tm = fixture;
    if (cached && !sessionStorage.getItem("tm-seeded")) {
      localStorage.setItem("tm-status", JSON.stringify(cached));
      sessionStorage.setItem("tm-seeded", "1");
    }
    Object.defineProperty(window, "ksu", { value: {
      exec(command: string, _options: string, callbackName: string) {
        const action = command.split(" ").at(-1)!;
        fixture.commands.push(action);
        const stdin = /^printf '%s\\n' '(.*)' \|/.exec(command)?.[1];
        if (stdin !== undefined) fixture.inputs.push(stdin);
        if (fixture.hanging.includes(action)) return;
        let output = "done";
        // Fixture statuses are the JSON fixtures; older ones simply lack `advanced`.
        const base = fixture.status as typeof advanced;
        if (action === "status-json") output = JSON.stringify(fixture.status);
        if (action === "engine-status") output = '{"current":"1.104.2","latest":"","staged":"","updatePolicy":"engine"}';
        if (action === "engine-check") output = '{"current":"1.104.2","latest":"1.106.0","staged":"","updatePolicy":"engine"}';
        if (action === "engine-prepare") output = '{"current":"1.104.2","latest":"1.106.0","staged":"1.106.0","updatePolicy":"engine"}';
        if (action === "engine-apply") output = '{"current":"1.106.0","latest":"1.106.0","staged":"","updatePolicy":"engine"}';
        if (action === "logs") output = '<script>bad()</script>\nfixture log line';
        if (action === "diagnostics") output = `${JSON.stringify(fixture.status)}\nredacted log`;
        if (action === "migration-status") output = '{"state":"migration-required"}';
        const error = fixture.failures[action];
        if (!error) {
          if (action === "migrate-legacy") fixture.status = {
            ...running, lifecycle: "stopped", tailscale: null, prefs: null,
            components: { supervisor: "stopped", daemon: "stopped", dataPlane: "stopped", web: "stopped" },
            diagnostics: [{ code: "migration-awaiting-enable", severity: "info", message: "Migrated identity is preserved; explicit enable or start is required" }],
          };
          if (action === "enable-dns") fixture.status = { ...base, prefs: { ...base.prefs, CorpDNS: true } };
          if (action === "disable-dns") fixture.status = { ...base, prefs: { ...base.prefs, CorpDNS: false } };
          if (action === "enable-system-dns") fixture.status = { ...base, systemDns: { enabled: true, applied: true } };
          if (action === "disable-system-dns") fixture.status = { ...base, systemDns: { enabled: false, applied: false } };
          if (action === "set-advanced" && stdin) {
            const [key, value] = stdin.split("=");
            fixture.status = { ...base, advanced: { ...base.advanced, [key!]: value } };
            output = "Saved";
          }
          if (action === "apply-staged" || action === "enable") fixture.status = running;
        }
        setTimeout(() => {
          const callback = (window as unknown as Record<string, (code: number, stdout: string, stderr: string) => void>)[callbackName];
          callback?.(error ? 1 : 0, error ? "" : output, error ?? "");
        }, fixture.delay);
      },
      toast() {},
    } });
  }, { status, running, cached: options.cached ?? null, delay: options.delay ?? 10 });
}

async function mockBridge(page: Page, status: unknown, options: { cached?: unknown; delay?: number } = {}) {
  await installBridge(page, status, options);
  await page.goto("/");
  await expect(page.locator("#app")).toHaveAttribute("aria-busy", "false");
}

const commands = (page: Page) => page.evaluate(() => window.__tm.commands);

async function checkLayout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await page.locator("button:visible, input[role=switch]:visible, select:visible").evaluateAll((controls) => controls.every((control) => {
    const box = control.getBoundingClientRect();
    const target = control.closest("label") ?? control;
    const area = target.getBoundingClientRect();
    return Math.max(box.height, area.height) >= 44 && box.width >= 44 && control.scrollWidth <= control.clientWidth + 1;
  }))).toBe(true);
  expect(await page.locator("button:visible").evaluateAll((buttons) => buttons.every((button) => getComputedStyle(button).touchAction === "manipulation"))).toBe(true);
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: /Module settings/ }).click();
  await expect(page.getByRole("heading", { name: "Module settings" })).toBeVisible();
  await expect(page.locator("#app")).toHaveAttribute("aria-busy", "false");
}

test("companion layout: service card, controls and tools", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mockBridge(page, advanced);
  await expect(page.getByRole("heading", { name: "TailMate" })).toBeVisible();
  await expect(page.locator(".headline")).toHaveText("Connected");
  await expect(page.locator(".subtitle")).toHaveText("pkx110.tail10670e.ts.net");
  await expect(page.locator(".status-card")).toContainText("100.64.10.20");
  await expect(page.locator(".tool-title")).toHaveText(["Module settings", "Open full panel", "Logs", "Diagnostic records"]);
  await checkLayout(page);
  await page.screenshot({ path: info.outputPath("home.png"), fullPage: true });
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(info.project.name === "compact-dark" ? "rgb(16, 23, 20)" : "rgb(245, 247, 246)");
  expect(errors).toEqual([]);
});

test("cached status renders before the module answers", async ({ page }) => {
  await installBridge(page, stopped, { cached: advanced, delay: 1_500 });
  await page.goto("/");
  await expect(page.locator(".headline")).toHaveText("Connected", { timeout: 500 });
  await expect(page.locator(".stale")).toBeVisible({ timeout: 500 });
  await expect(page.locator(".stale")).toBeHidden({ timeout: 5_000 });
  await expect(page.locator(".headline")).toHaveText("Disabled");
});

test("settings navigation uses fresh status and back returns instantly", async ({ page }, info) => {
  await mockBridge(page, advanced);
  await openSettings(page);
  expect(await commands(page)).toEqual(["status-json", "engine-status"]);
  await expect(page.getByRole("switch", { name: /Tailscale DNS/ }).first()).toBeChecked();
  await expect(page.locator(".card")).toContainText(["For power users."]);
  await checkLayout(page);
  await page.screenshot({ path: info.outputPath("settings.png"), fullPage: true });
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.locator(".headline")).toBeVisible();
  expect(await commands(page)).toEqual(["status-json", "engine-status"]);
});

test("switch flips immediately and only that switch waits", async ({ page }) => {
  await mockBridge(page, running, { delay: 300 });
  await openSettings(page);
  const dns = page.locator('[data-switch="accept-dns"]');
  await expect(dns).not.toBeChecked();
  await page.locator(".switch-row", { has: dns }).click();
  await expect(dns).toBeChecked({ timeout: 100 });
  await expect(dns).toBeDisabled();
  await expect(page.locator("#login-server")).toBeEnabled();
  await expect(page.locator("[data-language]")).toBeEnabled();
  await expect(dns).toBeEnabled();
  await expect(dns).toBeChecked();
  await expect(page.locator(".notice")).toContainText("Tailscale DNS enabled");
  expect(await commands(page)).toEqual(["status-json", "engine-status", "enable-dns", "status-json"]);
});

test("failed switch rolls back", async ({ page }) => {
  await mockBridge(page, running);
  await openSettings(page);
  await page.evaluate(() => { window.__tm.failures["enable-system-dns"] = "The tailnet has no IPv4 DNS nameserver"; });
  const system = page.locator('[data-switch="system-dns"]');
  await page.locator(".switch-row", { has: system }).click();
  await expect(page.getByRole("alert")).toContainText("no IPv4 DNS nameserver");
  await expect(system).not.toBeChecked();
  await expect(system).toBeEnabled();
});

test("advanced options send one set-advanced line each", async ({ page }) => {
  await mockBridge(page, advanced);
  await openSettings(page);
  await page.getByText("Personal profile only (skip work profile)").click();
  await expect(page.locator('input[name="dnsScope"][value="personal"]')).toBeChecked();
  await page.locator(".switch-row", { has: page.locator('[data-switch="dns-vpn"]') }).click();
  await expect(page.locator("#app")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator('[data-switch="dns-vpn"]')).toBeChecked();
  expect(await page.evaluate(() => window.__tm.inputs)).toEqual(["dnsScope=personal", "dnsVpn=redirect"]);
  await expect(page.locator('[data-view="settings"]')).toContainText("Your resolver is a private address");
});

test("engine update requires explicit apply after download", async ({ page }) => {
  await mockBridge(page, running);
  await openSettings(page);
  await page.locator("[data-action=engine-check]").click();
  await expect(page.locator("[data-action=engine-prepare]")).toBeVisible();
  await page.locator("[data-action=engine-prepare]").click();
  await expect(page.locator("[data-action=engine-apply]")).toBeVisible();
  await checkLayout(page);
  expect(await commands(page)).not.toContain("engine-apply");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("[data-action=engine-apply]").click();
  await expect(page.locator("[data-action=engine-apply]")).toBeHidden();
});

test("degraded status, expandable callout and confirmed staged activation", async ({ page }, info) => {
  await mockBridge(page, degraded);
  const health = page.locator('[data-callout="upstream-health"]');
  await health.click();
  await expect(page.locator(".callout-detail pre").first()).toContainText("DNS server is unreachable");
  await checkLayout(page);
  await page.screenshot({ path: info.outputPath("degraded.png"), fullPage: true });
  await openSettings(page);
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.locator('[data-action="apply-staged"]').click();
  expect(await commands(page)).not.toContain("apply-staged");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('[data-action="apply-staged"]').click();
  await expect(page.locator('[data-action="apply-staged"]')).toBeHidden();
  expect(await commands(page)).toContain("apply-staged");
});

test("explicit migration waits for a separate enable", async ({ page }, info) => {
  await mockBridge(page, migration);
  await expect(page.locator(".headline")).toHaveText("Migration required");
  await checkLayout(page);
  await page.screenshot({ path: info.outputPath("migration.png"), fullPage: true });
  await openSettings(page);
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.locator('[data-action="migrate-legacy"]').click();
  expect(await commands(page)).not.toContain("migrate-legacy");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('[data-action="migrate-legacy"]').click();
  await expect(page.locator('[data-action="migrate-legacy"]')).toBeHidden();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.locator('[data-action="enable"]')).toBeEnabled();
  expect(await commands(page)).not.toContain("enable");
  await expect(page.locator('[data-action="open-panel"]')).toBeDisabled();
  await page.locator('[data-action="enable"]').click();
  await expect(page.locator(".headline")).toHaveText("Connected");
});

test("command and log failures preserve the current view and recover buttons", async ({ page }, info) => {
  await mockBridge(page, running);
  await page.evaluate(() => { window.__tm.failures.restart = '<img src=x onerror="bad()"> restart failed'; });
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('[data-action="restart"]').click();
  await expect(page.getByRole("alert")).toContainText("restart failed");
  await expect(page.locator("img")).toHaveCount(0);
  await expect(page.locator('[data-action="restart"]')).toBeEnabled();
  await page.getByRole("button", { name: /Logs/ }).click();
  await expect(page.locator(".output")).toContainText("<script>bad()</script>");
  await page.evaluate(() => { window.__tm.failures.logs = "logs failed"; });
  await page.locator('[data-action="reload"]').click();
  await expect(page.getByRole("alert")).toContainText("logs failed");
  await expect(page.locator(".output")).toContainText("fixture log line");
  await expect(page.locator('[data-action="reload"]')).toBeEnabled();
  await checkLayout(page);
  await page.screenshot({ path: info.outputPath("logs-error.png"), fullPage: true });
  await page.goBack();
  await expect(page.locator(".headline")).toHaveText("Connected");
});

test("language switch keeps drafts and needs no command", async ({ page }) => {
  await mockBridge(page, advanced);
  await openSettings(page);
  await page.locator("#taildrop-directory").fill("/sdcard/草稿");
  const before = (await commands(page)).length;
  await page.locator("[data-language]").selectOption("zh-CN");
  await expect(page.getByRole("heading", { name: "模块设置" })).toBeVisible();
  await expect(page.locator("#taildrop-directory")).toHaveValue("/sdcard/草稿");
  expect(await commands(page)).toHaveLength(before);
  await checkLayout(page);
});

test("official panel navigation stays on the fixed loopback address", async ({ page }) => {
  await mockBridge(page, running);
  await page.route("http://127.0.0.1:8088/**", (route) => route.fulfill({ body: "Official panel fixture", contentType: "text/plain" }));
  await page.getByRole("button", { name: /Open full panel/ }).click();
  await expect(page).toHaveURL("http://127.0.0.1:8088/");
});
