import { daemonControlsBlocked, type Diagnostic, type RuntimeStatus } from "./model";
import type { EngineStatus } from "./engine";
import type { LoginResult } from "./server";
import { getLanguage, t } from "./i18n";
import { allow, BACK_PATH, h, icon, MODULE_PATH, setChecked, setText, show } from "./dom";

export type View = "home" | "settings" | "logs" | "diagnostics";
type Tone = "accent" | "warning" | "error" | "muted";

export interface StatusOptions {
  /** Shown from the startup cache or after a failed refresh; not confirmed by the module yet. */
  stale: "cached" | "failed" | null;
}

export interface UI {
  serverInput: HTMLInputElement;
  folderInput: HTMLInputElement;
  showView(view: View): void;
  renderStatus(status: RuntimeStatus, options: StatusOptions): void;
  renderStatusError(message: string): void;
  renderEngine(engine: EngineStatus | null): void;
  renderLogin(result: LoginResult | null): void;
  renderText(text: string | null): void;
  announce(message: string | null, isError?: boolean): void;
}

function heading(text: string): HTMLHeadingElement {
  return h("h2", { class: "heading" }, text);
}

function card(title: string, ...children: (Node | null)[]): HTMLElement {
  return h("section", { class: "group" }, heading(title), h("div", { class: "card" }, ...children));
}

function help(text: string): HTMLParagraphElement {
  return h("p", { class: "help" }, text);
}

function button(action: string, label: string, kind = "button"): HTMLButtonElement {
  return h("button", { type: "button", class: kind, "data-action": action }, label);
}

function toolRow(action: string, title: string, summary: string): HTMLButtonElement {
  return h("button", { type: "button", class: "tool", "data-action": action },
    h("span", { class: "tool-text" }, h("span", { class: "tool-title" }, title), h("span", { class: "tool-summary" }, summary)),
    h("span", { class: "chevron", "aria-hidden": "true" }, "›"));
}

function switchRow(name: string, title: string, summary: string): { row: HTMLLabelElement; input: HTMLInputElement; summary: HTMLSpanElement } {
  const input = h("input", { type: "checkbox", role: "switch", "data-switch": name });
  const text = h("span", { class: "help" }, summary);
  const row = h("label", { class: "switch-row" }, h("span", { class: "switch-text" }, h("span", { class: "switch-title" }, title), text), input);
  return { row, input, summary: text };
}

function radio(name: string, value: string, label: string): { row: HTMLLabelElement; input: HTMLInputElement } {
  const input = h("input", { type: "radio", name, value });
  return { row: h("label", { class: "radio-row" }, input, h("span", null, label)), input };
}

function field(id: string, label: string, placeholder: string, type: string): HTMLInputElement {
  return h("input", { id, name: id, type, placeholder, autocomplete: "off", autocapitalize: "off", spellcheck: "false", maxlength: 2048, "aria-label": label });
}

function headline(status: RuntimeStatus): [string, Tone] {
  if (!status.enabled) return [t("Disabled", "已禁用"), "muted"];
  if (status.lifecycle === "failed") return [t("Not running", "未运行"), "error"];
  if (status.lifecycle === "migration-required") return [t("Migration required", "需要迁移"), "warning"];
  if (status.backendState === "NeedsLogin") return [t("Sign-in required", "需要登录"), "warning"];
  if (status.backendState === "NeedsMachineAuth") return [t("Device approval required", "需要批准设备"), "warning"];
  if (status.backendState === "Running") return [t("Connected", "已连接"), "accent"];
  if (status.lifecycle === "starting" || status.backendState === "Starting") return [t("Starting", "启动中"), "warning"];
  return [t("Stopped", "已停止"), "muted"];
}

function running(state: string): string {
  return state === "running" ? t("Running", "运行中") : state === "stopped" ? t("Stopped", "已停止") : t("Unknown", "未知");
}

