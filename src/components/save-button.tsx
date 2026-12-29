import { Button, type ButtonProps, VisuallyHidden } from "@mantine/core";
import { Check } from "lucide-react";
import type { ComponentPropsWithoutRef } from "react";

type SaveButtonProps = ButtonProps &
  ComponentPropsWithoutRef<"button"> & { saved: boolean };

/**
 * A Save button that says "Saved" on itself while `saved` is true (see
 * useSavedFlash). The hidden status line lets a screen reader hear it too.
 */
export function SaveButton({
  saved,
  children,
  ...buttonProps
}: SaveButtonProps) {
  return (
    <>
      <Button
        leftSection={saved ? <Check aria-hidden size={16} /> : undefined}
        {...buttonProps}
      >
        {saved ? "Saved" : children}
      </Button>
      <VisuallyHidden role="status">{saved ? "Saved" : ""}</VisuallyHidden>
    </>
  );
}
