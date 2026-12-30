import { de } from "./de";
import { en } from "./en";
import { es } from "./es";
import { ja } from "./ja";
import { ko } from "./ko";
import { ru } from "./ru";
import {
  isLocale,
  LOCALE_OPTIONS,
  LOCALES,
  resolveLocale,
  turnstileLanguage,
  type Locale,
  type Messages,
} from "./types";
import { zhCN } from "./zh-CN";
import { zhTW } from "./zh-TW";

export {
  isLocale,
  LOCALE_OPTIONS,
  LOCALES,
  resolveLocale,
  turnstileLanguage,
  type Locale,
  type Messages,
};

const catalog: Record<Locale, Messages> = {
  en,
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  ja,
  ko,
  de,
  es,
  ru,
};

export function initialLocale(): Locale {
  if (typeof window === "undefined") return "en";
  const saved =
    localStorage.getItem("veltab-locale") ??
    localStorage.getItem("veltab-lang");
  if (isLocale(saved)) return saved;
  if (saved === "zh") return "zh-CN";
  if (saved === "en") return "en";
  return resolveLocale(navigator.language);
}

export function messages(locale: Locale): Messages {
  return catalog[locale];
}
