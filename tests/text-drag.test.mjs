import assert from "node:assert/strict";
import test from "node:test";
import { resizeTextBox, relocateTextBox, textBoxPosition, textDragScroll } from "../frontend/text-drag.js";

const grab = { x: 10, y: 5, width: 100, height: 20 };

test("cross-page movement preserves physical size and grab offset", () => {
  for (const page of [
    { left: 50, top: -20, width: 500, height: 800 },
    { left: 20, top: 300, width: 800, height: 500 },
  ]) {
    const pointer = { clientX: page.left + 160, clientY: page.top + 105 };
    const box = textBoxPosition(grab, pointer, page);
    assert.equal(box.width * page.width, 100);
    assert.equal(box.height * page.height, 20);
    assert.equal(box.x * page.width, 150);
    assert.equal(box.y * page.height, 100);
  }
});

test("the box stays inside the destination crop without shrinking the drag source", () => {
  const page = { left: -50, top: 0, width: 400, height: 400 };
  const crop = { x: .25, y: .25, width: .125, height: .5 };
  const pointer = { clientX: 300, clientY: 395 };
  const box = textBoxPosition(grab, pointer, page, crop);
  assert.deepEqual(box, { x: .25, y: .7, width: .125, height: .05 });
  assert.equal(textBoxPosition(grab, pointer, page).width, .25);
});

test("drag scrolling follows the vertical viewport edges and stops outside the workspace", () => {
  const view = { left: 10, right: 390, top: 50, bottom: 650, height: 600 };
  const speed = (clientX, clientY) => textDragScroll({ clientX, clientY }, view);
  assert.ok(speed(200, 60) < 0);
  assert.ok(speed(200, 640) > 0);
  assert.equal(speed(200, 350), 0);
  assert.equal(speed(400, 640), 0);
});

test("moving by page number keeps the physical size and respects the destination crop", () => {
  const from = { width: 400, height: 800 };
  const to = { width: 800, height: 400 };
  const box = { x: .5, y: .25, width: .25, height: .125 };
  const moved = relocateTextBox(box, from, to);
  assert.deepEqual(moved, { x: .5, y: .25, width: .125, height: .25 });
  assert.deepEqual(relocateTextBox(moved, to, from), box);
  const crop = { x: 0, y: .5, width: .5, height: .5 };
  assert.deepEqual(relocateTextBox(box, from, to, crop), { ...moved, x: .375, y: .5 });
});

test("a narrow page fits the full copy proportionally and restores it on return", () => {
  const sheet = { width: 600, height: 800 };
  const small = { width: 240, height: 400 };
  const box = { x: .1, y: .25, width: .8, height: .125, fontSize: 16,
    runs: [{ text: "Heading", fontSize: 20, bold: true, color: "#ff0000" }],
    lineLayout: [{ dx: 10, dy: 4, height: 30, baseline: .9 }] };
  const moved = relocateTextBox(box, sheet, small);
  assert.equal(moved.width, 1);
  assert.equal(moved.height, .125);
  assert.equal(moved.fontSize, 8);
  assert.equal(moved.runs[0].fontSize, 10);
  assert.equal(moved.lineLayout[0].dx, 5);
  const restored = relocateTextBox(moved, small, sheet);
  assert.equal(restored.width, .8);
  assert.deepEqual(restored.runs, box.runs);
  assert.deepEqual(restored.lineLayout, box.lineLayout);
});

test("images fit inside a cropped destination without distortion or text properties", () => {
  const image = { kind: "image", x: .75, y: .25, width: .5, height: .25 };
  const from = { width: 800, height: 800 };
  const to = { width: 400, height: 800 };
  const crop = { x: .125, y: .125, width: .5, height: .5 };
  assert.deepEqual(relocateTextBox(image, from, to, crop),
    { x: .125, y: .25, width: .5, height: .125 });
});

test("resizing reflows lines without changing font sizes and allows extra height", () => {
  const box = { x: .1, y: .1, width: .5, height: .1, fontSize: 16, runs: [{ fontSize: 12 }] };
  const measure = width => ({ width: .1, height: width < .4 ? .2 : .1 });
  assert.deepEqual(resizeTextBox(box, -.25, -.05, null, measure),
    { width: .25, height: .2, widthLocked: true });
  assert.equal(resizeTextBox(box, .25, .4, null, measure).height, .5);
  assert.equal(box.fontSize, 16);
  assert.equal(box.runs[0].fontSize, 12);
});

test("resize respects the longest word and available height inside a crop", () => {
  const box = { x: .25, y: .5, width: .5, height: .125 };
  const crop = { x: .125, y: .125, width: .625, height: .625 };
  const measure = width => ({ width: .2, height: width < .35 ? .4 : .2 });
  const narrow = resizeTextBox(box, -.4, 0, crop, measure);
  assert.ok(narrow.width >= .35 && narrow.width < .351);
  assert.equal(resizeTextBox(box, 1, 1, crop, measure).height, .25);
  assert.equal(resizeTextBox(box, 0, 0, crop, () => ({ width: .6, height: .1 })), null);
});
