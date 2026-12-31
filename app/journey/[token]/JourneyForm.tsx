"use client";

import {
  Alert,
  Button,
  Group,
  NativeSelect,
  Radio,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { useState, type FormEvent } from "react";

const EMPTY_ANSWERS = {
  route: "",
  hoursSlept: "",
  physical: "",
  mental: "",
  weather: "",
  weatherNote: "",
  road: "",
  roadNote: "",
  night: "",
  coverage: "",
  handsFree: "",
};

const YES_NO_UNSURE = [
  ["YES", "Yes"],
  ["NO", "No"],
  ["UNSURE", "Unsure"],
] as const;

function Choice(props: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly (readonly [string, string])[];
  readonly onChange: (value: string) => void;
}) {
  return (
    <Radio.Group
      label={props.label}
      value={props.value}
      onChange={props.onChange}
      required
    >
      <Stack gap="xs" mt="xs">
        {props.options.map(([value, label]) => (
          <Radio key={value} value={value} label={label} required />
        ))}
      </Stack>
    </Radio.Group>
  );
}

function numbered(labels: readonly string[]): [string, string][] {
  return labels.map((label, index) => [String(index + 1), label]);
}

interface Reply {
  readonly error?: string;
  readonly routes?: readonly string[];
  readonly blocked?: string;
  readonly disclosureRequired?: boolean;
}

/**
 * `weather` and `roads` are in enum order: the value a form sends is its
 * 1-based position, which the server maps back to the enum.
 */
export function JourneyForm(props: {
  readonly token: string;
  readonly zone: string;
  readonly startPoint: string;
  readonly destination: string;
  readonly physical: readonly string[];
  readonly mental: readonly string[];
  readonly weather: readonly string[];
  readonly roads: readonly string[];
  readonly aiDisclosure: boolean;
}) {
  const [places, setPlaces] = useState({
    startPoint: props.startPoint,
    destination: props.destination,
    departure: "",
  });
  const [answers, setAnswers] = useState(EMPTY_ANSWERS);
  const [routes, setRoutes] = useState<readonly string[] | null>(null);
  const [aiDisclosure, setAiDisclosure] = useState(props.aiDisclosure);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const setPlace = (name: keyof typeof places, value: string) => {
    setPlaces((current) => ({ ...current, [name]: value }));
    setRoutes(null);
  };
  const set = (name: keyof typeof answers, value: string) =>
    setAnswers((current) => ({ ...current, [name]: value }));

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/journey/${encodeURIComponent(props.token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            routes
              ? { ...answers, aiDisclosureAcknowledged: aiDisclosure }
              : places,
          ),
        },
      );
      const body = (await response.json().catch(() => ({}))) as Reply;
      if (response.status === 201) {
        setOutcome("Done. Reply START to the Waycheck text when you set off.");
      } else if (body.disclosureRequired) {
        setAiDisclosure(true);
      } else if (body.blocked) {
        setOutcome(body.blocked);
      } else if (body.routes) {
        setRoutes(body.routes);
        set("route", "");
      } else {
        setError(body.error ?? "That could not be sent. Try again.");
      }
    } catch {
      setError("That could not be sent. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  if (outcome) return <Alert color="blue">{outcome}</Alert>;

  return (
    <form onSubmit={submit}>
      <Stack gap="md">
        <Title order={1} size="h2">
          Declare a Journey
        </Title>
        {aiDisclosure && (
          <Alert color="gray">
            When Company staff use Ask AI, your name, route and Journey status may be shared with the AI provider configured by your Company. Ask AI cannot change Journey records. Ask AI conversations that include this information are saved for the Company.
          </Alert>
        )}
        <TextInput
          label="Where are you starting from?"
          required
          maxLength={100}
          value={places.startPoint}
          onChange={(e) => setPlace("startPoint", e.currentTarget.value)}
        />
        <TextInput
          label="Where are you going?"
          required
          maxLength={100}
          value={places.destination}
          onChange={(e) => setPlace("destination", e.currentTarget.value)}
        />
        <TextInput
          label="What time are you leaving today?"
          description={`Time in ${props.zone}`}
          type="time"
          required
          value={places.departure}
          onChange={(e) => setPlace("departure", e.currentTarget.value)}
        />

        {routes ? (
          <>
            <Choice
              label="Which Route?"
              value={answers.route}
              options={numbered(routes)}
              onChange={(value) => set("route", value)}
            />
            <TextInput
              label="How many hours did you sleep last night?"
              inputMode="decimal"
              required
              maxLength={5}
              value={answers.hoursSlept}
              onChange={(e) => set("hoursSlept", e.currentTarget.value)}
            />
            <Choice
              label="How do you feel physically?"
              value={answers.physical}
              options={numbered(props.physical)}
              onChange={(value) => set("physical", value)}
            />
            <Choice
              label="How do you feel mentally?"
              value={answers.mental}
              options={numbered(props.mental)}
              onChange={(value) => set("mental", value)}
            />
            <NativeSelect
              label="Weather along your route, at its worst"
              description="Check the forecast if you can."
              required
              data={[
                { value: "", label: "Choose one", disabled: true },
                ...numbered(props.weather).map(([value, label]) => ({ value, label })),
              ]}
              value={answers.weather}
              onChange={(e) => set("weather", e.currentTarget.value)}
            />
            {answers.weather === String(props.weather.length) ? (
              <TextInput
                label="Describe the weather"
                required
                maxLength={120}
                value={answers.weatherNote}
                onChange={(e) => set("weatherNote", e.currentTarget.value)}
              />
            ) : null}
            <NativeSelect
              label="Roads along your route, at their worst"
              description="Check 511 or DriveBC if you can."
              required
              data={[
                { value: "", label: "Choose one", disabled: true },
                ...numbered(props.roads).map(([value, label]) => ({ value, label })),
              ]}
              value={answers.road}
              onChange={(e) => set("road", e.currentTarget.value)}
            />
            {answers.road === String(props.roads.length) ? (
              <TextInput
                label="Describe the roads"
                required
                maxLength={120}
                value={answers.roadNote}
                onChange={(e) => set("roadNote", e.currentTarget.value)}
              />
            ) : null}
            <Choice
              label="Will any part be in the dark, before sunrise or after sunset?"
              value={answers.night}
              options={YES_NO_UNSURE}
              onChange={(value) => set("night", value)}
            />
            <Choice
              label="Will you have phone coverage for the whole Journey?"
              value={answers.coverage}
              options={YES_NO_UNSURE}
              onChange={(value) => set("coverage", value)}
            />
            <Choice
              label="Will you use a hands-free (Bluetooth) device while driving?"
              value={answers.handsFree}
              options={YES_NO_UNSURE.slice(0, 2)}
              onChange={(value) => set("handsFree", value)}
            />
          </>
        ) : (
          <Text size="sm" c="dimmed">
            Next you pick a Route and answer a few questions.
          </Text>
        )}

        {error ? (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        ) : null}
        <Group grow>
          <Button type="submit" loading={busy}>
            {routes ? "Send" : "Show Routes"}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
