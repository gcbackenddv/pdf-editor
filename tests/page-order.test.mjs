import assert from "node:assert/strict";
import test from "node:test";
import { reorderedPages } from "../frontend/page-order.js";

test("moving across several pages preserves the order of all other pages", () => {
  const original = [0, 1, 2, 3, 4];
  const moved = reorderedPages(original, 0, 3);
  assert.deepEqual(moved, [1, 2, 3, 0, 4]);
  assert.deepEqual(reorderedPages(moved, 0, 1), original);
  assert.deepEqual(original, [0, 1, 2, 3, 4]);
});

test("moves use page IDs even with deleted, duplicated and blank pages", () => {
  const order = [3, 7, 1, 6, 2, 0];
  const visible = pages => pages.filter(page => page !== 1 && page !== 2);
  const moved = reorderedPages(order, 7, 0);
  assert.deepEqual(visible(moved), [3, 6, 0, 7]);
  assert.deepEqual(visible(reorderedPages(moved, 6, 3)), [6, 3, 0, 7]);
  assert.equal(moved.length, order.length);
});

test("a drop on the same page or a missing target produces no history change", () => {
  const order = [2, 1, 0];
  assert.equal(reorderedPages(order, 1, 1), order);
  assert.equal(reorderedPages(order, 9, 0), order);
  assert.equal(reorderedPages(order, 2, undefined), order);
});
