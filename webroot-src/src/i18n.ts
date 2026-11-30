export type Language = "en" | "zh-CN";

let language: Language = "en";
try {
  if (localStorage.getItem("tm-language") === "zh-CN") language = "zh-CN";
} catch {
  // Some manager WebViews disable storage; the session still supports switching.
}
document.documentElement.lang = language;

export function getLanguage(): Language { return language; }

export function setLanguage(value: Language): void {
  language = value;
  document.documentElement.lang = value;
  try { localStorage.setItem("tm-language", value); } catch { /* Session-only preference. */ }
}

export function t(english: string, chinese: string): string {
  return language === "zh-CN" ? chinese : english;
}
