---
"@veltab/ui": patch
"@veltab/console": patch
---

Add shadcn `calendar`, `chart`, and `collapsible` base components to
`@veltab/ui` (generated with the shadcn CLI; new runtime dependencies
`react-day-picker`, `date-fns`, and `recharts`), themed by the Veiled
Tab `--chart-*` tokens, and showcase all three in the design-system
gallery — single and range calendars, an area chart, and a
collapsible — in both light and dark themes. `packages/ui` gains the
`@veltab/ui/*` tsconfig path alias so the shadcn CLI can resolve this
workspace's component aliases.
