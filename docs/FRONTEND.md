# Frontend

Conventions for writing web code. This file does not own the product's look or its screens:

- Colours, fonts, sizes, spacing and usability rules: `docs/planning/DESIGN-BRIEF.md`.
- Routes, screens, roles, clicks and empty or error states: `docs/planning/FLOW.md`.
- Versions: `docs/planning/TRD.md`. Build status: `docs/planning/IMPLEMENTATION-PLAN.md`.

## Where things are

| Path | Holds |
| --- | --- |
| `app/` | Routes, pages and API routes |
| `app/console/` | One folder per Console page, with its view and dialogs |
| `src/components/` | Components used by more than one page |
| `src/theme.ts`, `app/globals.css` | Theme and global rules |

Icons come from `lucide-react`. Build mobile-first: Monitors use phones.

## Root layout

Mantine v9 documents this setup for the App Router, and `app/layout.tsx` already follows it: import the styles in the layout, set `mantineHtmlProps` on `<html>`, and put `ColorSchemeScript` in `<head>`. The shipped layout also imports `@mantine/notifications/styles.css`, imports Allo from the `allo-font` package, loads JetBrains Mono with `next/font/google`, and leaves `defaultColorScheme="auto"` on `MantineProvider` alone:

```tsx
// app/layout.tsx  (server component)
import "@mantine/core/styles.css";
import { ColorSchemeScript, mantineHtmlProps } from "@mantine/core";
import { BugReportFooter } from "@/components/bug-report-footer";
import { Providers } from "./providers";

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en-CA" {...mantineHtmlProps}>
      <head>
        <ColorSchemeScript suppressHydrationWarning />
      </head>
      <body>
        <Providers>
          {children}
          <BugReportFooter />
        </Providers>
      </body>
    </html>
  );
}
```

```tsx
// app/providers.tsx
"use client";
import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { NativeStatusBar } from "@/components/native-status-bar";
import { cssVariablesResolver, theme } from "@/theme";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MantineProvider
      theme={theme}
      cssVariablesResolver={cssVariablesResolver}
      defaultColorScheme="auto"
    >
      <NativeStatusBar />
      <Notifications position="bottom-right" />
      {children}
    </MantineProvider>
  );
}
```

`Providers` must be a client component. The theme contains a function (the Card `classNames` resolver), and a server layout cannot pass functions to a client component. Mantine's entry points already carry `'use client'`, so Mantine components need no extra directive.

## Theme code

`src/theme.ts` was copied from iCTRL. Change a shared look there, not in a component.

- `primaryShade` is 8 in both schemes, because Mantine's default misses WCAG AA (white text on `blue-6` is 3.56:1, on `blue-8` 5.02:1).
- `cssVariablesResolver` in `src/theme.ts` (wired in `app/providers.tsx`) overrides `--mantine-color-dimmed`, `--mantine-color-red-text` and `--mantine-color-error`. Every `c="dimmed"`, `c="red"` and required asterisk inherits the fix. In components, never set a text colour with a literal hex. In dark mode dimmed (`dark-1`, 6.85:1) sits close to body text (`dark-0`, 9.37:1) because `dark-2` fails at 3.53:1; contrast wins over hierarchy there.
- `app/globals.css`: controls are at least 24px on a mouse and 44px under `pointer: coarse` (Monitors use phones), including menu entries, switch rows, the segmented control, checkbox labels and phone links. Text fields are 16px there, because iOS Safari zooms the page in when a focused field has smaller text. Pick a Mantine size; do not shrink a control with inline styles.

## Console shell

Signed-in pages start with `ConsoleHeader` (`src/components/console-header.tsx`): logo, one `h1`, then every Console page in one fixed order (Live Board, Reports, Travellers, Settings), Sign out and the theme choice. The page you are on is the filled button and carries `aria-current="page"`, so the header never moves between pages. `canManage` only hides Settings; the Settings page gates itself. From Mantine's `sm` breakpoint (768px) up those sit in a row beside the title. Below it they are behind one Menu button: the row is wider than a phone, and a page wider than the screen pushes every dialog off it. Both versions are in the markup and CSS shows one of them (`visibleFrom`, `hiddenFrom`), so the server and the browser render the same thing. The logo is `next/image`; Mantine's `Image` is `width: 100%` in CSS, which beats its width prop inside a flex row. Section headings are `h2`.

