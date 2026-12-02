# Design System: TripSight

**Version:** 1.0 · **Date:** 2026-12-02 · **Status:** Approved (v1.0, 2026-12-02). Greenfield: there is no existing brand. The visual direction below was settled on a rendered preview of all five pages.

## 1. Design Direction

TripSight looks like an operations console for a rail network: a dark, quiet canvas, dense but ordered numbers, small monospaced labels, and one warm accent. The chrome stays neutral so that the data colours (delay buckets, operators, the selected route) are the loudest thing on screen.

- **Dark by default, light on request.** The dashboard opens in the dark theme. A toggle in the top bar switches to the light theme, and the choice is remembered on that device. Both themes are first-class: every token below has a dark and a light value.
- **One accent: signal orange.** Orange marks the brand, the selected item, the primary action and the archive series in charts. It is never a delay colour, so the delay scale avoids orange.
- **No NS colours.** It avoids NS yellow and blue. TripSight must never look like an operator's product, and the live feed's terms forbid that too.
- **Colour-blind safe.** The delay scale never relies on red against green alone.
- **Instrument typography.** Section labels, codes, times and badges are set in a monospace in capitals; prose and headings in a neutral sans. Numbers use tabular figures.

## 2. Color Tokens

Every colour is a token with a dark and a light value. The components get them through shadcn/ui's CSS variables (section 5). Contrast ratios are WCAG 2.x values computed for the exact hex pairs listed (2026-12-02).

### Brand
| Token | Dark | Light | Usage |
|---|---|---|---|
| `color-primary` | `#FF8A1F` | `#FF8A1F` | Fills: primary button, logo tile, selected icon tile, archive series, selected route |
| `color-primary-foreground` | `#0A0A0B` | `#0A0A0B` | Text and icons on a `color-primary` fill: 8.39:1 |
| `color-primary-text` | `#FF8A1F` | `#B45309` | Orange used *as text* (links, the headline KPI value). Dark: 7.94:1 on `surface`. Light: 5.02:1 on white, 4.68:1 on `background` |

In the light theme `#FF8A1F` is only a fill or a 3 px line: as text it reaches 2.36:1 on white.

### Neutrals
| Token | Dark | Light | Usage |
|---|---|---|---|
| `background` | `#0A0A0B` | `#F6F7F9` | Page, top bar, icon rail |
| `surface` | `#121214` | `#FFFFFF` | Panels and cards |
| `surface-raised` | `#18181B` | `#F6F7F9` | Inputs, nested boxes, the selected list row |
| `surface-hover` | `#1C1C20` | `#EEF0F3` | Hover fill, the selected rail item, table row dividers |
| `border` | `#232327` | `#ECEEF1` | Panel and card borders (decorative) |
| `border-strong` | `#2E2E33` | `#E8EAED` | Input borders, code boxes, axis baselines |
| `foreground` | `#EDEDEF` | `#0E1116` | Primary text. Dark: 16.93:1. Light: 18.91:1 |
| `foreground-soft` | `#C4C4CC` | `#3A3F44` | Secondary prose inside panels. Dark: 10.22:1 on `surface-raised` |
| `muted-foreground` | `#8B8B94` | `#5B6270` | Labels, captions, axis ticks, timestamps. Dark: 5.54:1 on `surface`, 5.86:1 on `background`. Light: 6.13:1 on white, 5.72:1 on `background` |
| `chart-grid` | `#1C1C20` | `#F0F1F4` | Gridlines (decorative; the axis labels carry the values) |
| `chart-axis` | `#2E2E33` | `#8B919B` | Zero line and axis baseline. Light: 3.17:1 |

### Semantic (interface states)
Badges are solid fills with dark text in both themes; change chips use a tint.

| Token | Fill / text | Usage | Contrast |
|---|---|---|---|
| `badge-on-time` | `#2FB8A6` / `#04201C` | ON TIME | 6.94:1 |
| `badge-minor` | `#E9C649` / `#0A0A0B` | +5 to +14 MIN, feed warnings, ILLUSTRATIVE DATA | 11.91:1 |
| `badge-major` | `#F2665A` / `#0A0A0B` | +15 MIN or more | 6.43:1 |
| `badge-cancelled` | transparent, 1 px `#71717A` ring / `foreground` | CANCELLED | text as `foreground` |
| `badge-provisional` | `#7C4DDB` / `#FFFFFF` | PROVISIONAL (FR-11) | 5.33:1 |
| `chip-better` | dark `#12302C` / `#5FD8C2` · light `#E9F6EF` / `#147A4B` | "↑ 0.8 PP" when the change is good | 8.14:1 · 4.83:1 |
| `chip-worse` | dark `#3A1A17` / `#F2877D` · light `#FDECEC` / `#B42318` | "↑ 0.1 PP" when the change is bad | 6.37:1 · 5.76:1 |
| `chip-neutral` | dark `#1C1C20` / `#C4C4CC` · light `#EEF0F3` / `#3A3F44` | Counts without a direction ("14 FLAGGED") | ≥ 9:1 |

