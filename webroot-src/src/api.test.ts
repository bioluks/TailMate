import { afterEach, describe, expect, it, vi } from "vitest";
import { exec, spawn } from "kernelsu";
import { commandFor, runAction } from "./api";

vi.mock("kernelsu", () => ({ exec: vi.fn(), spawn: vi.fn() }));
afterEach(() => { vi.useRealTimers(); Reflect.deleteProperty(globalThis, "ksu"); });

describe("commandFor", () => {
  it("rejects a raw shell action", () => {
    expect(() => commandFor("status-json; id" as never)).toThrow("Unsupported action");
  });

  it.each(["", "/data/adb", "/sdcard", "/sdcard/", "/sdcard/Download/", "/sdcard//Download", "/sdcard/../data", "/storage", "/storage/emulated/0", "/storage/emulated/0/./Download", "/storage/emulated/not-a-user/Download", "/storage/self/primary", "/storage/ABCD-1234", "/storage/self/other/Download", "/sdcard/Download\nrestart", "/sdcard/Download\u0000", "/sdcard/Download\u007f", "/sdcard/Download\u0085"])("rejects unsafe Taildrop input %j before the bridge", (directory) => {
    expect(() => commandFor("taildrop-save-dir", undefined, directory)).toThrow();
  });

  it("sends advanced settings as one validated, quoted stdin line", () => {
    expect(commandFor("set-advanced", undefined, "dnsVpn=redirect")).toMatch(/^printf '%s\\n' 'dnsVpn=redirect' \| .* set-advanced$/);
    expect(commandFor("set-advanced", undefined, "dnsScope=personal")).toContain("'dnsScope=personal'");
  });

  it.each(["", "dnsVpn", "dnsVpn=", "dnsVpn=on", "dnsScope=all=x", "taildropMobile=refuse\nrestart", "dnsScope=all'; id #", "constructor=all", "workProfile=true"])("rejects advanced input %j before the bridge", (value) => {
    expect(() => commandFor("set-advanced", undefined, value)).toThrow();
  });

  it("has a real deadline when the KernelSU callback never arrives", async () => {
    vi.useFakeTimers();
    vi.mocked(exec).mockReturnValue(new Promise(() => {}));
    const pending = expect(runAction("restart")).rejects.toThrow(/90/);
    await vi.advanceTimersByTimeAsync(90_000);
    await pending;
  });

  it("bounds status by the remaining panel-wait budget", async () => {
    vi.useFakeTimers();
    vi.mocked(exec).mockReturnValue(new Promise(() => {}));
    const pending = expect(runAction("status-json", 4_000)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(4_000);
    await pending;
  });

  it("uses the non-blocking spawn bridge when the manager has it", async () => {
    Reflect.set(globalThis, "ksu", { spawn: () => undefined });
    const listeners: Record<string, (value: never) => void> = {};
    const stream = (name: string) => ({ on: (_: string, listener: (value: never) => void) => { listeners[name] = listener; } });
    vi.mocked(spawn).mockImplementation(() => {
      queueMicrotask(() => {
        listeners.stdout!("first" as never);
        listeners.stdout!("second" as never);
        listeners.stderr!("warn" as never);
        listeners.exit!(3 as never);
      });
      return { stdout: stream("stdout"), stderr: stream("stderr"), on: (_: string, listener: (value: never) => void) => { listeners.exit = listener; } } as never;
    });
    const result = await runAction("status-json");
    expect(result).toEqual({ stdout: "first\nsecond", stderr: "warn", exitCode: 3 });
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
    const [shell, args] = vi.mocked(spawn).mock.calls[0]!;
    expect(shell).toBe("sh");
    expect(args).toEqual(["-c", expect.stringContaining("control.sh status-json")]);
  });
});
