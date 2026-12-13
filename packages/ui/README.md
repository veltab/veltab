# @veltab/ui

Veiled Tab design system: shadcn CLI-generated components
(style `radix-nova`, Tailwind v4, CSS variables) themed through
`src/globals.css`. Consumed as source, like `@veltab/console`:

```css
@import "tailwindcss";
@import "@veltab/ui/globals.css";
```

```tsx
import { Button } from "@veltab/ui/components/ui/button";
import { cn } from "@veltab/ui/lib/utils";
```

`globals.css` carries `@source` for this package's components, so
consumers do not configure Tailwind scanning for it. Dark theme is
the `.dark` class; light is `:root` / `.light`.

## Rules

1. **Never hand-write a base component.** Missing component?
   `bun x shadcn@latest add <name>` in this directory. If the CLI
   or registry fails, report the blocker — do not substitute a
   hand-written copy.
2. **Restyle through tokens, not component edits.** Colors,
   radius, fonts and density live in `src/globals.css`
   (`--vt-*` spec values mapped onto shadcn semantic variables).
   Keep the diff against upstream generated files as small as
   possible so `shadcn add --overwrite` stays a clean upgrade.
3. **No raw color values in pages.** Use semantic utilities
   (`bg-card`, `text-muted-foreground`, `border-border`, …) or
   `--vt-*` variables. Hex/rgba literals belong in
   `src/globals.css` only.
4. **Record every edit to a generated file** in the log below:
   file, change, reason.
5. Combobox is a composition (command + popover), not a registry
   component; build it in the consuming app from those two.

## Generated inventory (shadcn 4.24.1, 2026-12-14)

`init --base radix --preset nova --no-monorepo --css-variables -y`,
then `add -y` with: alert-dialog, avatar, badge, breadcrumb,
button, card, checkbox, command, context-menu, dialog,
dropdown-menu, empty, field, input, input-group, kbd, label,
pagination, popover, progress, radio-group, scroll-area, select,
separator, sheet, sidebar, skeleton, slider, sonner, switch,
table, tabs, textarea, tooltip. Nothing requested was missing
from the registry. `sidebar` also generated `src/hooks/use-mobile.ts`;
`sonner` pulls `next-themes` (upstream dependency, used only for
its `useTheme` hook).

## Modification log

No generated component file has been edited. All customization is
in files the CLI expects the project to own:

| File | Change | Reason |
| --- | --- | --- |
| `src/globals.css` | Replaced neutral oklch values with Veiled Tab tokens (dark spec values; light per veltab-cloud), Geist/Inter/HarmonyOS Sans SC/PingFang SC + JetBrains Mono/Geist Mono stacks, radius scale sm 4 / md 6 / lg 8 / xl 12, `@source` for package components, base body 14px/20px + tabular mono | Theme is token-driven (rule 2); consumers must not redefine tokens |
| `src/globals.css` `@layer components` | data-slot density/visibility rules: controls 6px radius (upstream shares menu radius `rounded-lg`), popover/dialog/menu surfaces elevated + border + shadow, overlay veil, primary hover indigo-hover, `cubic-bezier(0.16,1,0.3,1)` easing on interactive slots | Controls 6px / menus 8px / cards 12px and Veiled Tab motion without touching generated files |
| `package.json` | `exports` (`./globals.css`, `./lib/utils`, `./components/ui/*`, `./hooks/*`), peer react/react-dom, package metadata mirroring `@veltab/console` | Source consumption by apps/web and packages/console |
| `tsconfig.json` | `@veltab/ui/*` → `./src/*` path (CLI derived component aliases from it) | In-package typecheck + alias generation |
| (scaffold, removed) | Temporary `vite.config.ts` / `index.html` / `src/main.tsx` + vite devDeps existed only so `shadcn init` could detect a framework in a bare package; deleted immediately after init | CLI refuses to init without a detected framework; no scaffold remains |