Colour of a change chip follows its meaning, not its arrow: fewer cancellations is "better" even though the arrow points down.

### Data palettes

**Delay scale.** Map markers, delay buckets, stacked bars and the small dot next to a delay. Teal → yellow → coral → magenta, with grey for cancelled.

| Token | Dark | Light | Bucket |
|---|---|---|---|
| `delay-on-time` | `#2FB8A6` (7.60:1 on `surface`) | `#2F9E8F` (3.28:1 on white) | < 5 min (On Time) |
| `delay-minor` | `#E9C649` (11.26:1) | `#E9B949` (1.83:1: **needs the stroke rule**) | 5–14 min |
| `delay-major` | `#F2665A` (6.08:1) | `#E0692E` (3.37:1) | 15–29 min |
| `delay-severe` | `#E04F9A` (5.13:1) | `#A3195B` (7.38:1) | ≥ 30 min |
| `delay-cancelled` | `#71717A` (3.87:1) | `#3A3F44` (10.64:1) | Cancelled; also shown by the word CANCELLED or a dashed line, not only by colour |

Stroke rule (light theme only): every map marker and legend swatch gets a 2 px `surface` halo plus a 1 px `#232C33` stroke where the fill is under 3:1. In the dark theme the fills already pass 3:1, and markers get a 2 px `background` halo so that touching markers stay apart.

**Heatmap scale (on-time percentage).** Brighter or stronger means *later*, so problem hours are what the eye finds first. Five steps:

| Step | On time | Dark | Light |
|---|---|---|---|
| 1 | ≥ 94% | `#1C1C20` | `#F1F2F4` |
| 2 | 91–94% | `#4A2A12` | `#FCE3C9` |
| 3 | 88–91% | `#8A4A14` | `#F8B97A` |
| 4 | 85–88% | `#D06A16` | `#EE8A2E` |
| 5 | < 85% | `#FF8A1F` | `#C2560A` |

Hours without service are an empty cell with a 1 px dashed `border-strong` outline. Every cell has its value in a tooltip, and the chart has a "View as table" link.

**Categorical scale (operators).** Okabe–Ito, in a fixed order of operator codes, so that an operator keeps its colour on every chart:

| Operator | Colour | Note |
|---|---|---|
| Arriva | `#0072B2` | 3.61:1 on dark `surface` |
| Qbuzz | `#E69F00` | Light theme: stroke rule |
| Keolis | `#009E73` | |
| NS | `#CC79A7` | |
| DB | `#56B4E9` | Light theme: stroke rule |
| NS International | `#D55E00` | |
| (7th) | `#F0E442` | Light theme: stroke rule |
| (8th) | `foreground` | |

**Chart series.** Archive series: `color-primary`, solid, 2.5 px, with a 0.08-opacity area fill. Provisional (live) series: dark `#A78BFA` (6.88:1) / light `#5B3FA0`, dashed `6 5`. Feed-volume bars: `#2E6BD6`, latest bar `#5B8DEF`. A diverging chart puts late values above the zero line in `delay-major` and early values below it in `delay-on-time`.

## 3. Typography

- **Families:**
  - **Geist** (400, 500, 600) for headings, prose, list rows and table cells.
  - **Geist Mono** (400, 500, 600) for section labels, station codes, train numbers, times, dates, axis ticks and badges.
  - Both are OFL-licensed and self-hosted through `next/font`.
  - Fallback: `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` and `ui-monospace, "SF Mono", Menlo, monospace`.
  - *Why:* the mono labels give the console character; Geist keeps the prose neutral and has true tabular figures.
- **Numerals:** `font-variant-numeric: tabular-nums` everywhere numbers appear.

| Token | Family | Size / line height | Weight | Use |
|---|---|---|---|---|
| `text-hero` | Geist | 56 / 60 px, −0.04em | 600 | The one headline figure on a page (match rate) |
| `text-display` | Geist | 30–34 / 36–38 px, −0.03em | 600 | KPI value on a stat card |
| `text-h1` | Geist | 22 / 30 px, −0.01em | 600 | Page title, one per page |
| `text-title` | Geist | 15 / 22 px | 600 | Panel title in the live map, wordmark |
| `text-body` | Geist | 13 / 20 px | 400–500 | List rows, table cells, prose |
| `text-caption` | Geist | 12 / 18 px | 400 | Notes under figures, footer |
| `text-label` | Geist Mono | 11 / 16 px, uppercase, 0.04em | 600 | Section labels ("ON-TIME % BY MONTH"), table headers at 10 px / 500 |
| `text-code` | Geist Mono | 10–12 px | 500–600 | Station codes, train numbers, times, badges |

