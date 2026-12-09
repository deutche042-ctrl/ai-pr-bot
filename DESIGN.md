---
name: AI PR Reviewer Admin
description: A quiet operations ledger for configuring and monitoring an AI pull-request reviewer.
colors:
  forest-ink: "#1f4b3b"
  forest-deep: "#16372c"
  forest-wash: "#e3ebe4"
  warm-paper: "#f4f1e8"
  raised-sheet: "#fbfaf5"
  ink: "#20241f"
  helper-graphite: "#5a6059"
  rule-stone: "#d7d1c3"
  rule-strong: "#b9b1a0"
  rule-hover: "#928b7c"
  copper-alert: "#a35d32"
  copper-wash: "#f3e4d8"
  success-moss: "#2f6a4f"
  alert-clay: "#8f2f2b"
  alert-wash: "#f5dfdc"
  alert-line: "#dfbbb6"
  login-muted: "#cbd9cf"
  login-footnote: "#adc2b5"
typography:
  display:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "3.4rem"
    fontWeight: 670
    lineHeight: 1
    letterSpacing: "-0.035em"
  title:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "1.08rem"
    fontWeight: 670
    lineHeight: 1.3
    letterSpacing: "-0.015em"
  display-login:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "4rem"
    fontWeight: 630
    lineHeight: 0.98
    letterSpacing: "-0.045em"
  display-compact:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "2.8rem"
    fontWeight: 670
    lineHeight: 1
    letterSpacing: "-0.035em"
  display-mobile:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "2.55rem"
    fontWeight: 660
    lineHeight: 1
    letterSpacing: "-0.035em"
  heading-mobile:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "2.3rem"
    fontWeight: 670
    lineHeight: 1
    letterSpacing: "-0.035em"
  body:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "12px"
    fontWeight: 700
    lineHeight: 1.4
    letterSpacing: "0.045em"
  small:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  micro:
    fontFamily: "Aptos, Segoe UI Variable Text, Segoe UI, sans-serif"
    fontSize: "11px"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "0.03em"
  metric:
    fontFamily: "Cascadia Code, SFMono-Regular, Consolas, monospace"
    fontSize: "20px"
    fontWeight: 400
    lineHeight: 1.3
  mono:
    fontFamily: "Cascadia Code, SFMono-Regular, Consolas, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  sm: "9px"
  md: "12px"
  pill: "999px"
spacing:
  xs: "8px"
  sm: "12px"
  md: "18px"
  lg: "26px"
  xl: "48px"
components:
  button-primary:
    backgroundColor: "{colors.forest-ink}"
    textColor: "#ffffff"
    rounded: "{rounded.sm}"
    padding: "9px 15px"
    height: "40px"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.forest-ink}"
    rounded: "{rounded.sm}"
    padding: "9px 15px"
    height: "40px"
  input:
    backgroundColor: "#fffefb"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "10px 12px"
    height: "44px"
  sheet:
    backgroundColor: "{colors.raised-sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
---

# Design System: AI PR Reviewer Admin

## Overview

**Creative North Star: "The Maintenance Ledger"**

The admin surface behaves like a carefully maintained operations ledger: warm paper, dark ink, ruled sections, and a narrow status rail. It avoids the generic dashboard card grid because the operator is not browsing metrics; they are checking a live configuration and changing it with care.

The interface is calm but not soft. Forest green carries primary actions and healthy state. Copper is reserved for attention and pending work. Every control shares the same border, radius, focus treatment, and state vocabulary.

**Key Characteristics:**

- One dominant settings sheet with a separate live-status rail.
- Warm paper surfaces, forest primary, copper attention, and hairline rules.
- Compact system typography with monospace reserved for IDs and endpoints.
- Familiar form controls and explicit success/error feedback.
- Responsive stacking rather than a second mobile design language.

## Colors

The palette is restrained: tinted neutrals do most of the work, with one primary and one attention color.

### Primary

- **Forest Ink** (`#1f4b3b`): Primary actions, healthy state, focus borders, and policy emphasis.
- **Forest Deep** (`#16372c`): Login aside ground and primary-button hover.

### Secondary

- **Copper Alert** (`#a35d32`): Pending/running jobs and operational attention.

### Neutral

