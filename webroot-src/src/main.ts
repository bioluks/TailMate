import { toast } from "kernelsu";
import { runAction, type ModuleAction } from "./api";
import { parseRuntimeStatus, type RuntimeStatus } from "./model";
import { buildUI, type UI, type View } from "./render";
import { parseEngineStatus, type EngineStatus } from "./engine";
import { setLanguage, t } from "./i18n";
import { controlURL, parseLoginResult, type LoginResult } from "./server";
import { taildropDirectory } from "./taildrop";
import { markBusy, type Control } from "./dom";
import "./styles.css";

const applicationRoot = document.querySelector<HTMLElement>("#app");
if (!applicationRoot) throw new Error("Missing application root");
const root: HTMLElement = applicationRoot;

const CACHE_KEY = "tm-status";
const FRESH_MS = 5_000;

let ui: UI = buildUI(root);
let view: View = "home";
let status: RuntimeStatus | null = null;
let statusAt = 0;
let staleKind: "cached" | "failed" | null = null;
let statusError: string | null = null;
let engine: EngineStatus | null = null;
let engineRequested = false;
let login: LoginResult | null = null;
let textKind: "logs" | "diagnostics" | null = null;
let textValue: string | null = null;
let notice: { message: string; isError: boolean } | null = null;
/** Controls with an operation in flight, by selector; the value is a switch's optimistic checked state. */
const busy = new Map<string, boolean | undefined>();

// --- Command queue: the module serializes commands behind its control lock, so the UI does too. ---

let tail: Promise<unknown> = Promise.resolve();
let pending = 0;
root.setAttribute("aria-busy", "false");

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  pending += 1;
  root.setAttribute("aria-busy", "true");
  const run = tail.then(work, work);
  tail = run.then(() => undefined, () => undefined);
  return run.finally(() => {
    pending -= 1;
    if (pending === 0) root.setAttribute("aria-busy", "false");
  });
}

async function execute(action: ModuleAction, remainingMs?: number, input?: string): Promise<string> {
  const result = await runAction(action, remainingMs, input);
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || t(`Command failed (${result.exitCode})`, `命令失败 (${result.exitCode})`));
  }
  return result.stdout;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function announce(message: string | null, isError = false): void {
  notice = message === null ? null : { message, isError };
  ui.announce(message, isError);
}

function report(message: string): void {
  announce(message);
  try { toast(message); } catch { /* Outside a root manager there is no native toast. */ }
}

function controls(selector: string): Control[] {
  return [...root.querySelectorAll<Control>(selector)];
}

function setBusy(selector: string, on: boolean, checked?: boolean): void {
  if (on) busy.set(selector, checked); else busy.delete(selector);
  for (const control of controls(selector)) markBusy(control, on);
}

// --- Status ---

function draw(): void {
  if (status) ui.renderStatus(status, { stale: staleKind });
  else if (statusError !== null) ui.renderStatusError(statusError);
}

function applyStatus(text: string): void {
  status = parseRuntimeStatus(text);
  statusAt = Date.now();
  staleKind = null;
  statusError = null;
  try { localStorage.setItem(CACHE_KEY, text); } catch { /* Storage may be unavailable. */ }
  draw();
}

async function loadStatus(remainingMs?: number): Promise<RuntimeStatus> {
  applyStatus(await execute("status-json", remainingMs));
  return status!;
}

let queuedRefresh: Promise<void> | null = null;
let queuedRefreshTail: Promise<unknown> | null = null;
let refreshesActive = 0;

/** Re-reads status after everything queued so far; joins a refresh that is still last in the queue. Never rejects. */
function refresh(): Promise<void> {
  if (queuedRefresh && queuedRefreshTail === tail) return queuedRefresh;
  setBusy('[data-action="refresh"]', true);
  refreshesActive += 1;
  const job = enqueue(async () => {
    if (queuedRefresh === job) queuedRefresh = null;
    try {
      await loadStatus();
    } catch (error) {
      const message = errorMessage(error);
      if (status) {
        staleKind = "failed";
        announce(message, true);
      } else {
        statusError = message;
      }
      draw();
    } finally {
      refreshesActive -= 1;
      if (queuedRefresh === null) setBusy('[data-action="refresh"]', false);
    }
  });
  queuedRefresh = job;
  queuedRefreshTail = tail;
  return job;
}

/** Navigation re-reads status only when it is older than FRESH_MS and no read is already under way. */
function refreshIfOld(): void {
  if (refreshesActive === 0 && Date.now() - statusAt >= FRESH_MS) void refresh();
}