function facts(status: RuntimeStatus): [string, string][] {
  const rows: [string, string][] = [];
  if (status.ipv4) rows.push(["Tailscale IP", status.ipv4]);
  if (status.ipv6) rows.push(["IPv6", status.ipv6]);
  rows.push(["Taildrop", `${running(status.taildrop.receiver)} · ${status.taildrop.directory}`]);
  if (status.systemDns?.enabled) {
    rows.push(["DNS", status.systemDns.applied ? t("Tailscale for all apps", "所有应用使用 Tailscale")
      : status.systemDns.fallback ? t("Android DNS (tailnet resolver down)", "Android DNS（tailnet 解析器不可用）")
      : t("All apps (not applied)", "所有应用（未生效）")]);
  }
  rows.push([t("Mode", "模式"), status.mode === "native" ? "Native TUN" : "Userspace"]);
  rows.push([t("Module", "模块"), status.moduleVersion]);
  return rows;
}

/** Explanation shown when a callout is expanded; null when the callout has nothing more to say. */
function explanation(item: Diagnostic, status: RuntimeStatus): HTMLElement | null {
  const box = h("div", { class: "callout-detail" });
  if (item.code === "private-dns-strict") {
    box.append(help(t(
      "Android Private DNS is set to a specific provider (strict DNS-over-TLS). Android then sends DNS encrypted on port 853, which bypasses the port-53 redirect, so Tailscale names do not resolve in most apps.\n\nTurning it off makes Android use plain DNS, which system-wide DNS sends to your tailnet resolver. You can turn it back on in Android Settings → Network → Private DNS.",
      "Android 私人 DNS 已设为指定提供商（严格 DNS-over-TLS）。Android 会通过 853 端口发送加密 DNS，从而绕过 53 端口重定向，大多数应用将无法解析 Tailscale 名称。\n\n关闭后 Android 使用普通 DNS，系统级 DNS 会将其发送到你的 tailnet 解析器。可在 Android 设置 → 网络 → 私人 DNS 中重新开启。")),
      button("private-dns-off", t("Turn Private DNS off", "关闭私人 DNS")));
    return box;
  }
  if (item.code === "system-dns-other-module") {
    box.append(help(t(
      "Another script or module on this device installs its own port-53 DNS redirect. A dormant chain does nothing until something jumps to it, but if both are active, DNS queries are redirected twice and resolution can break. Keep only one active. TailMate never edits these rules.\n\nWhat was found:",
      "本设备上的其他脚本或模块安装了自己的 53 端口 DNS 重定向。休眠的链在被跳转前不起作用；但若两者同时生效，DNS 查询会被重定向两次，可能导致解析失败。请只保留一个。TailMate 从不修改这些规则。\n\n发现的内容：")));
  }
  const detail = item.code === "upstream-health" && status.health.length > 0 ? status.health.join("\n") : item.detail;
  if (detail) box.append(h("pre", { class: "detail" }, detail));
  return box.childNodes.length > 0 ? box : null;
}

