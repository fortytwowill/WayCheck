"use client";

import {
  Alert,
  Badge,
  Button,
  Card,
  Container,
  Flex,
  Group,
  Modal,
  SegmentedControl,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { clockDateTime } from "@/components/clock-time";
import { ConsoleHeader } from "@/components/console-header";
import { PhoneDisclosure } from "@/components/phone-disclosure";
import { PhoneLink } from "@/components/phone-link";
import { LoadFailed } from "@/components/load-failed";
import { LoadingRows } from "@/components/loading-rows";
import { failureMessage, sendJson } from "@/components/send-json";
import { useRowActions } from "@/components/use-row-actions";
import type { PersonRole } from "@/server/db/schema";
import { inviteFieldErrors, ROLE_NAME } from "@/server/domain/enrolment";
import { formatPhone } from "@/server/domain/phone";

import { EditTravellerDialog } from "./EditTravellerDialog";
import {
  type InvitedJson,
  type SubmittedJson,
  type TravellerJson,
  type TravellersJson,
} from "./types";

type Body = { error?: string; emailSent?: boolean | null; resent?: boolean };

const EMAIL_WARNING = " The email could not be sent; check Email settings.";

/** `Name (relationship), phone`, or a dash for a Traveller enrolled before the form existed. One element, as a labelled cell needs. */
function EmergencyContact({
  who,
}: {
  readonly who: {
    readonly emergencyContactName?: string | null;
    readonly emergencyContactPhone?: string | null;
    readonly emergencyContactRelationship?: string | null;
  };
}) {
  if (!who.emergencyContactName) return <span>—</span>;
  return (
    <span>
      {who.emergencyContactName} ({who.emergencyContactRelationship ?? ""}),{" "}
      {who.emergencyContactPhone && (
        <PhoneLink phone={who.emergencyContactPhone} />
      )}
    </span>
  );
}

/**
 * Travellers page (`GLOSSARY.md` Enrolment): Admins invite a Traveller, Monitor
 * or Approver by number or email, review what people sent, and edit or remove
 * Travellers. Monitors and Approvers see a read-only Travellers list. Every
 * action reloads the lists from the server.
 */
export function TravellersView({ manage }: { readonly manage: boolean }) {
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [data, setData] = useState<TravellersJson | null>(null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string>();
  const [role, setRole] = useState<PersonRole>("traveller");
  const [rejecting, setRejecting] = useState<SubmittedJson | null>(null);
  const [cancelling, setCancelling] = useState<InvitedJson | null>(null);
  const [removing, setRemoving] = useState<TravellerJson | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [editing, setEditing] = useState<TravellerJson | null>(null);
  const { run, busy, anyBusy } = useRowActions();

  const load = useCallback(async () => {
    const sent = await sendJson<TravellersJson & { error?: string }>(
      "/api/console/travellers",
      "GET",
    );
    if (sent.ok && sent.body) {
      setData(sent.body);
      setFailed(null);
    } else {
      const message = failureMessage(
        sent.status,
        sent.body?.error,
        "The Travellers could not load.",
      );
      setFailed(message);
      // One id, so a repeated Retry does not stack toasts.
      notifications.show({
        id: "travellers-load-failed",
        color: "red",
        message,
        autoClose: false,
      });
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  const invalid = inviteFieldErrors(inviteError);

  const invite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setInviting(true);
    setInviteError(undefined);
    try {
      const { ok, status, body } = await sendJson<Body>(
        "/api/console/travellers",
        "POST",
        {
          role,
          phone: phone.trim(),
          email: email.trim(),
        },
      );
      if (!ok) {
        const fields = inviteFieldErrors(body?.error);
        if (fields.phone || fields.email) {
          setInviteError(body?.error);
          return;
        }
        notifications.show({
          color: "red",
          message: failureMessage(
            status,
            body?.error,
            "The link was not sent.",
          ),
          autoClose: false,
        });
        return;
      }
      notifications.show({
        color: "green",
        message:
          (body?.resent
            ? "A new enrolment link was sent."
            : "Enrolment link sent.") +
          (body?.emailSent === false ? EMAIL_WARNING : ""),
      });
      setPhone("");
      setEmail("");
      await load();
    } finally {
      setInviting(false);
    }
  };

  const resend = async (row: InvitedJson) => {
    const { ok, status, body } = await sendJson<Body>(
      "/api/console/travellers",
      "POST",
      {
        role: row.role,
        phone: row.invitedPhone ?? "",
        email: row.invitedEmail ?? "",
      },
    );
    notifications.show(
      ok
        ? {
            color: "green",
            message:
              "A new enrolment link was sent." +
              (body?.emailSent === false ? EMAIL_WARNING : ""),
          }
        : {
            color: "red",
            message: failureMessage(
              status,
              body?.error,
              "The link was not sent.",
            ),
            autoClose: false,
          },
    );
    await load();
  };

  const cancel = async (row: InvitedJson) => {
    const { ok, status, body } = await sendJson<Body>(
      `/api/console/travellers/enrolments/${row.enrolmentId}`,
      "DELETE",
    );
    setCancelling(null);
    if (!ok) {
      notifications.show({
        color: "red",
        message: failureMessage(
          status,
          body?.error,
          "The invitation was not cancelled.",
        ),
        autoClose: false,
      });
    }
    await load();
  };

  const decide = async (row: SubmittedJson, decision: "approve" | "reject") => {
    const { ok, status, body } = await sendJson<Body>(
      `/api/console/travellers/enrolments/${row.enrolmentId}`,
      "POST",
      {
        decision,
      },
    );
    if (!ok) {
      notifications.show({
        color: "red",
        message: failureMessage(
          status,
          body?.error,
          "The decision was not saved.",
        ),
        autoClose: false,
      });
    } else if (decision === "approve") {
      notifications.show({
        color: "green",
        message:
          `${row.name} is approved and has been sent instructions.` +
          (body?.emailSent === false ? EMAIL_WARNING : ""),
      });
    }
    setRejecting(null);
    await load();
  };

  const remove = async (who: TravellerJson) => {
    const { ok, status, body } = await sendJson<Body>(
      `/api/console/travellers/${who.personId}`,
      "DELETE",
    );
    if (!ok) {
      setRemoveError(
        failureMessage(status, body?.error, "The Traveller was not removed."),
      );
      return;
    }
    setRemoving(null);
    await load();
  };

  const header = <ConsoleHeader title="Travellers" canManage={manage} />;

  if (loading || !data) {
    return (
      <Container size="lg" py="xl">
        <Stack gap="lg">
          {header}
          {failed ? (
            <LoadFailed
              title="Travellers could not load"
              message={failed}
              onRetry={() => {
                setFailed(null);
                void load();
              }}
            />
          ) : (
            <LoadingRows label="Loading Travellers" />
          )}
        </Stack>
      </Container>
    );
  }

  if (!data.manage) {
    // The server leaves the emergency contact out of an Approver's list.
    const withContacts = data.travellers.some(
      (who) => who.emergencyContactName !== undefined,
    );
    return (
      <Container size="lg" py="xl">
        <Stack gap="lg">
          {header}
          <Stack gap="lg" maw={960} w="100%" mx="auto">
            <Card withBorder p="lg">
              <Stack gap="sm">
                <Title order={2} size="h4">
                  Travellers
                </Title>
                {data.travellers.length === 0 ? (
                  <Text size="sm" c="dimmed">
                    No Travellers yet.
                  </Text>
                ) : (
                  <Table.ScrollContainer
                    minWidth={720}
                    className="waycheck-rows"
                  >
                    <Table verticalSpacing="xs">
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>Name</Table.Th>
                          <Table.Th>Phone</Table.Th>
                          {withContacts && (
                            <Table.Th>Emergency contact</Table.Th>
                          )}
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {data.travellers.map((who) => (
                          <Table.Tr key={who.personId}>
                            <Table.Td>{who.name}</Table.Td>
                            <Table.Td data-label="Phone">
                              <PhoneDisclosure
                                phone={who.phone}
                                name={who.name}
                              />
                            </Table.Td>
                            {withContacts && (
                              <Table.Td data-label="Emergency contact">
                                <EmergencyContact who={who} />
                              </Table.Td>
                            )}
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  </Table.ScrollContainer>
                )}
              </Stack>
            </Card>
          </Stack>
        </Stack>
      </Container>
    );
  }

  return (
    <Container size="lg" py="xl">
      <Stack gap="lg">
        {header}
        <Stack gap="lg" maw={960} w="100%" mx="auto">
          <Card withBorder p="lg">
            <form onSubmit={invite}>
              <Stack gap="sm">
                <Title order={2} size="h4">
                  Send an invitation
                </Title>
                <Text size="sm" c="dimmed">
                  Choose who you are inviting, then enter their mobile number,
                  their email, or both. Waycheck sends them a link to a form:
                  Travellers add an emergency contact, and Monitors and
                  Approvers read and accept their duties. You approve each
                  person below before they are added.
                </Text>
                <Text size="sm" fw={500}>
                  Who are you inviting?
                </Text>
                <SegmentedControl
                  value={role}
                  onChange={(value) => setRole(value as PersonRole)}
                  data={[
                    { label: ROLE_NAME.traveller, value: "traveller" },
                    { label: ROLE_NAME.monitor, value: "monitor" },
                    { label: ROLE_NAME.approver, value: "approver" },
                  ]}
                />
                <Flex
                  direction={{ base: "column", sm: "row" }}
                  align={{ base: "stretch", sm: "flex-end" }}
                  gap="md"
                  wrap="wrap"
                >
                  <TextInput
                    label="Phone"
                    type="tel"
                    placeholder="403 555 0123"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.currentTarget.value);
                      setInviteError(undefined);
                    }}
                    error={invalid.phone}
                  />
                  <TextInput
                    label="Email"
                    type="email"
                    placeholder="name@example.com"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.currentTarget.value);
                      setInviteError(undefined);
                    }}
                    error={invalid.email}
                  />
                  <Button type="submit" loading={inviting}>
                    Send enrolment link
                  </Button>
                </Flex>
                {inviteError && (
                  <Text
                    role="alert"
                    size="sm"
                    c="var(--mantine-color-error)"
                  >
                    {inviteError}
                  </Text>
                )}
              </Stack>
            </form>
          </Card>

          <Card withBorder p="lg">
            <Stack gap="sm">
              <Title order={2} size="h4">
                Waiting for your review
              </Title>
              {data.submitted.length === 0 ? (
                <Text size="sm" c="dimmed">
                  Nobody is waiting for review.
                </Text>
              ) : (
                <Table.ScrollContainer minWidth={720} className="waycheck-rows">
                  <Table verticalSpacing="xs">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>Name</Table.Th>
                        <Table.Th>Role</Table.Th>
                        <Table.Th>Phone</Table.Th>
                        <Table.Th>Email</Table.Th>
                        <Table.Th>Emergency contact</Table.Th>
                        <Table.Th>Sent</Table.Th>
                        <Table.Th />
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {data.submitted.map((row) => (
                        <Table.Tr key={row.enrolmentId}>
                          <Table.Td>{row.name}</Table.Td>
                          <Table.Td data-label="Role">
                            {ROLE_NAME[row.role]}
                          </Table.Td>
                          <Table.Td data-label="Phone">
                            <PhoneLink phone={row.phone} />
                          </Table.Td>
                          <Table.Td data-label="Email">{row.email}</Table.Td>
                          <Table.Td data-label="Emergency contact">
                            <EmergencyContact who={row} />
                          </Table.Td>
                          <Table.Td data-label="Sent">
                            {clockDateTime(row.submittedAt)}
                          </Table.Td>
                          <Table.Td>
                            <Group gap="xs" wrap="nowrap">
                              <Button
                                size="compact-sm"
                                color="green"
                                {...busy(`approve:${row.enrolmentId}`)}
                                onClick={() =>
                                  void run(`approve:${row.enrolmentId}`, () =>
                                    decide(row, "approve"),
                                  )
                                }
                              >
                                Approve
                              </Button>
                              <Button
                                size="compact-sm"
                                variant="default"
                                disabled={anyBusy}
                                onClick={() => setRejecting(row)}
                              >
                                Reject
                              </Button>
                            </Group>
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              )}
            </Stack>
          </Card>

          <Card withBorder p="lg">
            <Stack gap="sm">
              <Title order={2} size="h4">
                Invited
              </Title>
              {data.invited.length === 0 ? (
                <Text size="sm" c="dimmed">
                  No invitations waiting.
                </Text>
              ) : (
                <Table.ScrollContainer minWidth={720} className="waycheck-rows">
                  <Table verticalSpacing="xs">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>Sent to</Table.Th>
                        <Table.Th>Role</Table.Th>
                        <Table.Th>Link sent</Table.Th>
                        <Table.Th>Expires</Table.Th>
                        <Table.Th />
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {data.invited.map((row) => (
                        <Table.Tr key={row.enrolmentId}>
                          <Table.Td>
                            {[
                              row.invitedPhone && formatPhone(row.invitedPhone),
                              row.invitedEmail,
                            ]
                              .filter(Boolean)
                              .join(" and ")}
                          </Table.Td>
                          <Table.Td data-label="Role">
                            {ROLE_NAME[row.role]}
                          </Table.Td>
                          <Table.Td data-label="Link sent">
                            {clockDateTime(row.linkSentAt)}
                          </Table.Td>
                          <Table.Td data-label="Expires">
                            {row.expired ? (
                              <Badge color="red">Expired</Badge>
                            ) : (
                              clockDateTime(row.expiresAt)
                            )}
                          </Table.Td>
                          <Table.Td>
                            <Group gap="xs" wrap="nowrap">
                              <Button
                                size="compact-sm"
                                variant="light"
                                {...busy(`resend:${row.enrolmentId}`)}
                                onClick={() =>
                                  void run(`resend:${row.enrolmentId}`, () =>
                                    resend(row),
                                  )
                                }
                              >
                                Resend link
                              </Button>
                              <Button
                                size="compact-sm"
                                variant="default"
                                disabled={anyBusy}
                                onClick={() => setCancelling(row)}
                              >
                                Cancel invitation
                              </Button>
                            </Group>
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              )}
            </Stack>
          </Card>

          <Card withBorder p="lg">
            <Stack gap="sm">
              <Title order={2} size="h4">
                Travellers
              </Title>
              {data.travellers.length === 0 ? (
                <Text size="sm" c="dimmed">
                  No Travellers yet. Invite someone above.
                </Text>
              ) : (
                <Table.ScrollContainer minWidth={720} className="waycheck-rows">
                  <Table verticalSpacing="xs">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>Name</Table.Th>
                        <Table.Th>Phone</Table.Th>
                        <Table.Th>Email</Table.Th>
                        <Table.Th>Emergency contact</Table.Th>
                        <Table.Th />
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {data.travellers.map((who) => (
                        <Table.Tr key={who.personId}>
                          <Table.Td>{who.name}</Table.Td>
                          <Table.Td data-label="Phone">
                            <PhoneDisclosure
                              phone={who.phone}
                              name={who.name}
                            />
                          </Table.Td>
                          <Table.Td data-label="Email">
                            {who.email ?? "—"}
                          </Table.Td>
                          <Table.Td data-label="Emergency contact">
                            <EmergencyContact who={who} />
                          </Table.Td>
                          <Table.Td>
                            <Group gap="xs" wrap="nowrap">
                              <Button
                                size="compact-sm"
                                variant="light"
                                disabled={anyBusy}
                                onClick={() => setEditing(who)}
                              >
                                Edit
                              </Button>
                              <Button
                                size="compact-sm"
                                variant="subtle"
                                color="red"
                                disabled={anyBusy}
                                onClick={() => {
                                  setRemoveError(null);
                                  setRemoving(who);
                                }}
                              >
                                Remove
                              </Button>
                            </Group>
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              )}
            </Stack>
          </Card>
        </Stack>
      </Stack>

      <Modal
        opened={rejecting !== null}
        onClose={() => setRejecting(null)}
        title={`Reject ${rejecting?.name ?? ""}'s enrolment?`}
        variant="sheet"
      >
        <Stack gap="sm">
          <Text size="sm">
            They will not be able to use Waycheck. You can invite them again
            later.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              color="red"
              {...busy(`reject:${rejecting?.enrolmentId ?? ""}`)}
              onClick={() => {
                if (rejecting)
                  void run(`reject:${rejecting.enrolmentId}`, () =>
                    decide(rejecting, "reject"),
                  );
              }}
            >
              Reject
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name ?? ""}?`}
        variant="sheet"
      >
        <Stack gap="sm">
          <Text size="sm">
            Waycheck will ignore their texts. Their past Journeys stay in
            Reports.
          </Text>
          {removeError && <Alert color="red">{removeError}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              color="red"
              {...busy(`remove:${removing?.personId ?? ""}`)}
              onClick={() => {
                if (removing)
                  void run(`remove:${removing.personId}`, () =>
                    remove(removing),
                  );
              }}
            >
              Remove
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={cancelling !== null}
        onClose={() => setCancelling(null)}
        title="Cancel this invitation?"
        variant="sheet"
      >
        <Stack gap="sm">
          <Text size="sm">
            {`The link sent to ${[
              cancelling?.invitedPhone && formatPhone(cancelling.invitedPhone),
              cancelling?.invitedEmail,
            ]
              .filter(Boolean)
              .join(
                " and ",
              )} will stop working. You can invite them again later.`}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setCancelling(null)}>
              Keep invitation
            </Button>
            <Button
              color="red"
              {...busy(`cancel:${cancelling?.enrolmentId ?? ""}`)}
              onClick={() => {
                if (cancelling)
                  void run(`cancel:${cancelling.enrolmentId}`, () =>
                    cancel(cancelling),
                  );
              }}
            >
              Cancel invitation
            </Button>
          </Group>
        </Stack>
      </Modal>

      {editing && (
        <EditTravellerDialog
          traveller={editing}
          onClose={() => setEditing(null)}
          onSaved={load}
        />
      )}
    </Container>
  );
}