function loadEngine(): void {
  engineRequested = true;
  void enqueue(async () => {
    try {
      engine = parseEngineStatus(await execute("engine-status"));
    } catch {
      engine = null; // The companion also hides the engine card when its state is unreadable.
    }
    ui.renderEngine(engine);
  });
}

// --- Navigation ---

function show(next: View): void {
  view = next;
  ui.showView(next);
  announce(null);
  if (next === "home" || next === "settings") refreshIfOld();
  if (next === "settings" && !engineRequested) loadEngine();
}

function navigate(next: View): void {
  if (next === view) return;
  history.pushState({ tmView: next }, "");
  show(next);
}

window.addEventListener("popstate", (event) => {
  if (!root.isConnected) return;
  const state: unknown = event.state;
  const next = state && typeof state === "object" && "tmView" in state ? (state.tmView as View) : "home";
  show(["home", "settings", "logs", "diagnostics"].includes(next) ? next : "home");
});

async function showText(kind: "logs" | "diagnostics"): Promise<void> {
  if (textKind !== kind) {
    textKind = kind;
    textValue = null;
  }
  ui.renderText(textValue);
  navigate(kind);
  setBusy('[data-action="reload"]', true);
  try {
    const output = await enqueue(() => execute(kind));
    if (textKind === kind) {
      textValue = output;
      ui.renderText(output);
    }
  } catch (error) {
    announce(errorMessage(error), true);
    if (textValue === null) ui.renderText("");
  } finally {
    setBusy('[data-action="reload"]', false);
  }
}

// --- Operations ---

/**
 * Runs one module command for the controls matching `selector`, then re-reads status (also after a
 * failure, which may have changed state part-way). A flipped switch keeps its optimistic state while
 * the command runs and rolls back when it fails.
 */
async function mutate(selector: string, action: ModuleAction, options: { input?: string; success?: string; checked?: boolean } = {}): Promise<void> {
  setBusy(selector, true, options.checked);
  announce(null);
  try {
    await enqueue(() => execute(action, undefined, options.input));
    setBusy(selector, false);
    if (options.success) report(options.success);
  } catch (error) {
    setBusy(selector, false);
    if (options.checked !== undefined) {
      for (const input of controls(selector)) if (input instanceof HTMLInputElement) input.checked = !options.checked;
    }
    draw();
    announce(errorMessage(error), true);
  }
  await refresh();
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function openPanel(): Promise<void> {
  const selector = '[data-action="open-panel"]';
  setBusy(selector, true);
  announce(null);
  try {
    const url = await enqueue(async () => {
      const known = status && staleKind === null ? status : await loadStatus();
      if (known.components.web === "running") return known.panelURL;
      await execute("web-restart");
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline - 2_000) {
        const current = await loadStatus(deadline - Date.now());
        if (current.components.web === "running") return current.panelURL;
        await delay(Math.min(500, Math.max(0, deadline - Date.now())));
      }
      throw new Error(t("The local panel did not start in time. Refresh status and try again.", "本地面板启动超时，请刷新状态后重试。"));
    });
    window.location.href = url;
  } catch (error) {
    announce(errorMessage(error), true);
  } finally {
    setBusy(selector, false);
  }
}

async function engineAction(action: "engine-check" | "engine-prepare" | "engine-apply"): Promise<void> {
  const selector = `[data-action="${action}"]`;
  setBusy(selector, true);
  announce(action === "engine-prepare" ? t("Downloading and verifying; the current service will keep running…", "正在下载并校验，当前服务继续运行…") : null);
  try {
    engine = parseEngineStatus(await enqueue(() => execute(action)));
    engineRequested = true;
    announce(null);
  } catch (error) {
    announce(errorMessage(error), true);
  } finally {
    setBusy(selector, false);
  }
  ui.renderEngine(engine);
  if (action === "engine-apply") await refresh();
}

async function migrationStatus(): Promise<void> {
  const selector = '[data-action="migration-status"]';
  const labels: Record<string, string> = {
    "migration-incomplete": t("Migration incomplete", "迁移未完成"), "awaiting-enable": t("Migrated; waiting for enable", "已迁移，待启用"),
    "destination-exists": t("New module identity already exists", "新模块身份已存在"), "migration-required": t("Migration required", "待迁移"),
    "no-legacy-identity": t("No legacy identity found", "未发现旧身份"),
  };
  setBusy(selector, true);
  try {
    const data: unknown = JSON.parse(await enqueue(() => execute("migration-status")));
    if (!data || typeof data !== "object" || !("state" in data) || typeof data.state !== "string" || !Object.hasOwn(labels, data.state)) throw new Error("Invalid migration status");
    report(labels[data.state]!);
  } catch (error) {
    announce(errorMessage(error), true);
  } finally {
    setBusy(selector, false);
  }
}

