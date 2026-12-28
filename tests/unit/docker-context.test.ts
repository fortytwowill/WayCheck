import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

// protects: a database backup left in the checkout stays out of the migrate image, which is built with `COPY . .`, and out of git
// fails_when: either ignore file stops listing dump files
// no_claim: reads the ignore files only; it does not build the image
it.each([".dockerignore", ".gitignore"])(
  "%s leaves out database dumps",
  (file) => {
    const lines = readFileSync(file, "utf8").split("\n");
    expect(lines).toContain(file === ".dockerignore" ? "**/*.dump" : "*.dump");
  },
);
