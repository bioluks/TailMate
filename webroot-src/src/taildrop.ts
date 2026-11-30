import { t } from "./i18n";

export function taildropDirectory(value: string): string {
  const sharedPath = /^\/sdcard\/.+/s.test(value) || /^\/storage\/(?:emulated\/[0-9]+|self\/primary|(?!(?:emulated|self)(?:\/|$))[A-Za-z0-9_-]+)\/.+/s.test(value);
  if (!sharedPath || /[\u0000-\u001f\u007f-\u009f]/.test(value) || value.split("/").slice(1).some((part) => !part || part === "." || part === "..")) {
    throw new Error(t("Enter a shared-storage folder such as /sdcard/Download or /storage/emulated/0/Download. Do not use mount roots, empty or . / .. segments, trailing slashes, or control characters.", "请输入共享存储文件夹，例如 /sdcard/Download 或 /storage/emulated/0/Download。不可使用挂载根目录、空路径段、. / .. 路径段、末尾斜杠或控制字符。"));
  }
  return value;
}
