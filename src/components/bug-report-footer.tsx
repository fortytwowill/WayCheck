"use client";

import {
  BUG_REPORT_DESCRIPTION_MAX_CHARS,
  BUG_REPORT_SCREENSHOT_MAX_BYTES,
} from "@/server/config";
import {
  Box,
  Button,
  FileInput,
  Group,
  Modal,
  Stack,
  Text,
  Textarea,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconBug } from "@tabler/icons-react";
import { usePathname } from "next/navigation";
import { useState } from "react";

/**
 * The Bug Report footer (`SPEC.md` UI): a centred, small, muted link on every
 * page, opening a dialog with a description, an optional screenshot, and the
 * route and user agent captured automatically. Screenshot ceiling: 2 MB
 * decoded. Hidden on the sign-in page.
 */

export function BugReportFooter() {
  const pathname = usePathname();
  const [opened, setOpened] = useState(false);
  const [description, setDescription] = useState("");
  const [screenshot, setScreenshot] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  if (pathname === "/sign-in") {
    return null;
  }

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      let screenshotBase64: string | undefined;
      if (screenshot) {
        // Browser-side base64: Buffer does not exist in the browser bundle.
        const bytes = new Uint8Array(await screenshot.arrayBuffer());
        let binary = "";
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
        }
        screenshotBase64 = btoa(binary);
        if (bytes.length > BUG_REPORT_SCREENSHOT_MAX_BYTES) {
          notifications.show({
            color: "red",
            message: `The screenshot is larger than ${BUG_REPORT_SCREENSHOT_MAX_BYTES / (1024 * 1024)} MB.`,
            autoClose: false,
          });
          setBusy(false);
          return;
        }
      }

      const response = await fetch("/api/bug-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: description.trim(),
          route: window.location.pathname,
          ...(screenshotBase64 ? { screenshotBase64 } : {}),
        }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        notifications.show({
          color: "red",
          message: body?.error ?? "The report could not be filed. Try again.",
          autoClose: false,
        });
        setBusy(false);
        return;
      }

      notifications.show({
        color: "green",
        message: "Thank you — the report is in.",
      });
      setDescription("");
      setScreenshot(null);
      setOpened(false);
    } catch {
      notifications.show({
        color: "red",
        message:
          "The report could not be filed. Check your connection and try again.",
        autoClose: false,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box pb="lg">
      <Text ta="center" size="xs">
        <a
          href="#"
          className="bug-report-link"
          onClick={(event) => {
            event.preventDefault();
            setOpened(true);
          }}
          style={{
            color: "var(--mantine-color-dimmed)",
            textDecoration: "none",
          }}
        >
          <IconBug
            size={12}
            style={{ verticalAlign: "-2px", marginRight: 4 }}
          />
          Bug Report
        </a>
      </Text>

      <Modal
        opened={opened}
        onClose={() => setOpened(false)}
        title="Report a bug"
        centered
        withinPortal
      >
        <form onSubmit={submit}>
          <Stack gap="sm">
            <Textarea
              label="What happened?"
              description="What you did, what you expected, and what you saw instead."
              required
              autosize
              minRows={4}
              maxRows={10}
              maxLength={BUG_REPORT_DESCRIPTION_MAX_CHARS}
              value={description}
              onChange={(event) => setDescription(event.currentTarget.value)}
              data-autofocus
            />
            <FileInput
              label="Screenshot (optional)"
              accept="image/png,image/jpeg"
              placeholder={screenshot?.name ?? "Choose a PNG or JPEG"}
              onChange={setScreenshot}
              clearable
            />
            <Text size="xs" c="dimmed">
              The page you are on and your browser&apos;s user agent are
              included automatically.
            </Text>
            <Group justify="flex-end">
              <Button
                variant="default"
                onClick={() => setOpened(false)}
                disabled={busy}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                loading={busy}
                disabled={description.trim().length === 0}
              >
                Send report
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Box>
  );
}
