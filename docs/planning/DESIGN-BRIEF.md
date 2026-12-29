# Design brief

Checked against `86240ce` on 2026-12-23.

This file owns the look and the usability rules of the web surfaces. Values come from `src/theme.ts` and `app/globals.css`. A value marked "Mantine" is the default of Mantine 9.9.1, the version in `package.json`. Coding conventions for components are in [`docs/FRONTEND.md`](../FRONTEND.md).

## Three words and the audience

Three words: Not decided. The code suggests plain, calm and urgent only when needed (Inferred from `app/globals.css` and `src/server/domain/live-board.ts`: no autoplaying motion, and the rows that need a person come first).

The audience is Monitors, Approvers and Admins, often on a phone and sometimes under stress. The other web visitors are an invited person filling in the Enrolment form once, and a Traveller filling in the declaration form on a phone before each Journey.

## References

- **iCTRL**, the maintainer's other project: the theme was copied from it (`src/theme.ts`).
- **Grapplr**, another project: the bug-report link follows it (`SPEC.md`, "UI").
- No outside reference apps are recorded: Not decided.
- Current screenshots are in `docs/img/`. The logo source is `src/components/waycheck-logo.tsx`.

## Colours

| Use | Light | Dark | Source |
| --- | --- | --- | --- |
| Primary (filled buttons, current page) | `#1971c2` | `#1971c2` | `blue`, shade 8, `src/theme.ts` |
| Accent (logo) | `#FE9703` on `#011034` | Same | `src/components/waycheck-logo.tsx` |
| Page background | `#ffffff` | `#242424` | Mantine; repeated in `app/global-error.tsx` |
| Card background | `#ffffff` | `#2e2e2e` | Comment in `src/theme.ts` |
| Text | `#000000` | `#c9c9c9` | Mantine; repeated in `app/global-error.tsx` |
| Secondary text | `#5c636a` | `#b8b8b8` | `src/theme.ts` (6.09:1 on white; 6.85:1 on `#2e2e2e`) |
| Placeholder | `#5c636a` | `#969696` | `src/theme.ts` (4.59:1 on `#2e2e2e`) |
| Error text | `#af2525` | `#ff6b6b` | `src/theme.ts` (6.74:1 on white; 4.89:1 dark) |
| Destructive button | `#e03131` | `#e03131` | `red`, shade 8 |
| Success button and healthy icon | `#2f9e44` | `#2f9e44` | `green`, shade 8 |
| Warning icon | `#e67700` | `#e67700` | `yellow`, shade 9, `src/components/board-status-icon.tsx` |
| Critical icon | `#fa5252` | `#fa5252` | `red`, shade 6, same file |

The Risk Score badge has dark text (`#141414`) on three fills (`app/console/live-board/RiskScore.tsx`):

| Band | Score | Fill |
| --- | --- | --- |
| Low | 0 to 3 | `#37b24d` |
| Near the threshold | 4 to 5 | `#fcc419` |
| Above the threshold | 6 to 16 | `#fa5252` |

The brand gradient runs from `hsl(208, 90%, 52%)` to `hsl(28, 92%, 54%)` at 105 degrees. Only the 404 page uses it.

In components, use theme colours by name. Never set a text colour with a literal hex.

## Fonts and sizes

| Use | Font | Size and weight |
| --- | --- | --- |
| Text | Allo, then system fonts | 16 px base; 14 px and 12 px for secondary text |
| Page title (`h1`) | Allo | 26 px, weight 600 (drawn at the `h2` size) |
| Card title (`h2`) | Allo | 18 px, weight 600 (drawn at the `h4` size) |
| Times on the Live Board | JetBrains Mono, then system monospace | 14 px, so digits line up |

`app/layout.tsx` imports Allo from the `allo-font` package and loads JetBrains Mono through `next/font/google`. On a touch screen, form fields use 16 px text so iOS Safari does not zoom the page.

## Buttons, fields, cards and menus

- **Buttons.** One filled primary action per form or dialog. Cancel is the `default` variant. Destructive actions are red. Row actions are `compact-sm`.
- **Fields.** A visible label always, with help text under it when needed. Saved secrets are never shown; the field says that a value is saved and can be replaced. Field, checkbox and radio edges measure 3:1 (`fieldEdge` and `checkEdge` in `surfaces.module.css`, applied through the theme).
- **Cards.** Bordered. A `glass` variant exists in `src/components/ui/surfaces.module.css`; no page uses it today.
- **Tables.** From 768 px up, an ordinary table. Below that, each row becomes a block of label and value lines (`.waycheck-rows` in `app/globals.css`).
- **Menus.** Open from their top-right corner in 150 ms.
- **Dialogs.** Enter in 200 ms and close at once. Any action that ends or removes something asks first or needs a note.
- **Phone numbers.** Hidden behind a phone icon in lists. Hover or press shows the number, and pressing the number calls it (`src/components/phone-disclosure.tsx`).
- **Notices.** Bottom right. Green and yellow ones close themselves. Red ones stay until dismissed.
- **Theme choice.** Light, System or Dark. System is the default.