## 4. Spacing & Layout

**Spacing scale.** Base unit 4 px: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64.

**Border radius.**

| Token | Value | Use |
|---|---|---|
| `radius-xs` | 4 px | Badges, code boxes, bars |
| `radius-sm` | 6 px | Segmented-control buttons, icon tiles |
| `radius-md` | 8 px | Inputs, buttons, tooltips |
| `radius-lg` | 10 px | Rail items, map controls, nested boxes |
| `radius-xl` | 14 px | Panels and cards |

**Elevation.** Panels rely on their border, not on shadow. Only floating panels over the map get `0 16px 40px rgba(0, 0, 0, 0.45)` (dark) or `0 8px 24px rgba(16, 24, 40, 0.12)` (light).

**Shell.**
- **Top bar**, 52 px: logo tile and wordmark, a divider, the page title in `muted-foreground`; on the right the date and time, the feed age ("FEED 18 S AGO" with a status dot) and the theme toggle.
- **Icon rail**, 56 px: one 40 px item per page, with a tooltip. The active item has a `surface-hover` fill, a 1 px `border-strong` ring and an orange icon.
- **Content:** full width, 24 px padding, 16 px gap between panels. The live map is full-bleed instead.

**Live map layout.**
- **List panel**, 330 px on the left, scrolling on its own: search, filter chips (ALL / DELAYED / CANCELLED), then one row per train.
- **Map:** fills the rest.
- **Floating panels:**
  - the delay legend at the top left;
  - the detail panel (320 px) at the top right;
  - a strip of three mini-charts at the bottom;
  - the map controls (recentre, layers, zoom).

**Breakpoints.**

| Token | Min width | Layout |
|---|---|---|
| `sm` | 640 px | KPI cards two per row |
| `md` | 768 px | Below this, the icon rail becomes a sheet opened from a menu button in the top bar, and the live map's list panel and detail panel become bottom sheets |
| `lg` | 1024 px | KPI cards four per row; a chart beside its companion panel |
| `xl` | 1280 px | The live map shows the list panel, map and detail panel at once |

A heatmap or wide table scrolls horizontally inside its own panel, never the whole page. Charts keep a minimum height of 180 px.

## 5. Component Patterns

Components come from **shadcn/ui** (Tailwind). The tokens above are written as its CSS variables, once for `.dark` and once for `:root`, so no component sets a raw colour.

| shadcn variable | Token |
|---|---|
| `--background` | `background` |
| `--foreground` | `foreground` |
| `--card`, `--popover` | `surface` |
| `--muted`, `--secondary`, `--accent` | `surface-hover` |
| `--muted-foreground` | `muted-foreground` |
| `--border`, `--input` | `border`, `border-strong` |
| `--primary`, `--primary-foreground` | `color-primary`, `color-primary-foreground` |
| `--ring` | `color-primary` |
| `--destructive` | `delay-major` (dark) / `#B42318` (light) |
| `--chart-1` … `--chart-5` | archive series, provisional series, feed volume, `delay-major`, `delay-on-time` |
| `--sidebar-*` | the `background`, `surface-hover` and `color-primary` values of the icon rail |
| `--radius` | 10 px (`radius-lg`); shadcn derives the smaller steps |

**Theme.** The theme is a `dark` class on `<html>`, set before the first paint so the page never flashes light. The default is dark whatever the operating system prefers; the toggle in the top bar stores the choice on the device. The toggle is a ghost icon button (moon / sun) with `aria-label="Switch to light theme"` or `"Switch to dark theme"`.

**Which shadcn component for what.**

| Pattern | shadcn component |
|---|---|
| Panels, KPI cards, floating map panels | `Card` |
| Status badges, change chips | `Badge` (variants per section 2) |
| Period picker, list filters | `ToggleGroup` |
| Station search | `Command` in a `Popover`, opened by `/` |
| Month picker | `Select` |
| Icon rail | `Sidebar` with `collapsible="icon"`, plus `Tooltip` |
| Train list | `ScrollArea` |
| "Live feed" and "Route progress" sections | `Collapsible` |
| Tables | `Table` |
| Mobile rail and panels | `Sheet` |

Charts are ECharts, not shadcn's Recharts-based chart, and they read their colours from the same CSS variables. The map is MapLibre GL; its floating panels are `Card`s.

