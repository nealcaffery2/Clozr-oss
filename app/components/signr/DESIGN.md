---
name: Signr
description: Contracts desk inside Clozr. Black and white on a strict grid; the only colour is the blue of a wet signature.
colors:
  paper: "#ffffff"
  ground: "#f3f3f4"
  ink: "#0b0b0c"
  ink-2: "#34343a"
  meta: "#5d5d65"
  hair: "#e3e3e7"
  rule: "#0b0b0c"
  blue: "#1f3fff"
  blue-ink: "#ffffff"
  blue-soft: "#eef1ff"
  blue-line: "#b9c4ff"
  rail: "#0b0b0c"
  rail-ink: "#f4f4f5"
  rail-meta: "#a6a6ad"
  warn: "#a14a05"
  warn-soft: "#fff3e6"
  bad: "#b8222a"
  bad-soft: "#fdecec"
typography:
  display:
    fontFamily: "Archivo, Inter, sans-serif"
    fontSize: "26px"
    fontWeight: 800
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Archivo, Inter, sans-serif"
    fontSize: "24px"
    fontWeight: 800
    letterSpacing: "-0.025em"
  counter:
    fontFamily: "Archivo, Inter, sans-serif"
    fontSize: "25px"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "-0.03em"
    fontFeature: "tnum"
  title:
    fontFamily: "Archivo, Inter, sans-serif"
    fontSize: "17px"
    fontWeight: 800
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  row-name:
    fontFamily: "Archivo, Inter, sans-serif"
    fontSize: "14.5px"
    fontWeight: 700
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Archivo, Inter, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    fontFeature: "tnum"
  meta:
    fontFamily: "Archivo, Inter, sans-serif"
    fontSize: "12.5px"
    fontWeight: 500
  label:
    fontFamily: "Archivo, Inter, sans-serif"
    fontSize: "11.5px"
    fontWeight: 700
rounded:
  page: "2px"
  cell: "3px"
  tag: "4px"
  rail: "7px"
  control: "8px"
  card: "10px"
  pill: "999px"
spacing:
  track-gap: "3px"
  xs: "6px"
  sm: "8px"
  md: "12px"
  lg: "20px"
  xl: "24px"
components:
  button:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "34px"
    padding: "0 14px"
  button-hover:
    backgroundColor: "{colors.ground}"
  button-ink:
    backgroundColor: "{colors.blue}"
    textColor: "{colors.blue-ink}"
    rounded: "{rounded.control}"
    height: "34px"
    padding: "0 14px"
  button-quiet:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "34px"
  chip:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink-2}"
    rounded: "{rounded.pill}"
    height: "30px"
    padding: "0 12px"
  chip-pressed:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
  input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    height: "36px"
    padding: "0 10px"
  input-blank:
    backgroundColor: "{colors.warn-soft}"
  rail:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.rail-meta}"
    width: "216px"
  rail-item-current:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.rail}"
    height: "34px"
  row-selected:
    backgroundColor: "{colors.blue-soft}"
    padding: "13px 24px"
  stage-cell:
    rounded: "{rounded.cell}"
    height: "22px"
  stage-cell-ink:
    backgroundColor: "{colors.blue}"
  kind-tag:
    textColor: "{colors.ink}"
    rounded: "{rounded.tag}"
    padding: "1px 5px"
---

# Design System: Signr

This file governs **only the Signr surface** (Contracts in Clozr): `SignrHub`, `SignrComposer`, and the field editor when it runs inside Signr. Every rule is scoped to the `.sg` class in `components/signr/signr.css`. The rest of Clozr keeps its own look and is documented in the app-level `DESIGN.md`; nothing here applies outside `.sg`, and nothing from there should leak in.

## Overview

**Creative North Star: "Swiss Grid, Blue Ink"**

Signr is a black-and-white desk on a strict grid. Structure is drawn with black rules, type is one neo-grotesk set heavy and tight, numbers are tabular, and the only colour on the page is the ballpoint blue of a wet signature. That blue marks three things and nothing else: a signature that happened, the one primary action, and "your turn". Amber and red appear only when something is late or broken.

