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

## Overview

**Creative North Star: "Pearl"**

The console's shipped design direction is Pearl (Direction B,
refined as G1): a light, pearl-tinted ground with soft aurora
washes on the page canvas, white cards floating on hairline borders
and deep soft shadows, and a single iridescent gradient reserved
for live-state signals. The shell is full-bleed — flush sidebar, no
outer frame — and the content stage stays transparent so the aurora
ground shows through, with only a faint violet tint at the top of
the page. A dark theme is maintained as a second, flatter theme
over the same tokens; the system is light-first, not dark-first.

**Key Characteristics:**

- Light pearl canvas (`#f6f6fb`) with fixed aurora washes (violet,
  pink, blue); text always sits on cards or the sidebar surface,
  never directly on a wash.
- Near-black primary actions (`#18181b`); brand indigo is a
  reserved accent, never the default button fill.
- Hairline borders plus soft layered shadows; never a heavy border
  and a heavy shadow together.
- Every text tier clears WCAG AA (≥ 4.5:1) on every surface it can
  render on, in both themes; generated-component alpha colors that
  would fall below AA are rerouted to token tiers.
- One token source: `packages/ui/src/tokens.css` (values) and
  `packages/ui/src/globals.css` (Tailwind theme mapping and
  component corrections). Apps never redefine tokens.

## Colors

A Zinc-derived neutral system tinted toward indigo, one reserved
brand indigo, one telemetry cyan, and a four-state semantic
palette. Values below are the light theme; dark-theme values follow
in parentheses where they differ.

### Primary

