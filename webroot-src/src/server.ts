import { t } from "./i18n";

export const DEFAULT_CONTROL_URL = "https://controlplane.tailscale.com";

export function controlURL(value: string): string {
  const input = value.trim() || DEFAULT_CONTROL_URL;
  if (input.length > 2048 || !/^https?:\/\/(?:[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?|\[[0-9a-fA-F:]+\])(?::[0-9]{1,5})?(?:\/[a-zA-Z0-9._~%/-]*)?$/.test(input)) {
    throw new Error(t("Enter an HTTP or HTTPS server URL without credentials, query, or fragment.", "请输入 HTTP 或 HTTPS 服务器地址，不含凭据、查询参数或片段。"));
  }
  try { new URL(input); } catch { throw new Error(t("Invalid server URL or port.", "服务器地址或端口无效。")); }
  return input.replace(/\/+$/, "");
}

export interface LoginResult { controlURL: string; authURL: string }

export function parseLoginResult(text: string): LoginResult {
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== "object" || !("controlURL" in data) || typeof data.controlURL !== "string" || !("authURL" in data) || typeof data.authURL !== "string") {
    throw new Error(t("Invalid sign-in response", "登录响应格式错误"));
  }
  const server = controlURL(data.controlURL);
  if (data.authURL) {
    const url = new URL(data.authURL);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error(t("Invalid sign-in URL", "登录链接无效"));
  }
  return { controlURL: server, authURL: data.authURL };
}