const CONFIRM: Partial<Record<string, () => string>> = {
  disable: () => t("Disable the module? This disconnects Tailscale and pauses automatic file delivery.", "禁用模块？这将断开 Tailscale 并暂停自动接收文件。"),
  restart: () => t("Restart the module? This briefly disconnects Tailscale.", "重启模块？这将暂时断开 Tailscale。"),
  "engine-apply": () => t("Apply the verified Tailscale engine? The service will restart briefly. Your login and settings will be retained.", "应用已校验的 Tailscale 引擎？服务会短暂重启，登录与配置保留。"),
  "migrate-legacy": () => t("Migrate the legacy module identity?\nThe old module must be disabled or removed, both runtimes stopped, and no new identity present. Old files will be kept. Enable separately after migration.", "迁移旧模块身份？\n旧模块须已禁用或移除，且旧、新运行时均已停止；新身份必须不存在。旧文件将保留，迁移后等待单独启用。"),
  "apply-staged": () => t("Apply the staged runtime?\nThe current runtime will stop and switch to the verified staged version. This updates the runtime, not the current manager WebUI, and does not reboot the device.", "应用暂存运行时？\n当前运行时将停止并切换至已验证的暂存版本。此操作更新运行时，不更新当前管理器中的 WebUI，也不重启设备。"),
  "private-dns-off": () => t("Turn Android Private DNS off?\nAndroid then uses plain DNS, which system-wide DNS sends to your tailnet resolver. You can turn it back on in Android Settings → Network → Private DNS.", "关闭 Android 私人 DNS？\n之后 Android 使用普通 DNS，系统级 DNS 会将其发送到你的 tailnet 解析器。可在 Android 设置 → 网络 → 私人 DNS 中重新开启。"),
};

function handleAction(action: string): void {
  const confirmation = CONFIRM[action];
  if (confirmation && !window.confirm(confirmation())) return;
  const selector = `[data-action="${action}"]`;
  switch (action) {
    case "back": history.back(); break;
    case "open-settings": navigate("settings"); break;
    case "logs": case "diagnostics": void showText(action); break;
    case "refresh": void refresh(); break;
    case "reload":
      if (view === "logs" || view === "diagnostics") void showText(view);
      else { void refresh(); loadEngine(); }
      break;
    case "open-panel": void openPanel(); break;
    case "migration-status": void migrationStatus(); break;
    case "engine-check": case "engine-prepare": case "engine-apply": void engineAction(action); break;
    case "enable": case "disable": case "restart":
      void mutate(".actions button", action);
      break;
    case "migrate-legacy": case "apply-staged":
      void mutate(selector, action);
      break;
    case "private-dns-off":
      void mutate(selector, action, { success: t("Android Private DNS is off", "Android 私人 DNS 已关闭") });
      break;
  }
}

function handleSwitch(input: HTMLInputElement): void {
  const wanted = input.checked;
  if (input.type === "radio") {
    void mutate(`input[name="${input.name}"]`, "set-advanced", { input: `${input.name}=${input.value}`, success: t("Saved", "已保存") });
    return;
  }
  const name = input.dataset.switch;
  const selector = `[data-switch="${name}"]`;
  if (name === "accept-dns") {
    void mutate(selector, wanted ? "enable-dns" : "disable-dns", { checked: wanted, success: wanted ? t("Tailscale DNS enabled", "Tailscale DNS 已启用") : t("Tailscale DNS disabled", "Tailscale DNS 已停用") });
  } else if (name === "system-dns") {
    void mutate(selector, wanted ? "enable-system-dns" : "disable-system-dns", { checked: wanted, success: wanted ? t("System-wide DNS enabled", "系统级 DNS 已启用") : t("System-wide DNS disabled", "系统级 DNS 已停用") });
  } else if (name === "dns-vpn") {
    void mutate(selector, "set-advanced", { checked: wanted, input: `dnsVpn=${wanted ? "redirect" : "skip"}`, success: t("Saved", "已保存") });
  } else if (name === "dns-outage") {
    void mutate(selector, "set-advanced", { checked: wanted, input: `dnsOutage=${wanted ? "block" : "fallback"}`, success: t("Saved", "已保存") });
  } else if (name === "taildrop-mobile") {
    void mutate(selector, "set-advanced", { checked: wanted, input: `taildropMobile=${wanted ? "refuse" : "allow"}`, success: t("Saved", "已保存") });
  }
}

