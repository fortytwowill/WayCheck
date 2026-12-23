import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * card:
 *   protects: the iPhone and iPad app shows the Waycheck splash, not a black
 *     screen, while it starts
 *   fails_when: a splash image is too large for iOS to draw, or Contents.json
 *     names a file that is not there
 *   no_claim: does not run iOS, so it does not prove the launch screen draws or
 *     what it looks like. A signed build on a simulator does.
 */

const IMAGESET = resolve(
  import.meta.dirname,
  "../../mobile/ios/App/App/Assets.xcassets/Splash.imageset",
);

// Observed on iOS 18.6: "Estimated size (29899008) is over limit (25000000)"
// for a 2732 px square, which is width rounded up to 16, times height, times 4.
const IOS_LAUNCH_IMAGE_MAX_BYTES = 25_000_000;

const { images } = JSON.parse(
  readFileSync(join(IMAGESET, "Contents.json"), "utf8"),
) as { images: { filename: string }[] };

describe("the iOS splash images", () => {
  it.each(images.map((image) => image.filename))(
    "%s is small enough for iOS to draw",
    (filename) => {
      const png = readFileSync(join(IMAGESET, filename));
      const width = png.readUInt32BE(16);
      const height = png.readUInt32BE(20);

      expect(Math.ceil(width / 16) * 16 * height * 4).toBeLessThanOrEqual(
        IOS_LAUNCH_IMAGE_MAX_BYTES,
      );
    },
  );
});