- **Warm Paper** (`#f4f1e8`): Page ground.
- **Raised Ledger Sheet** (`#fbfaf5`): Main settings surface.
- **Ink** (`#20241f`): Primary text.
- **Helper Graphite** (`#5a6059`): Helper copy and secondary labels.
- **Rule Stone** (`#d7d1c3`): Section rules.
- **Rule Strong** (`#b9b1a0`): Input borders and rail rules.

## Typography

**Display Font:** Aptos / Segoe UI Variable (system sans fallback)  
**Body Font:** Aptos / Segoe UI Variable (system sans fallback)  
**Mono Font:** Cascadia Code / SFMono-Regular / Consolas

**Character:** Familiar, quiet, and operational. The hierarchy comes from weight and scale, not decorative type.

### Hierarchy

- **Display** (670, 3.4rem desktop / 2.55rem mobile, 1 line-height): Page titles and login statement.
- **Title** (670, 1.08rem, 1.3 line-height): Settings and rail sections.
- **Body** (400, 15px, 1.5 line-height): Explanatory copy with a 65ch maximum where it forms prose.
- **Label** (700, 12px, 0.045em tracking, uppercase): Field labels and compact section headings.
- **Mono** (400, 12px): URLs, model IDs, job identifiers, and error excerpts.

## Layout

The main dashboard is capped at 1180px with a 1.65fr / 0.85fr grid and a 48px gap. The settings sheet owns the larger column; the status rail is a sequence of ruled sections, not a stack of cards.

At 900px the dashboard becomes one column with a two-column status rail. At 720px everything stacks, the top bar wraps, the shell narrows to the viewport, and display type reduces to fixed rem steps.

## Elevation & Depth

The settings sheet is the only lifted surface, using a single ambient shadow (`0 18px 50px rgba(40, 34, 22, .10)`) with a 1px rule. The side rail and login fields are flat. Depth is structural, not decorative.

## Shapes

Controls use gently curved 9px corners. The settings sheet uses a 12px corner. Chips and status badges are pill-shaped. Borders stay at 1px; no colored side stripes or hard offset shadows.

## Components

### Buttons

- **Shape:** 9px radius, 40px minimum height.
- **Primary:** Forest Ink ground with white text.
- **Secondary:** Transparent ground with Forest Ink border and text.
- **Hover / Focus:** Darker forest or wash background; 3px translated focus outline.
- **Disabled:** Reduced opacity and wait cursor.

### Chips and Status

- **Style:** Pill shape, 11px uppercase text, tinted semantic ground.
- **States:** Moss for done/healthy, copper for pending/running, clay for failed, neutral for unknown.

### Settings Sheet

- **Corner Style:** 12px.
- **Background:** Raised Ledger Sheet.
- **Shadow Strategy:** One ambient sheet shadow.
- **Border:** 1px Rule Stone.
- **Internal Padding:** 28px desktop, 20px mobile.

### Inputs and Fields

- **Style:** 1px Rule Strong border, near-white ground, 9px radius.
- **Focus:** Forest border with a 3px translucent forest ring.
- **Disabled:** Warm Paper ground and reduced opacity.
- **Help:** Helper Graphite at 12px.

### Top Bar

- **Style:** Warm Paper ground with a single bottom rule.
- **Items:** Brand, live status, repository link, and sign-out.
- **Mobile:** Items wrap into a vertical stack without changing hierarchy.

### Repository Policy Rows

- **Style:** A ruled list, not a card grid. Each row carries the repository name, visibility metadata, two switches, and one small save action.
- **Switches:** Forest ground when active; neutral rule and near-white ground when off. The automatic-review switch is disabled while reviews are off.
- **Rule:** The Two-Switch Rule. Reviews-enabled is the master switch; automatic review can only be active while reviews are enabled.

## Do's and Don'ts

### Do:

- **Do** keep the settings sheet as the dominant visual object.
- **Do** reserve Forest Ink for primary action, focus, and healthy state.
- **Do** use monospace only for identifiers, endpoints, and errors.
- **Do** keep status colors paired with text labels.
- **Do** preserve the one-sheet, one-rail composition on new admin pages.

### Don't:

- **Don't** turn sections into a grid of equal cards.
- **Don't** expose provider keys anywhere in the DOM or rendered text.
- **Don't** add decorative gradients, glass, or animated page entrances.
- **Don't** use colored left borders or hard offset shadows.
- **Don't** introduce display typography into controls or labels.

