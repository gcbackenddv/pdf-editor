import assert from "node:assert/strict";
import test from "node:test";
import { watermarkPages, watermarkTiles } from "../frontend/review.js";

test("watermark ranges use visible page numbers and de-duplicate overlaps", () => {
  const pages = [9, 4, 7, 0, 8];
  assert.deepEqual(watermarkPages("custom", "2, 3–4, 2-3", pages), [4, 7, 0]);
  assert.deepEqual(watermarkPages("odd", "", pages), [9, 7, 8]);
  assert.deepEqual(watermarkPages("even", "", pages), [4, 0]);
  assert.deepEqual(watermarkPages("current", "", pages, 7), [7]);
  assert.deepEqual(watermarkPages("all", "", pages), pages);
  for (const input of ["0", "2-6", "4-1", "1,", "3a", "1-9999999999999"]) {
    assert.deepEqual(watermarkPages("custom", input, pages), []);
  }
});

test("watermark tiles preserve the aspect ratio and stay inside every visible page", () => {
  for (const repeat of [1, 2, 3, 4]) {
    for (const position of [0, 4, 8]) {
      for (const [width, height] of [[800, 450], [300, 900]]) {
        const tiles = watermarkTiles({ repeat, position, size: 73 }, { width: 500, height: 250 }, width, height);
        assert.equal(tiles.length, repeat ** 2);
        for (const r of tiles) {
          assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= 1 && r.y + r.height <= 1);
          assert.ok(Math.abs(r.width * width / (r.height * height) - 2) < 1e-6);
        }
      }
    }
  }
});