The Live Board's health icon (`src/components/board-status-icon.tsx`) comes from `boardStatus` in `src/server/domain/live-board.ts`: green check = fresh beat, no outage, last refresh good; yellow triangle = beat later than 60 s with no outage open yet, or never seen; red cross = an outage is open (Degraded Mode) or the last refresh failed. A stale board is red.

## Motion

`src/theme.ts` sets `respectReducedMotion: true`, so Mantine stops its own transitions for someone who asked their device for less motion. Dialogs share one 200ms keyframe entrance in `app/globals.css` (Mantine's own Modal transition is off: six of the nine dialogs are mounted already open and would otherwise appear with no motion), menus pop from their top-right corner, and the reduced-motion block there also stops the Skeleton's pulse. A number a person dials is a `tel:` link (`src/components/phone-link.tsx`) showing the grouped number and dialling the stored E.164 one.

## Phones (below 768px)

A table cannot fit a phone, so each row of a list is drawn as a block of label-and-value lines (`app/globals.css`, the `.waycheck-rows` rules). From 768px up the same markup is an ordinary table. Every Console list follows this:

- Put `className="waycheck-rows"` on the `Table.ScrollContainer`.
- Give each cell `data-label` with its column heading's text. A first cell without one is the block's heading; a cell that holds only buttons that name themselves gets none.
- A labelled cell has exactly one child (one run of text or one element): it is a two-column grid, label then value, and a second child would start a new line under the label.

A form whose controls sit in a row uses `Flex` with `direction={{ base: 'column', sm: 'row' }}` and `align={{ base: 'stretch', sm: 'flex-end' }}`, so the controls are full width on a phone. The sign-in and enrolment cards use `p={{ base: 'md', sm: 'xl' }}`.

The tables of the dev console under `app/dev/` stay tables: it answers only on this machine.

## Hydration

Two things can make React report "a tree hydrated but some attributes didn't match" on every load. The theme toggle used to: Mantine reads the saved scheme from localStorage during the first browser render, the server cannot, so anyone who picked light or dark mismatched. `ThemeToggle` now shows "System" until mounted. Second, a browser extension can inject its own `<script>` into `<head>` ahead of `ColorSchemeScript`; the `suppressHydrationWarning` on that element silences the warning for that one node.

## Theme toggle

`src/components/theme-toggle.tsx` is a light, system and dark segmented control using `useMantineColorScheme`, placed by `ConsoleHeader` and on the sign-in page. Mantine keeps the choice in the browser. `ColorSchemeScript` prevents a flash on load.

## Bug report

`BugReportFooter` (`src/components/bug-report-footer.tsx`) is in the root layout, so every page gets it except `/sign-in`, where it hides itself. It posts to `POST /api/bug-reports` (`app/api/bug-reports/route.ts`), which refuses a request from another origin, validates with zod, limits each address (an IPv6 /64 counts as one) to 5 reports in 10 minutes and everybody together to 100 a day, stores the report and emails the platform operator, not the Company's Admins. The address comes from the trusted proxy headers described in `docs/DEPLOYMENT.md`.

## Rules

- UI copy lives in the component that shows it. SMS copy lives only in `src/server/domain/messages.ts`. English only, Canadian spelling.
- Server components fetch data on the server. Client components call route handlers, never the database.
- Check roles on the server with `src/server/console/access.ts` before returning data. Hiding a button is not access control.
- Every Console API route runs `consoleGate` (`src/server/console/api.ts`). A request that is not GET, HEAD or OPTIONS must carry an `Origin` (or, failing that, a `Referer`) matching the Console's own origin or `PUBLIC_BASE_URL`; a missing, `null` or other origin gets 403 `cross_origin`. The session cookie is `SameSite=Lax`, which does not stop a page on a sibling origin of the same site. `readJson` also refuses a body that is not `application/json` with 415, so a cross-origin page cannot dodge the browser's preflight with `text/plain`. Client code must therefore send `Content-Type: application/json` and let the browser add `Origin`; `sendJson` already does.
- Validate input again in the route handler with zod. A check in the form is only for the person typing.
- Credentials are write-only in the UI: say that a value is saved and let it be replaced, never show it.
- Accessibility: every control has a label, the focus order follows the visual order, and colour is never the only signal.
- Component tests render to static markup (`tests/unit/crash-pages.test.ts`). There is no browser test runner.
