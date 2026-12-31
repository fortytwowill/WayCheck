"use client";

import {
  ActionIcon,
  Anchor,
  Box,
  Button,
  Group,
  Menu,
  Stack,
  Text,
  Title,
  useMantineColorScheme,
} from "@mantine/core";
import { Activity, FileSearch, LogOut, Menu as MenuIcon, Settings, Sparkles, Users } from "lucide-react";
import NextImage from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { SIGNED_OUT_MESSAGE, useSignedOut } from "@/components/send-json";
import { SignOutButton, useSignOut } from "@/components/sign-out-button";
import { THEME_OPTIONS, ThemeToggle } from "@/components/theme-toggle";

/**
 * The Console's page header: logo, page title, links to the other pages, Sign
 * out and the theme choice. Every signed-in page uses it so the shell does not
 * change between pages: the same five pages, in the same order, on every page.
 *
 * From Mantine's `sm` breakpoint up, the links, Sign out and the theme toggle
 * sit in a row beside the title. Below it (phones) the same five pages are a
 * fixed tab bar on the bottom edge, and the menu holds Theme and Sign out. On
 * a touch screen every control is at least 44px, which makes that row up to
 * 441px wide, and a phone has 288 to 398px for it. A row wider than the screen
 * makes the whole page wider, and the browser then draws every dialog for that
 * wider page, with its buttons off the screen.
 *
 * Both versions are in the markup and CSS shows one of them (`visibleFrom`,
 * `hiddenFrom`), so the server and the browser render the same thing.
 *
 * The logo is next/image, not Mantine's Image: Mantine's is `width: 100%` in
 * CSS, which beats the width attribute, so inside this flex row it stretched,
 * drew the logo in the middle of a wide box and squeezed the title onto two
 * lines. `textWrap="nowrap"` keeps the title on one line at any width.
 */

/** Every Console page, in the order the header lists them on every page. */
const PAGES: readonly {
  readonly href: string;
  readonly label: string;
  readonly icon: typeof Activity;
  readonly adminOnly?: true;
}[] = [
  { href: "/console/live-board", label: "Live Board", icon: Activity },
  { href: "/console/reports", label: "Reports", icon: FileSearch },
  { href: "/console/travellers", label: "Travellers", icon: Users },
  { href: "/console/assistant", label: "Ask AI", icon: Sparkles },
  { href: "/console/settings", label: "Settings", icon: Settings, adminOnly: true },
];

interface ConsoleHeaderProps {
  readonly title: string;
  /** Whether Settings is shown. Settings itself gates the page; this only hides the link. */
  readonly canManage: boolean;
}

export function ConsoleHeader({ title, canManage }: ConsoleHeaderProps) {
  const pathname = usePathname();
  const pages = PAGES.filter((page) => canManage || !page.adminOnly);
  const activePage = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`);

  const signedOut = useSignedOut();
  return (
    <Stack gap="xs">
      <Group justify="space-between" align="center">
        <Group gap="sm" align="center" wrap="nowrap">
          <NextImage
            src="/icon.webp"
            alt="Waycheck"
            width={36}
            height={36}
            loading="eager"
          />
          <Title order={1} size="h2" textWrap="nowrap">
            {title}
          </Title>
        </Group>
        <Group gap="sm" wrap="nowrap" ml="auto" visibleFrom="sm">
          {pages.map((page) => (
            <Button
              key={page.href}
              variant={activePage(page.href) ? "filled" : "light"}
              size="compact-sm"
              component={Link}
              href={page.href}
              aria-current={activePage(page.href) ? "page" : undefined}
            >
              {page.label}
            </Button>
          ))}
          <SignOutButton />
          <ThemeToggle />
        </Group>
        <PhoneMenu />
      </Group>
      <Box
        component="nav"
        hiddenFrom="sm"
        className="console-tabbar"
        aria-label="Console pages"
      >
        {pages.map((page) => {
          const active = activePage(page.href);
          const Icon = page.icon;
          return (
            <Link
              key={page.href}
              href={page.href}
              className="console-tabbar-link"
              aria-current={active ? "page" : undefined}
            >
              <Icon size={20} aria-hidden="true" />
              <span>{page.label}</span>
            </Link>
          );
        })}
      </Box>
      {signedOut && (
        <Group gap="xs" role="status">
          <Text size="sm" c="red">
            {SIGNED_OUT_MESSAGE}
          </Text>
          <Anchor component={Link} href="/sign-in" size="sm">
            Sign in again
          </Anchor>
        </Group>
      )}
    </Stack>
  );
}

/** Theme and Sign out behind one button. Pages live in the phone tab bar. */
function PhoneMenu() {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const { busy, signOut } = useSignOut();

  return (
    <Menu width={200}>
      <Menu.Target>
        <ActionIcon
          variant="default"
          size="lg"
          ml="auto"
          hiddenFrom="sm"
          aria-label="Menu"
        >
          <MenuIcon size={18} />
        </ActionIcon>
      </Menu.Target>
      {/* A phone held sideways is short: the list scrolls instead of running off the screen. */}
      <Menu.Dropdown mah="calc(100dvh - 6rem)" style={{ overflowY: "auto" }}>
        <Menu.Label>Theme</Menu.Label>
        <Menu.RadioGroup
          value={colorScheme}
          onChange={(value) => {
            const chosen = THEME_OPTIONS.find(
              (option) => option.value === value,
            );
            if (chosen) setColorScheme(chosen.value);
          }}
        >
          {THEME_OPTIONS.map((option) => (
            <Menu.RadioItem
              key={option.value}
              value={option.value}
              rightSection={option.icon}
            >
              {option.label}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
        <Menu.Divider />
        {/* Stays open while the request is out, so the greyed entry shows the tap was taken. */}
        <Menu.Item
          leftSection={<LogOut size={14} />}
          closeMenuOnClick={false}
          disabled={busy}
          onClick={() => void signOut()}
        >
          Sign out
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