## Corners and spacing

- Radius `md`, 8 px (Mantine), on buttons, cards, text fields and selects.
- Spacing scale: 8, 12, 16, 24 and 32 px for `xs` to `xl` (`sm`, `md` and `xl` are Mantine defaults).
- Page widths: Console pages use the `lg` container. Travellers content is at most 960 px wide, Settings 760 px, error pages 420 px and sign-in 380 px.
- The one layout breakpoint is `sm`, 768 px.
- Pages keep clear of phone notches with safe-area insets.

## Usability

- **Touch targets:** 44 px on touch screens, at least 24 px with a mouse (`app/globals.css`).
- **Contrast:** at least 4.5:1 for text. The measured ratios are in the comments of `src/theme.ts`.
- **Colour is never the only signal.** Status also has an icon shape, text or an accessible name.
- **Reduced motion** is respected: transitions, dialog entrances and the loading pulse stop.
- **Dangerous silence is shown.** Unknown health is never drawn as healthy, and a failed refresh says so.
- **Most urgent first.** Unanswered Journeys sit at the top of the Live Board with a bell.
- **Focus order** follows the visual order, and every icon button has an accessible name.
- **Words** follow `GLOSSARY.md`, in Canadian English.

## States

| State | How it looks |
| --- | --- |
| Loading a page | Logo on a full screen with one line of text |
| Loading inside a page | A dimmed sentence or a grey placeholder |
| Reloading a Report | The old Report at half opacity |
| Working | Spinner in the pressed button; other row actions wait |
| Success | Green notice, or a green alert that replaces the form |
| Warning | Yellow notice or alert |
| Error | Red alert in the dialog or page, or a red notice that stays |
| Empty | One plain sentence that says what to do next where useful |
| Disabled | Greyed control, with the reason in text for the Watchdog interval |
| Healthy, unsure, interrupted | Green check circle, dark yellow triangle, red cross circle |
| Missing page or crash | Logo with the check mark replaced by a dashed outline |

The full list of screens for each state is in [FLOW.md](FLOW.md).

## Family rules

Shared by iCTRL, Waycheck, WrenchIO and SafeOps. A difference from a rule is listed under "Deliberate differences".

1. **Primary colour.** Mantine blue 8, `#1971c2`, in light and dark. White text on it measures 5.02:1.
2. **Text contrast.** Every text colour measures at least 4.5:1 on the surface it sits on. That includes grey secondary text, placeholders, error text and the words in coloured badges.
3. **Spacing.** 8, 12, 16, 24, 32 px.
4. **Corners.** 8 px.
5. **Icons.** lucide only. No emoji.
6. **Fonts.** Allo for text, JetBrains Mono for codes. The app serves them itself.
7. **Buttons.** One filled blue action per view. Other actions are outlined (`default`). A delete trigger is quiet red (light or subtle); its confirm button is filled red. Cancel sits left of confirm.
8. **Confirmations.** A confirmation with no text field sits on the bottom edge on phones. A form never does.
9. **Target size.** On a touch screen every control is at least 44 px and field text is 16 px. With a mouse nothing is under 24 px.
10. **Headings.** One `h1` per page, drawn at 26 px, weight 600, plain colour. Sections are `h2` at 18 px. The gradient is for the wordmark and the 404 number only.
11. **Phones.** A list is cards or blocks, not a table that scrolls sideways. Navigation is a bottom tab bar plus a menu.
12. **Toasts.** Bottom right, above the tab bar. A red toast stays until closed. Green and yellow toasts close themselves.
13. **Saved.** A form that stays on screen confirms on its own Save button: a check and "Saved" for 2 s. A dialog that closes confirms with a green toast.
14. **Lists.** Loading shows placeholder rows. Empty shows one sentence and the first action. A failed load shows the reason and "Try again".
15. **Status.** A badge with a colour and a word. Never colour alone.
16. **Capitals.** Sentence case for labels, buttons and titles. Product names and glossary terms keep their capitals.
17. **Lines.** Field edges measure at least 3:1. Other lines stay light.
18. **Motion.** 150 to 220 ms, ease-out, only to show a change of state. Reduced motion is respected.
19. **Disabled.** A submit button is not disabled for missing input; the form says what is missing. Applies to new forms.
20. **Forms.** One column on phones. Two columns only on wide screens, for long forms.
21. **Style name.** "Swiss-leaning soft minimal: strict grid, one sans, one blue accent, borders not shadows."
22. **Choices.** Up to five options are shown side by side (segmented control or radios). Six to fifteen use a dropdown. A longer list can be searched by typing. Applies to new forms.

### Deliberate differences

- A dialog closes at once, with no exit motion.
- English only.

## Open questions

- Which three words describe Waycheck?
- Which outside apps should it look like, or avoid looking like?
- `SPEC.md` asks for a calendar period picker in Reports. The code uses two date fields. Which should stay?
- `SPEC.md` says a stale Live Board turns grey. The code uses red. Is red final?
- Should the `glass` card variant be removed, since no page uses it?
