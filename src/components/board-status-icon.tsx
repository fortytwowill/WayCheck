import {
  TriangleAlert,
  CircleCheck,
  CircleX,
} from "lucide-react";

import type { BoardStatus } from "@/server/domain/live-board";

// Shape carries the state as well as colour, so it reads in greyscale. Shades
// are the lightest Mantine ones that stay near 3:1 against both page backgrounds.
const STATUS_ICON: Record<
  BoardStatus,
  { Icon: typeof CircleX; color: string; label: string }
> = {
  ok: {
    Icon: CircleCheck,
    color: "var(--mantine-color-green-8)",
    label: "Monitoring is healthy",
  },
  warning: {
    Icon: TriangleAlert,
    color: "var(--mantine-color-yellow-9)",
    label: "Monitoring cannot be confirmed",
  },
  critical: {
    Icon: CircleX,
    color: "var(--mantine-color-red-6)",
    label: "Monitoring is interrupted",
  },
};

export function BoardStatusIcon({ status }: { readonly status: BoardStatus }) {
  const { Icon, color, label } = STATUS_ICON[status];
  return (
    <Icon
      size={16}
      strokeWidth={2.5}
      color={color}
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
    </Icon>
  );
}
