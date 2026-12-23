import { describe, expect, mock, test } from "bun:test";
import { createElement, type ReactNode } from "react";

/**
 * Regression: in keep-alive `pages` mode the shell renders the page
 * nodes itself and never renders ConsoleApp's `children`. The
 * context provider therefore has to wrap the shell — when it only
 * wrapped `children`, it never mounted and every page calling
 * useConsoleApp threw "useConsoleApp outside ConsoleApp" (the
 * self-hosted console crashed on its first page after login).
 *
 * The shell stand-in below reproduces AppShell's real rendering
 * contract (app-shell.tsx): `pages` set → render page nodes,
 * `children` not rendered; otherwise render `children`.
 */
mock.module("../src/app-shell", () => ({
  AppShell: (props: {
    pages?: { key: string; node: ReactNode }[];
    children?: ReactNode;
  }) =>
    createElement(
      "div",
      null,
      props.pages
        ? props.pages.map((page) => createElement("section", { key: page.key }, page.node))
        : props.children,
    ),
}));
mock.module("../src/command-palette", () => ({
  CommandPalette: () => null,
}));
mock.module("../src/create-browser-dialog", () => ({
  CreateBrowserDialog: () => null,
}));

const { renderToString } = await import("react-dom/server");
const { ConsoleApp, useConsoleApp } = await import("../src/console-app");
type BrowserAdapter = import("../src/adapter").BrowserAdapter;

function ContextProbe() {
  const { locale } = useConsoleApp();
  return createElement("span", null, `probe:${locale}`);
}

const adapter = {} as unknown as BrowserAdapter;

function baseProps() {
  return {
    adapter,
    brand: createElement("span", null, "brand"),
    user: { name: "admin" },
    canOperate: true,
    locale: "en" as const,
    onLocaleChange: () => {},
    theme: "dark" as const,
    onThemeChange: () => {},
    nav: [{ key: "probe", label: "Probe" }],
    activeKey: "probe",
    onNavigate: () => {},
    onOpenBrowser: () => {},
    onSignOut: () => {},
  };
}

describe("ConsoleApp context reach", () => {
  test("pages-mode page nodes can call useConsoleApp", () => {
    const html = renderToString(
      createElement(ConsoleApp, {
        ...baseProps(),
        pages: [{ key: "probe", node: createElement(ContextProbe) }],
      }),
    );
    expect(html).toContain("probe:en");
  });

  test("children-mode content can call useConsoleApp", () => {
    const html = renderToString(
      createElement(ConsoleApp, baseProps(), createElement(ContextProbe)),
    );
    expect(html).toContain("probe:en");
  });
});
