import {
  Card,
  Checkbox,
  createTheme,
  type CSSVariablesResolver,
  Input,
  Modal,
  Notification,
  Radio,
  rem,
} from "@mantine/core";
import motion from "./components/ui/motion.module.css";
import surfaces from "./components/ui/surfaces.module.css";

/**
 * Copied from the iCTRL theme per docs/FRONTEND.md. The code is unchanged; the
 * comments are rewritten for Waycheck, since the originals described that
 * project's history and its item codes.
 *
 * The mono family is not decoration: phone numbers and times are compared by
 * eye across rows on the Live Board, and even character widths are what make
 * that possible.
 */
const FONT_SANS = '"Outfit", system-ui, -apple-system, "Segoe UI", sans-serif';
const FONT_MONO =
  '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

/**
 * The brand gradient, kept exactly as iCTRL defines it.
 * Use with <Text variant="gradient" gradient={BRAND_GRADIENT}>.
 */
export const BRAND_GRADIENT = {
  from: "hsl(208, 90%, 52%)",
  to: "hsl(28, 92%, 54%)",
  deg: 105,
};

/** The close button of every dialog and toast is named, since its icon alone is silent. */
const closeButtonProps = { "aria-label": "Close" };

export const theme = createTheme({
  primaryColor: "blue",
  // Mantine's default light shade (6) puts white button text at 3.56:1; 8 is 5.02:1.
  primaryShade: { light: 8, dark: 8 },
  // Black text on the light fills (green, teal, orange, yellow): Mantine's default
  // threshold of 0.3 keeps white text on green at 3.45:1. 0.2 only guarantees 4.2:1;
  // the fills the app uses measure 4.5:1 or more (tests/unit/theme-contrast.test.ts).
  autoContrast: true,
  luminanceThreshold: 0.2,
  // Mantine ignores the device's "reduce motion" setting unless the theme asks.
  respectReducedMotion: true,
  // Family spacing 8, 12, 16, 24, 32 px: Mantine supplies sm 12, md 16 and xl 32.
  spacing: { xs: rem(8), lg: rem(24) },
  // Buttons, icon buttons and close buttons press in (.press in motion.module.css).
  activeClassName: motion.press as string,
  fontFamily: FONT_SANS,
  fontFamilyMonospace: FONT_MONO,
  headings: {
    fontFamily: FONT_SANS,
    fontWeight: "600",
  },
  components: {
    Button: {
      defaultProps: {
        radius: "md",
      },
    },
    Card: Card.extend({
      defaultProps: {
        radius: "md",
        withBorder: true,
      },
      // variant="glass" has one definition, here, so the treatment themes with
      // the rest of the app and can be retired in one edit.
      classNames: (_theme, props: { variant?: string }) =>
        props.variant === "glass" ? { root: surfaces.glass } : {},
    }),
    TextInput: {
      defaultProps: {
        radius: "md",
      },
    },
    Select: {
      defaultProps: {
        radius: "md",
      },
    },
    // Menus hang from the right edge of their button, so they grow out of that
    // corner. A menu placed elsewhere sets its own position.
    Menu: {
      defaultProps: {
        position: "bottom-end",
        transitionProps: {
          transition: "pop-top-right",
          duration: 150,
          timingFunction: "ease-out",
        },
      },
    },
    // A dialog's entrance is the keyframe in app/globals.css, which also plays for
    // the dialogs that are mounted already open. Mantine's own transition is off
    // so the two never run together; closing is instant for every dialog.
    // variant="sheet" moves a dialog with no text field to the bottom edge on phones.
    Modal: Modal.extend({
      defaultProps: {
        transitionProps: { duration: 0 },
        closeButtonProps,
      },
      classNames: (_theme, props: { variant?: string }) =>
        props.variant === "sheet"
          ? { inner: surfaces.sheetInner, content: surfaces.sheetContent }
          : {},
    }),
    Notification: Notification.extend({
      defaultProps: { closeButtonProps },
    }),
    // Mantine's resting field edge measures 1.49:1; the class lifts it to 3:1.
    Input: Input.extend({
      classNames: { input: surfaces.fieldEdge },
    }),
    Checkbox: Checkbox.extend({
      classNames: { input: surfaces.checkEdge },
    }),
    Radio: Radio.extend({
      classNames: { radio: surfaces.checkEdge },
    }),
  },
});

/**
 * Coloured words Mantine ships below 4.5:1. Each value holds 4.5:1 on white, on
 * the grey panels and on the colour's own light tint (badges, alerts, light buttons).
 */
const READABLE = {
  red: "#af2525",
  orange: "#ab390c",
  yellow: "#9f5200",
  green: "#237133",
  teal: "#077050",
  blue: "#165a9a",
};

/**
 * Text colours the Console measures at 4.5:1 or more. They are CSS variables
 * used by every `c="dimmed"`, `c="red"`, coloured word and required asterisk,
 * so one edit here covers all of them. Measured ratios are in DESIGN-BRIEF.md.
 */
export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    "--mantine-color-dimmed": "#5c636a",
    "--mantine-color-placeholder": "#5c636a",
    "--mantine-color-error": READABLE.red,
    ...Object.fromEntries(
      Object.entries(READABLE).flatMap(([name, hex]) => [
        [`--mantine-color-${name}-text`, hex],
        [`--mantine-color-${name}-light-color`, hex],
        [`--mantine-color-${name}-outline`, hex],
      ]),
    ),
  },
  dark: {
    "--mantine-color-dimmed": "var(--mantine-color-dark-1)",
    "--mantine-color-placeholder": "#969696",
    "--mantine-color-error": "var(--mantine-color-red-5)",
  },
});
