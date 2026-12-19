import { Anchor, Button } from "@mantine/core";
import { IconPhone } from "@tabler/icons-react";

import { E164, formatPhone } from "@/server/domain/phone";

/**
 * A stored phone number a person can press to call. A valid E.164 number is a
 * `tel:` link with its text grouped for reading; anything else stays readable
 * but is not made into a dial destination.
 */
export function PhoneLink({ phone }: { readonly phone: string }) {
  if (!E164.test(phone)) {
    return <span className="phone-link">{formatPhone(phone)}</span>;
  }
  return (
    <Anchor
      href={`tel:${phone}`}
      className="phone-link"
      underline="always"
      inherit
    >
      {formatPhone(phone)}
    </Anchor>
  );
}

/** The button under a dialog's "call them first" instruction. */
export function CallButton({
  name,
  phone,
}: {
  readonly name: string;
  readonly phone: string;
}) {
  if (!E164.test(phone)) {
    return (
      <Button variant="light" leftSection={<IconPhone size={16} />} disabled>
        Call {name}
      </Button>
    );
  }
  return (
    <Button
      component="a"
      href={`tel:${phone}`}
      variant="light"
      leftSection={<IconPhone size={16} />}
    >
      Call {name}
    </Button>
  );
}