- **Near-Black** (#18181b; dark #fafafa): Primary buttons, active
  sidebar items, focus ring. Primary actions are neutral, not brand
  colored; the hover state is the same color at 88% mix.

### Brand

- **Brand Indigo** (#4f46e5; dark #818cf8): Brand fills, the logo
  gradient's head, chart 1. Hover deepens to **Indigo Deep**
  (#4338ca; dark #a5b4fc).
- **Link Indigo** (#4f46e5; dark #818cf8): Indigo rendered as text —
  links, link-variant buttons and badges — always routes through
  the link token so it keeps AA on every surface.
- **Iridescent Gradient** (linear, 100deg: #4f46e5 → #7c3aed 38% →
  #0ea5e9; dark brand gradient is 135deg #818cf8 → #38bdf8): The
  brand gradient, restricted by The Iridescent Rule below.

### Telemetry

- **Telemetry Cyan** (#0284c7; dark #38bdf8): Live stream metrics
  and data-plane signals only, on **Telemetry Tint** (#e0f2fe; dark
  #0c4a6e).

### Status

- **Running Green** (#15803d on #dcfce7; dark #4ade80 on #14532d)
- **Warning Amber** (#b45309 on #fef3c7; dark #fbbf24 on #78350f):
  also the Take over action color.
- **Error Rose** (#e11d48 on #ffe4e6; dark #ef4444 on #7f1d1d):
  destructive actions use the same rose.
- **Idle Zinc** (#64646e on #f4f4f5; dark #a1a1aa on #27272a)

### Neutral

- **Pearl Canvas** (#f6f6fb; dark #09090b): Page ground under the
  aurora washes.
- **Surface White** (#ffffff; dark #09090b): Cards and content
  surfaces. **Elevated** is the same white in light (dark #111114)
  for popovers, dialogs, and menus.
- **Sidebar Pearl** (#fdfdff; dark #111114): The shell's navigation
  surface, a half-step off the canvas.
- **Muted Surface** (#efeff8; dark #27272a): Secondary buttons,
  muted fills, skeleton base.
- **Text tiers** — Primary **Ink** (#111324; dark #fafafa),
  Secondary (#4b5068; dark #d4d4d8), Muted (#60657c; dark #a1a1aa).
  Three tiers only; placeholders, inactive tabs, and sidebar group
  labels all render at the muted tier, never at reduced opacity.
- **Borders** — Subtle `rgba(17, 19, 36, 0.085)` and Default
  `rgba(17, 19, 36, 0.14)` (dark #27272a / #3f3f46); focus borders
  use indigo at 55% (dark 65%).

### Charts

Chart 1–5 reuse the semantic order: indigo #4f46e5, cyan #0284c7,
green #15803d, amber #b45309, rose #e11d48 (dark: #818cf8, #38bdf8,
#4ade80, #fbbf24, #ef4444).

### Named Rules

**The Indigo Reservation Rule.** Brand indigo is reserved for AI
states, links, active focus cues, and brand fills. Ordinary primary
actions stay near-black; status colors stay semantic. Indigo
appearing anywhere else is a defect.

**The Iridescent Rule.** The iridescent gradient may appear in
exactly three places: the running instance card's preview rim (full
strength; soft at 45% while starting or failed), the active nav
item's left indicator, and the focus ring on primary actions and
cards. Never as a button fill, never behind text.

**The AA Floor Rule.** Every text tier clears 4.5:1 on every surface
it may render on, in both themes. If a generated component's alpha
color would break the floor, reroute it to a token tier in
`globals.css` — never edit the generated component.

## Typography

**Body Font:** Inter Variable (self-hosted via Fontsource), falling
back to Inter, PingFang SC, Hiragino Sans, Microsoft YaHei, then
system-ui — one stack serves Latin and CJK.
**Mono Font:** JetBrains Mono Variable, for data only.

The character is quiet and dense: a 14px base, medium-weight
labels, and mono reserved for values a user might copy or compare.

### Hierarchy

- **Headline** (24px / 32px): Page-level titles, rare.
- **Title** (18px / 28px): Section and dialog titles.
- **Body** (14px / 20px): The default for UI text; the body element
  itself is set at this size.
- **Body LG** (16px / 24px): Long-form reading surfaces.
- **Caption** (12px / 16px): Meta text, timestamps, group labels
  (uppercase, tracked, muted tier when used as a group label).
- **Mono** (12px, tabular numbers): IDs, seeds, versions, metrics,
  endpoints. Anything numeric that refreshes renders in mono or with
  `tabular-nums` so digits never shift.

## Layout

- **Shell:** Full-bleed sidebar layout; the sidebar is 16rem wide
  (3rem collapsed to icons), flush to the viewport edge with no
  outer frame or page margin. The plan summary lives only in the
  avatar popover menu, not in the sidebar body.
- **Stage:** The content stage is transparent over the aurora
  canvas, with a faint violet stage tint fading out over the top
  240px of the page.
- **Spacing:** A 4px grid (Tailwind's default spacing scale);
  control heights step 24 / 28 / 32 / 36px (xs / sm / default / lg).
- **Breakpoints:** Tailwind defaults — sm 640px, md 768px, lg
  1024px, xl 1280px, 2xl 1536px. On small screens the sidebar
  collapses to a sheet; there is no bottom navigation bar.
- **Density:** Compact-operational. Rows and cards pack tightly;
  whitespace comes from the grid, not from padding inflation.

## Elevation & Depth

Depth is tonal first, shadow second: surfaces step canvas →
sidebar → card → elevated, separated by hairline borders, and
shadows stay soft and wide rather than dark and tight. Instance
cards float deeper than generic cards and lift 2px on hover
(transform and shadow only, no layout shift). The dark theme drops
to a single faint shadow per surface — borders carry the depth.

### Shadow Vocabulary

- **Card Shadow** (`0 2px 6px rgba(17, 19, 36, 0.04), 0 18px 42px
  -18px rgba(24, 28, 60, 0.12)`): Resting cards, always paired with
  the 1px border ring (`0 0 0 1px var(--border)`).
- **Card Shadow Hover** (`0 4px 10px rgba(17, 19, 36, 0.05), 0 28px
  52px -16px rgba(24, 28, 60, 0.2)`): Interactive cards on hover.
- **Card Lift Shadow** (`0 1px 2px rgba(17, 19, 36, 0.04), 0 16px
  40px -16px rgba(38, 32, 92, 0.2)`; hover `0 2px 4px rgba(17, 19,
  36, 0.05), 0 24px 48px -16px rgba(38, 32, 92, 0.26)`): Instance
  cards in the browser list.
- **Popover Shadow** (`0 10px 28px -8px rgba(17, 19, 36, 0.18), 0
  28px 60px -16px rgba(24, 28, 64, 0.24)`): Dialogs, menus,
  popovers, sheets — always on the elevated surface with the
  default border.
- **Overlay Scrim** (`rgba(9, 9, 11, 0.42)` + 2px backdrop blur;
  dark `rgba(0, 0, 0, 0.62)`): Modal overlays.

### Named Rules

**The One-Layer Rule.** Border or shadow, never both heavy: a
surface gets a hairline border plus at most a soft shadow. No
nested bordered boxes inside cards; grouping inside a card is done
with hairlines and spacing.

## Shapes

- **Radius scale:** 6 / 8 / 18 / 24 / 28 / 32 / 40px (sm → 4xl in
  the theme), with effective component radii pinned by the
  data-slot layer: controls (buttons, inputs, selects, tab lists)
  at 6px, cards at 8px, badges and pills fully round.
- **Concentric pairs:** The instance preview frame is 14px outside
  / 12.5px inside (a 1.5px rim); nested surfaces derive their
  radius from the outer radius minus the gap, never the same value
  twice.
- **Borders:** Hairlines only — the subtle tier for structure, the
  default tier for controls and popovers. No 2px decorative
  borders; focus is shown by ring and shadow, not a thicker border.

## Components

Base components are shadcn (style radix-nova, Tailwind v4, CSS
variables, Lucide icons), generated by the shadcn CLI into
`packages/ui/src/components/ui/` and never hand-edited:
alert-dialog, avatar, badge, breadcrumb, button, calendar, card,
chart, checkbox, collapsible, command, context-menu, dialog,
dropdown-menu, empty, field, input, input-group, kbd, label,
pagination, popover, progress, radio-group, scroll-area, select,
separator, sheet, sidebar, skeleton, slider, sonner, switch, table,
tabs, textarea, tooltip. Theming is tokens only; upstream defaults
that fight the system (shared radii, canvas-colored popovers, alpha
colors under AA) are corrected by the data-slot layer in
`globals.css`, never by editing generated files.

`packages/console` composes these into the shared console both
editions mount; edition differences are `BrowserAdapter`
capabilities, never UI forks.

### Buttons

Neutral and compact. The primary (default) variant is a near-black
fill with near-white text at 32px height, 14px medium text, 6px
radius; hover mixes the fill to 88%, active nudges 1px down,
focus-visible draws a 3px ring at 50% ring color, disabled drops to
50% opacity. Sizes step xs 24 / sm 28 / default 32 / lg 36px, with
matching icon sizes. Outline, secondary, and ghost variants stay on
neutral surfaces; destructive is a rose tint, never a solid red
fill (dark theme routes it to the error tint so its text keeps AA);
the link variant renders in Link Indigo with an underline on hover.

### Instance Cards (signature)

The browser list's card: a preview block framed by the 1.5px rim
that carries the instance's state — iridescent at full strength
while running, soft iridescent while starting or failed, plain
hairline while stopped — over the Card Lift Shadow, lifting 2px on
hover. State is read from the rim and the status badge (mono, pill,
semantic tint), not from prose.

### Cards

White surface, 8px radius, the 1px border ring plus Card Shadow.
Cards never contain bordered inner boxes; sections inside a card
separate with hairlines and spacing.

### Inputs and Selects

6px radius, default-tier border, popover-surface menus with the
Popover Shadow. Placeholders render at the muted text tier at full
opacity. Focus uses the ring token (near-black in light, light zinc
in dark); brand-focus borders use the indigo focus border token.

### Navigation

The sidebar: near-white surface, menu buttons with a 3px
iridescent left indicator on the active item, count badges on nav
items, and the account/plan summary confined to the avatar popover.
A route progress bar (indigo, sliding) appears only when navigation
takes longer than 150ms.

### Feedback and Loading

Skeletons are solid blocks in the skeleton token with a highlight
band sweeping every 1.8s (not an opacity pulse); under
`prefers-reduced-motion` the sweep, the card lift, and theme
transitions all switch off. Theme switching cross-fades colors on
large surfaces over 0.18s instead of flashing. Motion runs on
`cubic-bezier(0.2, 0, 0, 1)` for composed movement and `ease-out`
for state changes.

### Design-System Gallery

The console ships a living gallery (`#/design-system` in the
open-source console) whose swatches read computed token values at
runtime and whose text-tier rows compute live WCAG contrast ratios
in both themes — the token floor is re-verified by the page itself
rather than asserted here.

## Do's and Don'ts

### Do:

- **Do** consume tokens through the semantic utilities and `--vt-*`
  variables from `packages/ui/src/tokens.css` and
  `packages/ui/src/globals.css` — the single token source.
- **Do** generate base components with the shadcn CLI in
  `packages/ui`; correct upstream behavior in the `globals.css`
  data-slot layer.
- **Do** keep copy concise with direct verbs （观看 / 接管 / 启动 /
  停止）, and add every new console string to all 8 locales in the
  same change.
- **Do** name engines `Chromium` / `Firefox` on every user-facing
  surface (ADR-0031); upstream project names stay in build scripts
  and ADRs.
- **Do** verify UI changes in the `#/design-system` gallery and
  against the AA floor in both themes.

### Don't:

- **Don't** use raw color values or bare HTML controls (`<button>`,
  `<input>`, …) in `apps/web` or `packages/console` —
  `scripts/check-ui.mjs` enforces this in CI.
- **Don't** edit generated shadcn component files, and don't
  redefine `--vt-*` or shadcn variables in an app.
- **Don't** spend brand indigo on ordinary actions, or the
  iridescent gradient outside its three sanctioned places.
- **Don't** combine a heavy border with a heavy shadow, or nest
  bordered boxes inside cards.
- **Don't** put the plan summary in the sidebar, or add a bottom
  navigation bar on mobile.
