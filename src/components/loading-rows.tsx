import { Skeleton, Stack } from "@mantine/core";

type Props = {
  readonly label: string;
  readonly rows?: number;
};

/**
 * Placeholder rows for a list that is still loading. Shown at once, so the page
 * never looks blank or slow while the data arrives.
 */
export function LoadingRows({ label, rows = 4 }: Props) {
  return (
    <Stack gap="xs" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} height={56} radius="md" />
      ))}
    </Stack>
  );
}
