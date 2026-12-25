import postgres from "postgres";
import { beforeEach, describe, expect, it } from "vitest";

import { openField } from "@/server/crypto/field-seal";
import {
  findDeclaredCondition,
  upsertDeclaredCondition,
} from "@/server/db/repo/declared-condition";
import { findEmergencyContactForJourney } from "@/server/db/repo/person";
import { declaredCondition, journey, person } from "@/server/db/schema";
import { sealSensitiveColumns } from "@/server/db/seal-backfill";

import {
  createHarness,
  ownerTestDbUrl,
  seedFixture,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: emergency contacts and condition answers are sealed in the
 *     database and read back unchanged, including values stored before the key
 *   fails_when: a plain value stays readable after the backfill, a second run
 *     seals a sealed value again, or a value opens for another Company or column
 *   no_claim: does not prove the Console routes open them (the enrolment and
 *     risk-evaluation tests read them through the routes)
 */

const NOW = new Date("2026-07-15T16:00:00.000Z");

let harness: Harness;
let fixture: Fixture;
let journeyId: string;

beforeEach(async () => {
  harness = createHarness(NOW);
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  const [row] = await harness.db
    .insert(journey)
    .values({
      companyId: fixture.company.id,
      travellerId: fixture.traveller.id,
      monitorId: fixture.monitor.id,
      declarationStep: "physical_condition",
    })
    .returning();
  journeyId = row!.id;
});

const answers = () =>
  findDeclaredCondition(
    harness.db,
    harness.config,
    fixture.company.id,
    journeyId,
  );

async function storedAnswers() {
  const [row] = await harness.db.select().from(declaredCondition);
  return row!;
}

describe("condition answers", () => {
  it("are stored sealed and read back as numbers, one answer at a time", async () => {
    const save = (given: Parameters<typeof upsertDeclaredCondition>[4]) =>
      upsertDeclaredCondition(
        harness.db,
        harness.config,
        fixture.company.id,
        journeyId,
        given,
        NOW,
      );
    await save({ minutesSlept: 420 });
    await save({ physicalCondition: 2 });

    const stored = await storedAnswers();
    expect(stored.minutesSlept).toMatch(/^enc:v1:/);
    expect(stored.physicalCondition).toMatch(/^enc:v1:/);
    expect(await answers()).toEqual({
      minutesSlept: 420,
      physicalCondition: 2,
      mentalCondition: null,
    });
  });
});

describe("the backfill", () => {
  it("seals plain values once, and they open only where they belong", async () => {
    await harness.db.insert(declaredCondition).values({
      journeyId,
      minutesSlept: "420",
      physicalCondition: "1",
      retainUntil: NOW,
    });
    await harness.db.update(person).set({
      emergencyContactName: "Kim Contact",
      emergencyContactPhone: "+14035550199",
      emergencyContactRelationship: "partner",
    });
    const owner = postgres(ownerTestDbUrl(), { max: 1 });
    const key = harness.config.credentialsKey!;
    try {
      // Two people and one Journey's answers.
      expect(await sealSensitiveColumns(owner, key)).toBe(3);
      expect(await sealSensitiveColumns(owner, key)).toBe(0);
    } finally {
      await owner.end();
    }

    const people = await harness.db.select().from(person);
    const stored = await storedAnswers();
    expect(JSON.stringify([people, stored])).not.toMatch(/Kim|0199|partner/);
    expect(stored.mentalCondition).toBeNull();
    expect(await answers()).toMatchObject({
      minutesSlept: 420,
      physicalCondition: 1,
    });
    expect(
      await findEmergencyContactForJourney(
        harness.db,
        harness.config,
        journeyId,
        fixture.company.id,
      ),
    ).toEqual({
      name: "Kim Contact",
      phone: "+14035550199",
      relationship: "partner",
    });

    const name = people[0]!.emergencyContactName!;
    expect(() =>
      openField(
        harness.config,
        crypto.randomUUID(),
        "emergency_contact_name",
        name,
      ),
    ).toThrow();
    expect(() =>
      openField(
        harness.config,
        fixture.company.id,
        "emergency_contact_phone",
        name,
      ),
    ).toThrow();
  });
});
