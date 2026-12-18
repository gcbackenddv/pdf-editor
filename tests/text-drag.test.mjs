import assert from "node:assert/strict";
import test from "node:test";
import { textBoxPosition, textDragScroll } from "../frontend/text-drag.js";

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
