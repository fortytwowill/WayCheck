"use client";

import {
  ActionIcon,
  Anchor,
  Button,
  Group,
  Menu,
  Stack,
  Text,
  Title,
  useMantineColorScheme,
} from "@mantine/core";
import { IconCheck, IconLogout, IconMenu2 } from "@tabler/icons-react";
import NextImage from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { SIGNED_OUT_MESSAGE, useSignedOut } from "@/components/send-json";
import { SignOutButton, useSignOut } from "@/components/sign-out-button";
import { THEME_OPTIONS, ThemeToggle } from "@/components/theme-toggle";

/**
 * The Console's page header: logo, page title, links to the other pages, Sign
 * out and the theme choice. Every signed-in page uses it so the shell does not
 * change between pages: the same four links, in the same order, on every page.
 *
 * From Mantine's `sm` breakpoint up, the links, Sign out and the theme toggle
 * sit in a row beside the title. Below it (phones) the same things are in one
 * menu. On a touch screen every control is at least 44px, which makes that row
 * up to 441px wide, and a phone has 288 to 398px for it. A row wider than the
 * screen makes the whole page wider, and the browser then draws every dialog
 * for that wider page, with its buttons off the screen.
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
  readonly adminOnly?: true;
}[] = [
  { href: "/console/live-board", label: "Live Board" },
  { href: "/console/reports", label: "Reports" },
  { href: "/console/travellers", label: "Travellers" },
  { href: "/console/settings", label: "Settings", adminOnly: true },
];

interface ConsoleHeaderProps {
  readonly title: string;
  /** Whether Settings is shown. Settings itself gates the page; this only hides the link. */
  readonly canManage: boolean;
}

export function ConsoleHeader({ title, canManage }: ConsoleHeaderProps) {
  const pathname = usePathname();
  const pages = PAGES.filter((page) => canManage || !page.adminOnly);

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
              variant={page.href === pathname ? "filled" : "light"}
              size="compact-sm"
              component={Link}
              href={page.href}
              aria-current={page.href === pathname ? "page" : undefined}
            >
              {page.label}
            </Button>
          ))}
          <SignOutButton />
          <ThemeToggle />
        </Group>
        <PhoneMenu pages={pages} pathname={pathname} />
      </Group>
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

/** The page links, the theme choice and Sign out behind one button. */
function PhoneMenu({
  pages,
  pathname,
}: {
  readonly pages: typeof PAGES;
  readonly pathname: string;
}) {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const { busy, signOut } = useSignOut();

  return (
    <Menu position="bottom-end" width={200}>
      <Menu.Target>
        <ActionIcon
          variant="default"
          size="lg"
          ml="auto"
          hiddenFrom="sm"
          aria-label="Menu"
        >
          <IconMenu2 size={18} />
        </ActionIcon>
      </Menu.Target>
      {/* A phone held sideways is about 360px tall, less than the seven entries: the list scrolls instead of running off the screen. */}
      <Menu.Dropdown mah="calc(100dvh - 6rem)" style={{ overflowY: "auto" }}>
        {pages.map((page) => (
          <Menu.Item
            key={page.href}
            component={Link}
            href={page.href}
            aria-current={page.href === pathname ? "page" : undefined}
            rightSection={
              page.href === pathname ? <IconCheck size={14} /> : undefined
            }
          >
            {page.label}
          </Menu.Item>
        ))}
        <Menu.Divider />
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
          leftSection={<IconLogout size={14} />}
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
