import { exec, spawn } from "kernelsu";
import { t } from "./i18n";
import { controlURL } from "./server";
import { taildropDirectory } from "./taildrop";

export type ModuleAction =
  | "status-json"
  | "enable"
  | "disable"
  | "restart"
  | "logs"
  | "web-restart"
  | "diagnostics"
  | "migration-status"
  | "migrate-legacy"
  | "engine-status"
  | "engine-check"
  | "engine-prepare"
  | "engine-apply"
  | "apply-staged"
  | "login-server"
  | "taildrop-save-dir"
  | "enable-dns"
  | "disable-dns"
  | "enable-system-dns"
  | "disable-system-dns"
  | "private-dns-off"
  | "set-advanced";
export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

const SERVICE = "/data/adb/modules/TailMate/control.sh";
const ACTIONS: ReadonlySet<string> = new Set([
  "status-json",
  "enable",
  "disable",
  "restart",
  "logs",
  "web-restart",
  "diagnostics",
  "migration-status",
  "migrate-legacy",
  "apply-staged",
  "login-server",
  "taildrop-save-dir",
  "enable-dns",
  "disable-dns",
  "enable-system-dns",
  "disable-system-dns",
  "private-dns-off",
  "set-advanced",
  "engine-status", "engine-check", "engine-prepare", "engine-apply",
]);

/** `set-advanced` keys and their allowed values (shared contract). */
export const ADVANCED_VALUES = {
  dnsScope: ["all", "personal", "work"],
  dnsVpn: ["skip", "redirect"],
  dnsOutage: ["fallback", "block"],
  taildropMobile: ["allow", "refuse"],
} as const;

export function advancedSetting(value: string): string {
  const [key, setting, ...rest] = value.split("=");
  const allowed: readonly string[] | undefined = Object.hasOwn(ADVANCED_VALUES, key ?? "") ? ADVANCED_VALUES[key as keyof typeof ADVANCED_VALUES] : undefined;
  if (!allowed || rest.length > 0 || !allowed.includes(setting ?? "")) {
    throw new Error(t("Unsupported advanced setting", "不支持的高级设置"));
  }
  return value;
}

function deadlineFor(action: ModuleAction, remainingMs?: number): number {
  if (!ACTIONS.has(action)) {
    throw new Error("Unsupported action");
  }
  const maximum = action === 'engine-prepare' ? 180_000 : ["status-json", "logs", "diagnostics", "migration-status"].includes(action) ? 40_000 : 90_000;
  if (remainingMs !== undefined && (!Number.isFinite(remainingMs) || remainingMs < 2_000)) {
    throw new Error(t("Operation timed out. Refresh status to check the result.", "操作超时，请刷新状态确认结果"));
  }
  return Math.min(remainingMs ?? maximum, maximum);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function commandFor(action: ModuleAction, remainingMs?: number, input?: string): string {
  const deadline = deadlineFor(action, remainingMs);
  // Leave time for the native callback after terminating a stalled shell command.
  const cushion = deadline >= 10_000 ? 5_000 : 1_000;
  const seconds = Math.max(1, Math.floor((deadline - cushion) / 1_000));
  const command = `/data/adb/ksu/bin/busybox timeout -s KILL ${seconds} sh ${SERVICE} ${action}`;
  const value = action === "login-server" ? controlURL(input ?? "")
    : action === "taildrop-save-dir" ? taildropDirectory(input ?? "")
    : action === "set-advanced" ? advancedSetting(input ?? "")
    : undefined;
  return value === undefined ? command : `printf '%s\\n' ${shellQuote(value)} | ${command}`;
}

/**
 * KernelSU(-Next) runs `ksu.exec` synchronously on the page's JavaScript thread: the page cannot
 * paint, so taps appear seconds late. `ksu.spawn` enqueues the job and streams lines back, so the
 * page stays responsive. Managers without spawn fall back to exec.
 */
interface ShellResult { errno: number; stdout: string; stderr: string }

function spawnShell(command: string): Promise<ShellResult> {
  const { promise, resolve, reject } = Promise.withResolvers<ShellResult>();
  const stdout: string[] = [];
  const stderr: string[] = [];
  try {
    const child = spawn("sh", ["-c", shellQuote(command)]);
    child.stdout.on("data", (line: string) => stdout.push(line));
    child.stderr.on("data", (line: string) => stderr.push(line));
    child.on("exit", (code: number) => resolve({ errno: code, stdout: stdout.join("\n"), stderr: stderr.join("\n") }));
  } catch (error) {
    reject(error instanceof Error ? error : new Error(String(error)));
  }
  return promise;
}

function hasSpawn(): boolean {
  const bridge: unknown = Reflect.get(globalThis, "ksu");
  return typeof bridge === "object" && bridge !== null && "spawn" in bridge && typeof bridge.spawn === "function";
}

export async function runAction(action: ModuleAction, remainingMs?: number, input?: string): Promise<CommandResult> {
  const deadline = deadlineFor(action, remainingMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(t(`Operation timed out (${deadline / 1_000}s). Refresh status to check the result.`, `操作超时 (${deadline / 1_000}s)，请刷新状态确认结果`))), deadline);
    });
    const command = commandFor(action, remainingMs, input);
    const result = await Promise.race([hasSpawn() ? spawnShell(command) : exec(command), expired]);
    return {
      stdout: String(result.stdout ?? ""),
      stderr: String(result.stderr ?? ""),
      exitCode: Number(result.errno),
    };
  } finally {
    clearTimeout(timer);
  }
}