export function buildUI(root: HTMLElement): UI {
  const back = h("button", { type: "button", class: "icon-button", "data-action": "back", "aria-label": t("Back", "返回") }, icon(BACK_PATH, true));
  const brand = h("span", { class: "brand", "aria-hidden": "true" }, icon(MODULE_PATH, false));
  const title = h("h1", null, "TailMate");
  const reload = button("reload", t("Refresh", "刷新"), "text-button");
  const notice = h("p", { class: "notice", hidden: true });
  const header = h("header", { class: "top" }, h("div", { class: "appbar" }, back, brand, title, reload), notice);

  // --- Home: Service card, controls, tools ---
  const dot = h("span", { class: "dot", "data-tone": "muted", "aria-hidden": "true" });
  const headlineText = h("p", { class: "headline", "aria-live": "polite" }, t("Working…", "处理中…"));
  const subtitle = h("p", { class: "subtitle", hidden: true });
  const stale = h("p", { class: "stale", hidden: true });
  const factList = h("dl", { class: "facts" });
  const alerts = h("div", { class: "alerts" });
  const statusCard = h("div", { class: "card status-card" },
    h("div", { class: "status-head" }, dot, h("div", { class: "titles" }, headlineText, subtitle), button("refresh", t("Refresh", "刷新"), "text-button")),
    stale, factList, alerts);
  const enable = button("enable", t("Enable", "启用"));
  const disable = button("disable", t("Disable", "禁用"));
  const restart = button("restart", t("Restart", "重启"));
  const panel = toolRow("open-panel", t("Open full panel", "打开完整面板"), t("Official Tailscale web interface", "Tailscale 官方网页界面"));
  const home = h("div", { class: "view", "data-view": "home" },
    heading(t("Service", "服务")), statusCard,
    h("div", { class: "actions" }, enable, disable, restart),
    heading(t("Tools", "工具")),
    h("nav", { class: "tools" },
      toolRow("open-settings", t("Module settings", "模块设置"), t("Sign-in server, DNS, Taildrop folder and updates", "登录服务器、DNS、Taildrop 文件夹与更新")),
      panel,
      toolRow("logs", t("Logs", "日志"), t("View daemon and module logs", "查看守护进程与模块日志")),
      toolRow("diagnostics", t("Diagnostic records", "诊断记录"), t("Status snapshot and recent logs for troubleshooting", "用于排查问题的状态快照与最近日志"))));

  // --- Module settings ---
  const daemonRequired = t("Enable the module and wait for tailscaled to run before changing sign-in or DNS settings.", "请先启用模块并等待 tailscaled 运行，再更改登录或 DNS 设置。");
  const serverInput = field("login-server", t("Control server URL", "控制服务器地址"), "https://headscale.example.com", "url");
  const connect = h("button", { type: "submit", class: "button" }, t("Connect / sign in", "连接 / 登录"));
  const loginResult = h("div", { class: "login-result" });
  const signIn = card(t("Sign in / Headscale", "登录 / Headscale"),
    h("form", { "data-server": "", novalidate: true },
      h("label", { class: "field-label", for: "login-server" }, t("Control server URL", "控制服务器地址")), serverInput,
      help(t("Use your Headscale base URL, or leave blank for Tailscale. HTTPS is recommended; HTTP is unencrypted. Changing servers disconnects the current network and requires registration with the new server.", "填写 Headscale 基础地址，留空则使用 Tailscale。建议使用 HTTPS；HTTP 未加密。切换服务器将断开当前网络，并需在新服务器注册。")),
      connect),
    loginResult);

  const receiver = h("p", { class: "value" });
  const folderInput = field("taildrop-directory", t("Destination folder", "保存文件夹"), "/sdcard/Download", "text");
  const taildrop = card("Taildrop", receiver,
    h("form", { "data-taildrop": "", novalidate: true },
      h("label", { class: "field-label", for: "taildrop-directory" }, t("Destination folder", "保存文件夹")), folderInput,
      help(t("Automatically saves received files while the module runs. Use a folder under /sdcard/ or /storage/; it will be created if needed. Duplicate names are numbered, never overwritten. On errors, files remain in the private inbox; check Logs and Diagnostic records.", "模块运行时自动保存收到的文件。请选择 /sdcard/ 或 /storage/ 下的文件夹，不存在时会自动创建。同名文件会编号保存，不会覆盖。出错时文件会保留在私有收件箱，请查看日志和诊断记录。")),
      h("button", { type: "submit", class: "button" }, t("Save folder", "保存文件夹"))));

  const dnsBlocked = help(daemonRequired);
  const acceptDns = switchRow("accept-dns", t("Tailscale DNS", "Tailscale DNS"), t(
    "Use the DNS settings from your tailnet (MagicDNS names, nameservers, search domains) inside Tailscale. Android cannot hand these to apps by itself, so on its own this affects only Tailscale and tools that ask it directly. Required for the option below.",
    "在 Tailscale 内使用 tailnet 的 DNS 设置（MagicDNS 名称、名称服务器、搜索域）。Android 无法自行将这些设置提供给应用，因此单独开启时只影响 Tailscale 以及直接向其查询的工具。下方选项需要开启此项。"));
  const systemDns = switchRow("system-dns", t("Use Tailscale DNS for all apps", "让所有应用使用 Tailscale DNS"), t(
    "Sends every app's plain DNS (port 53) to your tailnet resolver, so apps can open MagicDNS names and use your tailnet's DNS (for example an ad blocker). Needs Tailscale DNS. Android Private DNS set to a specific provider and apps with built-in DNS-over-HTTPS bypass it.",
    "将所有应用的普通 DNS（53 端口）发送到你的 tailnet 解析器，使应用能打开 MagicDNS 名称并使用 tailnet 的 DNS（例如广告拦截）。需要开启 Tailscale DNS。设为指定提供商的 Android 私人 DNS 和内置 DNS-over-HTTPS 的应用会绕过此设置。"));
  const notApplied = help(t("System-wide DNS is enabled but not applied while the daemon is stopped.", "系统级 DNS 已启用，但守护进程停止时不会生效。"));
  const fallbackNote = help(t("Your tailnet resolver is not answering, so apps use Android's DNS for now. Tailscale DNS for all apps comes back automatically once it answers.", "你的 tailnet 解析器没有响应，应用暂时使用 Android 的 DNS。解析器恢复响应后会自动重新让所有应用使用 Tailscale DNS。"));
  const privateState = help("");
  const privateOff = button("private-dns-off", t("Turn Private DNS off", "关闭私人 DNS"));
  const systemBlock = h("div", { class: "sub-block" }, systemDns.row, notApplied, fallbackNote, privateState, privateOff);
  const dns = card("DNS", dnsBlocked, acceptDns.row, systemBlock);

  const runtimeFacts = h("dl", { class: "facts" });
  const stagedNote = help(t("Your root manager has staged module files. Check Active runtime above to see which version is selected; the staged files alone do not mean the runtime needs a reboot.", "Root 管理器已暂存模块文件。请查看上方的活动运行时以确认所选版本；暂存文件不代表运行时需要重启。"));
  const applyStaged = button("apply-staged", t("Apply staged runtime", "应用暂存运行时"));
  const updates = card(t("Updates", "更新控制"), runtimeFacts, stagedNote, applyStaged);

  const engineFacts = h("dl", { class: "facts" });
  const enginePolicy = help("");
  const enginePrepare = button("engine-prepare", t("Download and verify", "下载并校验"));
  const engineApply = button("engine-apply", t("Apply engine update", "应用引擎更新"));
  const engine = card(t("Tailscale engine", "Tailscale 引擎"), engineFacts, enginePolicy,
    button("engine-check", t("Check for updates", "检查更新")), enginePrepare, engineApply);

  const migrate = button("migrate-legacy", t("Migrate legacy identity", "迁移旧身份"));
  const maintenance = card(t("Maintenance", "维护"),
    button("diagnostics", t("Diagnostic records", "诊断记录")),
    button("migration-status", t("Migration status", "迁移状态")),
    migrate);

  const scopeAll = radio("dnsScope", "all", t("All profiles", "所有用户资料"));
  const scopePersonal = radio("dnsScope", "personal", t("Personal profile only (skip work profile)", "仅个人资料（跳过工作资料）"));
  const scopeWork = radio("dnsScope", "work", t("Work profile only", "仅工作资料"));
  const vpnRedirect = switchRow("dns-vpn", t("Redirect DNS inside other VPNs", "在其他 VPN 内重定向 DNS"), "");
  const outageBlock = switchRow("dns-outage", t("Keep redirecting DNS when the tailnet resolver is down", "tailnet 解析器不可用时仍重定向 DNS"), t(
    "Off (recommended): if your tailnet resolver stops answering, apps use Android's DNS until it answers again, so they keep working. On: DNS stays redirected and fails during the outage, so no query leaves the tailnet.",
    "关闭（推荐）：tailnet 解析器停止响应时，应用暂时使用 Android 的 DNS，直到解析器恢复，应用可继续工作。开启：DNS 保持重定向，故障期间解析会失败，查询不会离开 tailnet。"));
  const mobileRefuse = switchRow("taildrop-mobile", t("Cancel incoming files on mobile data", "使用移动数据时取消接收文件"), t(
    "Checked when a file starts and about every 10 seconds; files are cancelled while the default network is cellular.",
    "在文件开始传输时及之后约每 10 秒检查一次；默认网络为移动数据时会取消接收。"));
  const advanced = card(t("Advanced", "高级"),
    h("p", { class: "callout", "data-tone": "warning" }, t(
      "For power users. These options change how TailMate redirects DNS and handles transfers. They can break DNS or routing when other modules, firewalls (AFWall+), or scripts change the same rules.",
      "供高级用户使用。这些选项会改变 TailMate 重定向 DNS 和处理传输的方式。若其他模块、防火墙（AFWall+）或脚本修改相同的规则，可能导致 DNS 或路由失效。")),
    h("fieldset", { class: "radio-group" },
      h("legend", { class: "switch-title" }, t("DNS scope", "DNS 范围")),
      help(t("Which Android profiles “Use Tailscale DNS for all apps” redirects.", "“让所有应用使用 Tailscale DNS”重定向哪些 Android 用户资料。")),
      scopeAll.row, scopePersonal.row, scopeWork.row),
    vpnRedirect.row, outageBlock.row, mobileRefuse.row);

  const language = h("select", { "data-language": "", "aria-label": t("Language", "语言") },
    h("option", { value: "en" }, "English"), h("option", { value: "zh-CN" }, "简体中文"));
  language.value = getLanguage();
  const languageCard = card(t("Language", "语言"), h("label", { class: "select-row" }, h("span", null, t("Language", "语言")), language));

  const settingsMissing = help(t("Working…", "处理中…"));
  const settingsSections = h("div", { hidden: true }, signIn, taildrop, dns, updates, engine, maintenance, advanced);
  const settings = h("div", { class: "view", "data-view": "settings", hidden: true }, settingsMissing, settingsSections, languageCard);

  const output = h("pre", { class: "output" });
  const text = h("div", { class: "view", "data-view": "text", hidden: true }, output);

  root.replaceChildren(header, home, settings, text);

  let alertsKey = "";
  const expanded = new Set<string>();
  for (const control of [enable, disable, restart, panel]) allow(control, false);
  show(engine, false);

  function fillFacts(list: HTMLElement, rows: [string, string][]): void {
    list.replaceChildren(...rows.map(([label, value]) => h("div", { class: "fact" }, h("dt", null, label), h("dd", null, value))));
  }

  function renderAlerts(status: RuntimeStatus): void {
    const shown = status.diagnostics.filter((item) => item.severity !== "info");
    const key = JSON.stringify([shown, status.health]);
    if (key === alertsKey) return;
    alertsKey = key;
    alerts.replaceChildren(...shown.map((item) => {
      const detail = explanation(item, status);
      const tone = item.severity === "error" ? "error" : "warning";
      const label = `${item.severity === "error" ? t("Error", "错误") : t("Warning", "警告")}: ${item.message}`;
      if (!detail) return h("p", { class: "callout", "data-tone": tone, "aria-label": label }, item.message);
      const open = expanded.has(item.code);
      detail.hidden = !open;
      const toggle = h("button", { type: "button", class: "callout", "data-tone": tone, "data-callout": item.code, "aria-expanded": String(open), "aria-label": label },
        h("span", null, item.message), h("span", { class: "chevron", "aria-hidden": "true" }, "›"));
      toggle.addEventListener("click", () => {
        const next = detail.hidden;
        detail.hidden = !next;
        toggle.setAttribute("aria-expanded", String(next));
        if (next) expanded.add(item.code); else expanded.delete(item.code);
      });
      return h("div", { class: "callout-item" }, toggle, detail);
    }));
  }

  function renderAdvanced(status: RuntimeStatus): void {
    const settings = status.advanced;
    show(advanced, settings !== null);
    if (!settings) return;
    for (const option of [scopeAll, scopePersonal, scopeWork]) {
      if (option.input.getAttribute("aria-busy") !== "true") option.input.checked = option.input.value === settings.dnsScope;
      allow(option.input, true);
    }
    // Work-profile choices only make sense on a device with a managed profile (unless one is already chosen).
    show(scopePersonal.row, settings.workProfile || settings.dnsScope === "personal");
    show(scopeWork.row, settings.workProfile || settings.dnsScope === "work");
    setChecked(vpnRedirect.input, settings.dnsVpn === "redirect");
    allow(vpnRedirect.input, true);
    setChecked(outageBlock.input, settings.dnsOutage === "block");
    allow(outageBlock.input, true);
    const target = status.systemDns?.target;
    let vpnHelp = t(
      `Off (recommended): apps routed through another VPN keep that VPN's DNS. Tailnet names then resolve only if the VPN's DNS server is your tailnet resolver${target ? ` (${target})` : ""}.`,
      `关闭（推荐）：经其他 VPN 路由的应用继续使用该 VPN 的 DNS。此时只有当该 VPN 的 DNS 服务器就是你的 tailnet 解析器${target ? `（${target}）` : ""}时，才能解析 tailnet 名称。`);
    if (status.systemDns?.privateResolver) vpnHelp += t(
      " Your resolver is a private address, reachable only through the tailnet or LAN, so many VPN apps cannot use it unless they let you set a custom DNS server.",
      "你的解析器是私有地址，只能通过 tailnet 或局域网访问，因此许多 VPN 应用无法使用它，除非允许设置自定义 DNS 服务器。");
    setText(vpnRedirect.summary, vpnHelp);
    setChecked(mobileRefuse.input, settings.taildropMobile === "refuse");
    allow(mobileRefuse.input, true);
  }

  const ui: UI = {
    serverInput,
    folderInput,

    showView(view) {
      const textView = view === "logs" || view === "diagnostics";
      show(home, view === "home");
      show(settings, view === "settings");
      show(text, textView);
      show(back, view !== "home");
      show(brand, view === "home");
      show(reload, view !== "home");
      setText(title, view === "home" ? "TailMate" : view === "settings" ? t("Module settings", "模块设置") : view === "logs" ? t("Logs", "日志") : t("Diagnostic records", "诊断记录"));
      root.dataset.screen = view;
    },

    renderStatus(status, options) {
      const [label, tone] = headline(status);
      setText(headlineText, label);
      dot.dataset.tone = tone;
      setText(subtitle, status.dnsName ?? "");
      show(subtitle, status.dnsName !== null);
      show(stale, options.stale !== null);
      setText(stale, options.stale === "failed"
        ? t("Last known status; the latest refresh failed.", "上次已知状态；最近一次刷新失败。")
        : t("Last known status; refreshing…", "上次已知状态；正在刷新…"));
      statusCard.dataset.stale = String(options.stale !== null);
      fillFacts(factList, facts(status));
      renderAlerts(status);

      const settled = !status.migrationRequired && !status.awaitingEnable;
      allow(enable, (!status.enabled || status.awaitingEnable) && !status.migrationRequired);
      allow(disable, status.enabled && !status.migrationRequired);
      allow(restart, status.enabled && settled);
      allow(panel, settled);

      const blocked = daemonControlsBlocked(status);
      show(settingsMissing, false);
      show(settingsSections, true);
      if (!serverInput.dataset.dirty) serverInput.value = status.controlURL ?? "";
      allow(serverInput, !blocked);
      allow(connect, !blocked);
      show(taildrop, settled);
      setText(receiver, `${t("Receiver", "接收器")}: ${running(status.taildrop.receiver)}`);
      if (!folderInput.dataset.dirty) folderInput.value = status.taildrop.directory;

      show(dnsBlocked, blocked);
      show(acceptDns.row, status.acceptDNS !== null);
      setChecked(acceptDns.input, status.acceptDNS === true);
      allow(acceptDns.input, !blocked);
      const system = status.systemDns;
      show(systemBlock, system !== null);
      if (system) {
        setChecked(systemDns.input, system.enabled);
        allow(systemDns.input, !blocked);
        show(notApplied, system.enabled && !system.applied && !system.fallback);
        show(fallbackNote, system.enabled && system.fallback);
        show(privateState, system.privateDns !== null);
        const mode = system.privateDns === "hostname" ? t("specific provider (bypasses system-wide DNS)", "指定提供商（会绕过系统级 DNS）")
          : system.privateDns === "off" ? t("off", "关闭") : t("automatic (compatible)", "自动（兼容）");
        setText(privateState, `${t("Android Private DNS", "Android 私人 DNS")}: ${mode}`);
        show(privateOff, system.enabled && system.privateDns === "hostname");
      }

      fillFacts(runtimeFacts, [
        [t("Active runtime", "活动运行时"), status.runtime.activeVersion ?? t("Unknown", "未知")],
        [t("Staged runtime", "待应用运行时"), status.runtime.stagedVersion ?? t("None", "无")],
        [t("Previous runtime", "上一运行时"), status.runtime.previousVersion ?? t("None", "无")],
      ]);
      show(stagedNote, status.runtime.stagedVersion !== null);
      show(applyStaged, status.runtime.stagedVersion !== null);
      show(migrate, status.migrationRequired);
      renderAdvanced(status);
    },

    renderStatusError(message) {
      // Like the companion, service controls stay usable when status cannot be read.
      for (const control of [enable, disable, restart, panel]) allow(control, true);
      setText(headlineText, t("Status unavailable", "状态不可用"));
      dot.dataset.tone = "error";
      setText(subtitle, message);
      show(subtitle, true);
      show(stale, false);
      factList.replaceChildren();
      alerts.replaceChildren();
      alertsKey = "";
      setText(settingsMissing, t("Status unavailable. Refresh and try again.", "状态不可用，请刷新后重试。"));
      show(settingsMissing, true);
      show(settingsSections, false);
    },

    renderEngine(status) {
      show(engine, status !== null);
      const standalone = status?.updatePolicy === "engine";
      const rows: [string, string][] = [
        [t("Current engine", "当前引擎"), status?.current || t("Unknown", "未知")],
        [t("Official stable release", "官方稳定版"), status?.latest || t("Not checked", "尚未检查")],
      ];
      if (standalone) rows.push([t("Verified and ready to install", "已校验待安装"), status.staged || t("None", "无")]);
      fillFacts(engineFacts, rows);
      setText(enginePolicy, !status ? "" : standalone
        ? t("Downloaded from Tailscale and verified. Applying briefly restarts the service, retaining your login and settings. No device reboot needed.", "从 Tailscale 官方下载并校验。应用更新会短暂重启服务，保留登录和配置；设备无需重启。")
        : t("This bundled engine includes required Android compatibility patches. To keep those patches, update the full module. Official releases are shown for reference only; standalone engine downloads and installation are disabled.", "内置引擎包含必需的 Android 兼容性补丁。为保留这些补丁，请更新整个模块。官方版本信息仅供参考；已禁用独立引擎的下载与安装。"));
      show(enginePolicy, status !== null);
      show(enginePrepare, standalone && Boolean(status.latest));
      setText(enginePrepare, status?.latest && status.latest === status.current ? t("Download and verify again", "重新下载并校验") : t("Download and verify", "下载并校验"));
      show(engineApply, standalone && Boolean(status.staged));
    },

    renderLogin(result) {
      loginResult.replaceChildren();
      if (!result) return;
      loginResult.append(help(result.authURL
        ? t("Open the sign-in link and complete registration on your server, then refresh status.", "打开登录链接，在服务器完成注册后刷新状态。")
        : t("The server preference was saved. If sign-in is still pending, open the full panel to complete registration, then refresh status.", "服务器设置已保存。如仍需登录，请打开完整面板完成注册后刷新状态。")));
      if (result.authURL) loginResult.append(h("a", { class: "button link-button", href: result.authURL, rel: "noreferrer noopener" }, t("Open sign-in link", "打开登录链接")));
    },

    renderText(value) {
      setText(output, value === null ? t("Working…", "处理中…") : value || t("No records yet", "暂无记录"));
    },

    announce(message, isError = false) {
      show(notice, message !== null);
      if (message === null) return;
      notice.setAttribute("role", isError ? "alert" : "status");
      notice.dataset.tone = isError ? "error" : "info";
      setText(notice, message);
    },
  };
  return ui;
}
