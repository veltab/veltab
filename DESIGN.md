---
name: Veltab
description: "Every tab, a world apart. 多身份，零关联。"
colors:
  primary: "#18181b"
  primary-foreground: "#fafafa"
  brand-indigo: "#4f46e5"
  brand-indigo-hover: "#4338ca"
  link: "#4f46e5"
  telemetry: "#0284c7"
  canvas: "#f6f6fb"
  surface: "#ffffff"
  sidebar: "#fdfdff"
  surface-muted: "#efeff8"
  text-primary: "#111324"
  text-secondary: "#4b5068"
  text-muted: "#60657c"
  border-subtle: "rgba(17, 19, 36, 0.085)"
  success: "#15803d"
  success-muted: "#dcfce7"
  warning: "#b45309"
  warning-muted: "#fef3c7"
  error: "#e11d48"
  error-muted: "#ffe4e6"
  idle: "#64646e"
  idle-muted: "#f4f4f5"
  chart-1: "#4f46e5"
  chart-2: "#0284c7"
  chart-3: "#15803d"
  chart-4: "#b45309"
  chart-5: "#e11d48"
typography:
  body:
    fontFamily: "Inter Variable, Inter, PingFang SC, Hiragino Sans, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "0.875rem"
    lineHeight: "1.25rem"
  body-lg:
    fontFamily: "Inter Variable, Inter, PingFang SC, Hiragino Sans, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "1rem"
    lineHeight: "1.5rem"
  caption:
    fontFamily: "Inter Variable, Inter, PingFang SC, Hiragino Sans, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "0.75rem"
    lineHeight: "1rem"
  title:
    fontFamily: "Inter Variable, Inter, PingFang SC, Hiragino Sans, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "1.125rem"
    lineHeight: "1.75rem"
  headline:
    fontFamily: "Inter Variable, Inter, PingFang SC, Hiragino Sans, Microsoft YaHei, system-ui, sans-serif"
    fontSize: "1.5rem"
    lineHeight: "2rem"
  mono:
    fontFamily: "JetBrains Mono Variable, JetBrains Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.75rem"
    lineHeight: "1rem"
    fontFeature: "tnum"
rounded:
  sm: "6px"
  md: "8px"
  lg: "18px"
  xl: "24px"
  2xl: "28px"
  3xl: "32px"
  4xl: "40px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "32px"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-primary}"
    rounded: "8px"
  badge-running:
    backgroundColor: "{colors.success-muted}"
    textColor: "{colors.success}"
    rounded: "9999px"
    padding: "2px 8px"
---

# Design System: Veltab

<!-- impeccable:design-map -->
Name: Veltab
Colors: primary #18181b, primary-foreground #fafafa, brand-indigo #4f46e5, brand-indigo-hover #4338ca, link #4f46e5, telemetry #0284c7, canvas #f6f6fb, surface #ffffff, sidebar #fdfdff, surface-muted #efeff8, text-primary #111324 (+16 more in the frontmatter)
Fonts: Inter Variable (body, body-lg, caption, title, headline); JetBrains Mono Variable (mono)
Type sizes: body 0.875rem, body-lg 1rem, caption 0.75rem, title 1.125rem, headline 1.5rem, mono 0.75rem
Radius: sm 6px, md 8px, lg 18px, xl 24px, 2xl 28px, 3xl 32px, 4xl 40px
North Star: "Pearl"
Rules:
- The Indigo Reservation Rule. Brand indigo is reserved for AI
- The Iridescent Rule. The iridescent gradient may appear in
- The AA Floor Rule. Every text tier clears 4.5:1 on every surface
- The One-Layer Rule. Border or shadow, never both heavy: a
Elevation:
- Card Shadow: 0 2px 6px rgba(17, 19, 36, 0.04), 0 18px 42px
- Card Shadow Hover: 0 4px 10px rgba(17, 19, 36, 0.05), 0 28px
- Card Lift Shadow: 0 1px 2px rgba(17, 19, 36, 0.04), 0 16px
- Popover Shadow: 0 10px 28px -8px rgba(17, 19, 36, 0.18), 0
- Overlay Scrim: rgba(9, 9, 11, 0.42)
Don't:
- Don't use raw color values or bare HTML controls (`<button>`,
- Don't edit generated shadcn component files, and don't
- Don't spend brand indigo on ordinary actions, or the
- Don't combine a heavy border with a heavy shadow, or nest
- Don't put the plan summary in the sidebar, or add a bottom
Do:
- Do consume tokens through the semantic utilities and `--vt-*`
- Do generate base components with the shadcn CLI in
- Do keep copy concise with direct verbs （观看 / 接管 / 启动 /
- Do name engines `Chromium` / `Firefox` on every user-facing
- Do verify UI changes in the `#/design-system` gallery and
Components (7): Buttons, Instance Cards (signature), Cards, Inputs and Selects, Navigation, Feedback and Loading, Design-System Gallery
Map: packages/ui/src/tokens.css
Map: packages/ui/src/globals.css
Map: packages/ui/src/components/ui/
Map: packages/console
Map: packages/ui
Map: apps/web
Map: scripts/check-ui.mjs
Full: .impeccable/design-full.md (read a section when you need its detail)