async function submitServer(): Promise<void> {
  let value: string;
  try { value = controlURL(ui.serverInput.value); } catch (error) { announce(errorMessage(error), true); return; }
  if (!window.confirm(t(`Connect to ${value}? This can disconnect your current network. Complete registration on the selected server afterward.`, `连接到 ${value}？这可能断开当前网络。随后请在所选服务器完成注册。`))) return;
  login = null;
  ui.renderLogin(null);
  const selector = "form[data-server] button, #login-server";
  setBusy(selector, true);
  announce(t("Connecting to control server…", "正在连接控制服务器…"));
  try {
    const result = parseLoginResult(await enqueue(() => execute("login-server", undefined, value)));
    delete ui.serverInput.dataset.dirty;
    ui.serverInput.value = result.controlURL;
    login = result;
    ui.renderLogin(result);
    announce(null);
  } catch (error) {
    announce(errorMessage(error), true);
  } finally {
    setBusy(selector, false);
  }
  await refresh();
}

async function submitFolder(): Promise<void> {
  let value: string;
  try { value = taildropDirectory(ui.folderInput.value); } catch (error) { announce(errorMessage(error), true); return; }
  const selector = "form[data-taildrop] button, #taildrop-directory";
  setBusy(selector, true);
  announce(t("Saving Taildrop folder…", "正在保存 Taildrop 文件夹…"));
  try {
    const output = await enqueue(() => execute("taildrop-save-dir", undefined, value));
    delete ui.folderInput.dataset.dirty;
    setBusy(selector, false);
    report(output.trim() || t("Taildrop folder saved.", "Taildrop 文件夹已保存。"));
    await refresh();
  } catch (error) {
    setBusy(selector, false);
    announce(errorMessage(error), true);
  }
}

/** Language changes rebuild the static views once; drafts, in-flight controls and results carry over. */
function rebuild(): void {
  const drafts = [ui.serverInput, ui.folderInput].map((input) => ({ value: input.value, dirty: input.dataset.dirty }));
  ui = buildUI(root);
  [ui.serverInput, ui.folderInput].forEach((input, index) => {
    input.value = drafts[index]!.value;
    if (drafts[index]!.dirty) input.dataset.dirty = drafts[index]!.dirty;
  });
  for (const [selector, checked] of busy) {
    for (const control of controls(selector)) {
      markBusy(control, true);
      if (checked !== undefined && control instanceof HTMLInputElement) control.checked = checked;
    }
  }
  ui.showView(view);
  draw();
  if (engineRequested) ui.renderEngine(engine);
  ui.renderLogin(login);
  if (textKind) ui.renderText(textValue);
  if (notice) ui.announce(notice.message, notice.isError); else ui.announce(null);
}

root.addEventListener("click", (event) => {
  const target = (event.target as Element).closest<HTMLButtonElement>("button[data-action]");
  if (target?.dataset.action && !target.disabled) handleAction(target.dataset.action);
});

root.addEventListener("input", (event) => {
  const input = event.target as HTMLInputElement;
  if (input.id === "login-server" || input.id === "taildrop-directory") input.dataset.dirty = "1";
});

root.addEventListener("change", (event) => {
  const target = event.target as HTMLElement;
  if (target instanceof HTMLSelectElement && target.matches("[data-language]")) {
    if (target.value !== "en" && target.value !== "zh-CN") return;
    setLanguage(target.value);
    rebuild();
  } else if (target instanceof HTMLInputElement && (target.dataset.switch || target.type === "radio")) {
    handleSwitch(target);
  }
});

root.addEventListener("submit", (event) => {
  const form = event.target as HTMLFormElement;
  if (!form.matches("form[data-server], form[data-taildrop]")) return;
  event.preventDefault();
  if (form.querySelector('button[aria-busy="true"]')) return;
  void (form.hasAttribute("data-taildrop") ? submitFolder() : submitServer());
});

// Startup: draw the last known status at once, then confirm it.
try {
  const cached = localStorage.getItem(CACHE_KEY);
  if (cached) {
    status = parseRuntimeStatus(cached);
    staleKind = "cached";
  }
} catch {
  status = null;
}
ui.showView(view);
draw();
void refresh();
