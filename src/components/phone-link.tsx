import { Anchor, Button } from '@mantine/core';
import { IconPhone } from '@tabler/icons-react';

import { formatPhone } from '@/server/domain/phone';

/**
 * A stored phone number a person can press to call. The link dials the full
 * E.164 number; the text is grouped for reading. Underlined always: a touch
 * screen has no hover, and colour must not be the only sign of a link.
 */
export function PhoneLink({ phone }: { readonly phone: string }) {
  return (
    <Anchor href={`tel:${phone}`} className="phone-link" underline="always" inherit>
      {formatPhone(phone)}
    </Anchor>
  );
}

/** The button under a dialog's "call them first" instruction. */
export function CallButton({ name, phone }: { readonly name: string; readonly phone: string }) {
  return (
    <Button component="a" href={`tel:${phone}`} variant="light" leftSection={<IconPhone size={16} />}>
      Call {name}
    </Button>
  );
}
