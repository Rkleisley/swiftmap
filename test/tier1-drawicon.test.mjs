// The drawn marker's pin is Leaflet's own image, so a Leaflet upgrade that redraws it
// must be followed here.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { PIN_URL, PIN_RETINA_URL, PIN_SHADOW_URL } from "../src/drawicon.js";

const images = join(dirname(createRequire(import.meta.url).resolve("leaflet")), "images");

for (const [file, url] of [["marker-icon.png", PIN_URL],
                           ["marker-icon-2x.png", PIN_RETINA_URL],
                           ["marker-shadow.png", PIN_SHADOW_URL]]) {
    test(`the drawn marker's ${file} is the installed Leaflet's`, () => {
        assert.equal(url, "data:image/png;base64,"
            + readFileSync(join(images, file)).toString("base64"));
    });
}