### Buttons
| Variant | Default | Hover | Focus | Disabled |
|---|---|---|---|---|
| Primary | `color-primary` fill, `color-primary-foreground` text, `radius-md`, 34 px high | 90% opacity | 2 px `ring`, offset 2 px | 50% opacity, no pointer events |
| Outline (period buttons, month picker) | transparent, 1 px `border-strong`, `foreground` text, mono label | `surface-hover` fill | Same ring | 50% opacity |
| Selected segment | `foreground` fill, `background` text, weight 600 | — | Same ring | — |
| Ghost (icons, map controls, theme toggle) | transparent, `muted-foreground` icon | `surface-hover` fill, `foreground` icon | Same ring | 50% opacity |

### Cards
- **Panel:** `surface` fill, 1 px `border`, `radius-xl`, 16 px padding. The title is a `text-label`; an optional subtitle in `text-code` and `muted-foreground` sits beside it.
- **KPI card:** label and change chip in the first row, then the value in `text-display` with a 12-bar sparkline (`border-strong` bars, the latest bar in the value's colour), then a caption. A change is always an arrow and text, never colour alone.
- **Operator card:** a 2 px top inset in the operator's colour.

### List rows (live trains)
- Icon tile (22 px), service type and operator, train number in `text-code`, status badge.
- A progress line: origin and destination codes in boxes, a 2 px track in `border-strong`, a filled part in `foreground`, and a 9 px dot at the current position. A cancelled train has a dashed track.
- Origin and destination names with the departure time and ETA in `text-code`.
- The selected row has a `surface-raised` fill and a 2 px orange inset on the left; its icon tile turns orange.

### Inputs
| State | Border | Background | Text |
|---|---|---|---|
| Default | 1 px `border-strong` | `surface-raised` | `foreground`; placeholder in `muted-foreground` |
| Focus | 1 px `color-primary` + 2 px `ring` | `surface-raised` | — |
| Error | 1 px `--destructive` | `surface-raised` | Message below in `text-caption` and `--destructive`, with an icon, linked through `aria-describedby` |
| Disabled | 1 px `border` | `surface` | `muted-foreground` |

Inputs are 34 px high, `radius-md`. A keyboard hint (`/`) sits in a `text-code` box at the right.

### Tables
- Header: `text-label` at 10 px in `muted-foreground`.
- Rows: 48 px, a 1 px `surface-hover` divider, numbers right-aligned in `text-code`.
- Station names follow their code box.
- A sortable column shows its direction with an arrow and `aria-sort`.

### Charts and the map
- Gridlines `chart-grid`, axis line `chart-axis`, tick labels `text-code` at 9–10 px in `muted-foreground`.
- Tooltips: `foreground` fill with `background` text, `radius-md`.
- Every chart has a visible legend with units, and a text alternative: a summary sentence, plus a table view for the heatmap.
- Map: a dark basemap in the dark theme and a light one in the light theme, both low-saturation.
  - The rail network is drawn in `color-primary` at 28% opacity; the selected train's route at full strength, with the part already travelled lighter.
  - No train is drawn between stations (FR-9): a train appears only through its route, its last passed stop and its next stop.
  - Station markers are 10 px (7 px for minor stations), filled from the delay scale, with a halo; station names are `text-code` labels in capitals.
- The attribution footer (FR-13) is `text-caption` in `muted-foreground` on every page.

## 6. Accessibility Notes

- **Contrast:** text meets WCAG 2.2 AA (at least 4.5:1) in both themes; every text pairing in section 2 is 4.68:1 or better. Non-text graphics meet 3:1 through their fill or the stroke rule.
- **Never colour alone:** delay buckets carry labels; cancellations carry the word or a dashed line; changes carry arrows and text; PROVISIONAL is a text badge.
- **Focus:** a 2 px `ring` with a 2 px offset under `:focus-visible`, never removed.
- **Keyboard:** the map is never the only way in. Every station and train on it is reachable through the list panel and the station search.
- **Motion:** map and chart animations are off under `prefers-reduced-motion: reduce`.
- **Theme:** both themes pass the same checks. The theme toggle has a text label for screen readers.
- **Language:** every page sets `lang="en"`. Dutch station names are shown as published.

## 7. Open Questions

- **Service type in the train list.** The preview labels trains "Intercity", "Sprinter" and so on. The schema does not store a service type yet, so the MVP list shows the operator and train number only, unless a schema revision adds it.
- **Basemap provider:** MapLibre needs a vector tile source with a dark and a light style. Candidates are OpenFreeMap or the Dutch government's PDOK BRT tiles. Pick one, and add its attribution, in the live-map task.
- **Logo:** the preview's orange tile with a dark glyph is a placeholder until a real mark exists.

---
Next: the Developer Guide (`guide.md`).
