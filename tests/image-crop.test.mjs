import assert from "node:assert/strict";
import test from "node:test";
import { dragCrop } from "../frontend/image-crop.js";

const crop = { left: 10, right: 20, top: 30, bottom: 15 };

test("drawing a crop in either direction gives the same slider values", () => {
  const a = { x: 10, y: 30 }, b = { x: 80, y: 85 };
  assert.deepEqual(dragCrop(crop, "new", a, b), crop);
  assert.deepEqual(dragCrop(crop, "new", b, a), crop);
  assert.deepEqual(dragCrop(crop, "new", a, { x: 110, y: -8 }),
    { left: 10, right: 0, top: 0, bottom: 70 });
});

test("moving stops at image boundaries without changing selection size", () => {
  const start = { x: 45, y: 50 };
  assert.deepEqual(dragCrop(crop, "move", start, { x: -5, y: 115 }),
    { left: 0, right: 30, top: 45, bottom: 0 });
  assert.deepEqual(dragCrop(crop, "move", start, { x: 120, y: -3 }),
    { left: 30, right: 0, top: 0, bottom: 45 });
});

test("dragging edges or corners keeps the opposite edges fixed", () => {
  for (const mode of ["n","e","s","w","nw","ne","se","sw"]) {
    const next = dragCrop(crop, mode, { x: 15, y: 20 }, { x: 22, y: 30 });
    assert.deepEqual(next, {
      left: mode.includes("w") ? 17 : 10,
      right: mode.includes("e") ? 13 : 20,
      top: mode.includes("n") ? 40 : 30,
      bottom: mode.includes("s") ? 5 : 15,
    });
  }
});

test("a crop always retains at least five percent on each axis", () => {
  const start = { x: 10, y: 30 }, end = { x: 100, y: 100 };
  assert.deepEqual(dragCrop(crop, "nw", start, end),
    { left: 75, right: 20, top: 80, bottom: 15 });
  assert.deepEqual(dragCrop(crop, "new", end, { x: 99, y: 97 }),
    { left: 95, right: 0, top: 95, bottom: 0 });
});