The screen reads like a ledger. A black rail holds the views; the list column carries rows that all share the same five-cell stage track at the same scale, so status is read by alignment down the column rather than by labels. Rank comes from size: the waiting counter is the only large type in a row, so the most overdue document is the one that looks heaviest. Documents themselves stay paper: white sheets with a soft lift, set in serif, sitting on a grey ground.

Density is operational. Rows are 13px tall-padded, controls 30 to 36px, and everything snaps to the same column tracks. Light is the default (a TC at a desk in daylight); dark follows Clozr's theme switch and the OS preference, re-tinting every token in place.

**Key Characteristics:**
- 1.5px black rules for structure, 1px hairlines for row separation
- One face (Archivo), heavy weights (700/800) with negative tracking, tabular numerals everywhere
- One accent: ballpoint blue; amber and red reserved for late and broken
- Black rail; the current view is a white block on it
- Status encoded by shape and fill (solid, hatched, hollow, dashed, struck), not by coloured pills

## Colors

Monochrome with one ink. Contrast on paper (from the source): ink 19.4, ink-2 11.6, meta 6.3, blue 7.0 in light; ink 17.0, meta 7.1, blue 6.2 in dark.

### Primary
- **Ballpoint Blue** (`blue`): signed marks and cells, the primary button ("New document", "Send for signature"), the hot count badge in the rail, today in the timeline, focus rings, text selection, and the signature line in previews. Brightens to a periwinkle in dark (#7088ff) with black text on it.
- **Blue Wash** (`blue-soft`) and **Blue Edge** (`blue-line`): the selected row, the chosen template, the drop zone on hover, info notes, and input focus glow. The only tints of blue.

### Neutral
- **Signr Ink** (`ink`, `rule`): text, completed stage cells, pressed chips and segments, and every structural 1.5px rule.
- **Second Ink** (`ink-2`): chip text, field labels, secondary copy.
- **Meta Grey** (`meta`): counts, timestamps, column heads, placeholders, the dashed outline of a dead stage.
- **Hairline** (`hair`): row dividers, quiet control borders, timeline day grid, scrollbars.
- **Paper** (`paper`) and **Ground** (`ground`): working surfaces sit on paper; the preview pane and composer canvas sit on ground so the white document sheets stand off it.
- **Rail Black** (`rail`, `rail-ink`, `rail-meta`): the views rail and the composer top bar. In dark the rail goes to pure #000 under a #121214 paper.

### Status
- **Late Amber** (`warn`, `warn-soft`): an overdue waiting counter, the due-date line on the timeline, a blank field the sender still has to fill, warn notes.
- **Broken Red** (`bad`, `bad-soft`): the strike through a dead track or declined mark, a void/declined event, destructive buttons, error notes.

### Named Rules
**The One Ink Rule.** Blue means signed, primary, or your turn. If a blue element is none of those, it is wrong. Never use blue for decoration, links to nowhere, or categories.

**The Late And Broken Rule.** Amber and red appear only for late and broken states. They are never categories, never brand, never a second accent.

## Typography

**Display Font:** Archivo (via `--font-archivo`, falling back to the app sans, Inter)
**Document Font:** Georgia, Times New Roman (document previews only)
**Signature Font:** Segoe Script, Brush Script MT, Snell Roundhand, cursive (signed lines in previews only)

**Character:** A heavy, tightly tracked neo-grotesk doing all the interface work, with numerals set tabular so counters and dates align down a column. The serif is not a UI face; it belongs to the paper.

### Hierarchy
- **Display** (800, 26px, -0.03em): the "sent" confirmation in the composer.
- **Headline** (800, 24px, -0.025em; 20px on phones): the view title in the list column.
- **Counter** (800, 25px, line-height 1, -0.03em): the waiting counter at the right of each row. The only large type in the list. Drops to 18px meta grey when quiet.
- **Title** (800, 17px, 1.25): the preview pane heading. Section heads step down to 15px (composer) and 13px (pane sections), all 800.
- **Row Name** (700, 14.5px, -0.01em): the address on each row, single line with ellipsis.
- **Body** (500 to 700, 13px): buttons, signers, activity, rail items.
- **Meta** (500 to 600, 12.5px and 12px): party lines, timestamps, notes.
- **Label** (700, 11.5px, sentence case): sticky column heads and timeline header. Not uppercase.

### Named Rules
**The Rank By Size Rule.** Importance is shown with size and weight, not colour. The waiting counter is the biggest thing in a row because waiting is what the TC acts on.

**The Tabular Rule.** `.sg` sets `font-variant-numeric: tabular-nums` on the whole surface. Never turn it off; aligned digits are part of the grid.

**The Sentence Case Rule.** Labels and column heads are sentence case at 11.5px bold. The only uppercase in Signr is a contract's own title inside a document preview, and the three-letter kind tags (PSA, AMD, TRM), which are abbreviations.

## Layout

Three columns on wide screens: rail (216px), list (fluid), preview (400 to 500px; 360 to 420px below 1600px). Each column boundary is a 1.5px black rule. With no preview open the list takes the remaining width.

Rows share one grid: name (fluid), stage track (220 to 290px; 175 to 205px below 1600px), signer marks (92px), waiting counter (76px), with 20px column gaps (14px narrower). Column heads are sticky with a black rule beneath. Row padding is 13px by 24px; head padding 18px by 24px.

The timeline view keeps a sticky 300px name column and a lane drawn on a 34px day grid of hairlines.

The composer is a full-screen layer: a 60px black top bar with the step tabs, then a 400px form column beside a centred document canvas (max 780px wide).

Responsive: below 1280px the rail narrows to 200px and the preview becomes a right drawer (up to 480px) with the surface shadow. Below 768px the rail turns into a horizontally scrolling top strip with a fade mask, the stage track moves to its own row under the name, signer marks and column heads hide, the current stage appears as a meta line, the preview goes full width, and the composer hides its canvas and step tabs.

**The Same Scale Rule.** Every row's stage track is the same width and the same five cells (Drafted, Sent, Opened, Signing, Signed), so status is read down the column. Never size a track to its content.

## Elevation & Depth

Flat, ruled, and tonal. Interface surfaces have no shadows; depth comes from the paper/ground split and from black rules. One shadow exists, and it belongs to paper.

### Shadow Vocabulary
- **Sheet lift** (`--sg-shadow`): document pages in the preview and composer canvas, and the preview drawer when it floats over the list on narrower screens. Darker in dark mode.
- **Focus glow** (`0 0 0 3px` blue wash): text inputs on focus only.

**The Paper Only Rule.** Only documents (and the drawer that holds one) lift. Buttons, rows, chips and cards stay flat.

## Shapes

Corners are small and rectilinear: 2px on document sheets, 3px on stage cells and timeline bars, 4px on kind tags, 7 to 8px on controls, 10px on template and signer cards. Chips are the one pill (999px). Signer marks, timeline pins and step numbers are circles.

Borders do the drawing: 1.5px is the system weight for rules, controls, cells and tags; 1px for hairlines and notes; 2px for marks and pins. Status is a shape vocabulary shared by cells, bars, marks and activity dots:
- **Done:** solid ink fill.
- **Signed / ink:** solid blue fill.
- **Now / open:** ink hatch at -45deg (2px stroke, 6px repeat).
- **Pending:** hollow outline.
- **Dead:** dashed meta outline, the whole track struck through with a red line at -4deg.
- **Viewed:** half-filled mark.
- **Declined:** a red strike at -35deg through the mark.

## Components

### Buttons
Square-shouldered and outlined, bold labels.
- **Shape:** gently squared (8px), 34px tall, 1.5px black border, 700 weight. Small 30px, wide 40px.
- **Ink (primary):** blue fill, blue border, white text. One per view.
- **Quiet:** hairline border, 600 weight. On the black composer bar it goes transparent with a translucent white border.
- **Destructive:** red text on a hairline border, never a red fill.
- **Hover / Active:** default hovers to ground; ink brightens 8%; press nudges down 1px. Disabled 45% opacity.
- **Link:** blue, 600, underlined at 1px with 3px offset (e.g. "Save draft").

### Chips and Segments
- **Kind chips:** 30px pills, hairline border, ink-2 text; hover darkens the border to black; pressed inverts to solid ink.
- **Segmented switch (List / Timeline):** black 1.5px outlined group, black dividers, pressed segment inverts to ink.

### Rows
- Paper rows with a hairline under each; hover to ground; selected to blue wash. Content: kind tag, address, party line, stage track, signer marks, waiting counter.
- **Kind tag:** three-letter abbreviation in a 1.5px black box, 10.5px 800.

### Inputs / Fields
- **Style:** 36px, 1.5px hairline border, 8px radius, paper fill. Search and selects 32px.
- **Hover:** border to meta. **Focus:** border to blue plus a 3px blue-wash glow (search uses a black border instead).
- **Blank:** an unfilled merge field shows an amber border on amber wash until typed in.

### Navigation (Rail)
- Black column, Signr mark and wordmark at 20px 800, "New document" in blue at the top, then views with counts right-aligned, then tools.
- Items 34px, 7px radius, rail-meta text; hover lifts to rail ink on a 7% white wash; current view is a solid white block with black 700 text. A view that needs you shows its count in a blue badge.

### Stage Track (signature)
Five equal cells, 22px tall, 3px gaps, 1.5px outlines, filled with the status shape vocabulary above. The single most important component; every row has one at the same scale.

### Signer Marks
One fixed 13px circle per signer, in signing order: blue filled when signed, half-filled when viewed, hollow when pending, struck red when declined. A small meta count follows.

### Waiting Counter
Right-aligned number plus a meta caption ("days waiting" style). Ink by default, amber when late, red when broken, a smaller meta number when nothing is owed.

### Preview Pane
Ground column with a paper header (title, next actions), a stack of document sheets, then paper sections for signers and activity. Activity is a vertical hairline with status dots using the same fills as the track.

### Composer
Black top bar with an inline editable name and numbered step tabs (done steps get a blue number). Form sections are numbered with circled step numbers that turn blue when complete; template cards are 10px outlined tiles that go blue-edged on blue wash when chosen; the upload drop zone is a dashed meta outline that turns blue on hover or drag. The canvas fills merge values live, highlighting them with a blue wash and blue underline.

### Field Editor (inside Signr)
Click-to-place fields on the PDF, an optional eighth-inch (9pt) snap grid drawn in 12% blue, and blue as the primary action. It takes Signr's blue but still draws its chrome from Clozr's general tokens (see Do's and Don'ts).

## Do's and Don'ts

### Do:
- **Do** scope every Signr style under `.sg` and use the `--sg-*` tokens; dark mode works only through them.
- **Do** draw structure with 1.5px `rule` lines and separate rows with 1px `hair`.
- **Do** reserve blue for signed, primary and your turn; one ink button per view.
- **Do** encode status with the shared shapes (solid, hatched, hollow, dashed, struck) so it reads without colour.
- **Do** keep every row's stage track at the same width and five cells.
- **Do** set documents on white sheets with the sheet lift, in the serif, regardless of theme.
- **Do** use Lucide icons (as the hub's close button does) for interface icons.

### Don't:
- **Don't** use coloured status pills or an envelope table; status lives in the track and marks.
- **Don't** introduce a second accent colour or use amber/red for anything but late and broken.
- **Don't** put shadows on buttons, rows, chips or cards; only paper lifts.
- **Don't** uppercase labels or add small labels above headings.
- **Don't** apply these rules outside the Signr surface; the rest of Clozr has its own system.
