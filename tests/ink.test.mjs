import assert from 'node:assert/strict';
import test from 'node:test';
import { removePaper } from '../frontend/ink.js';

function sample(background) {
  const width = 160, height = 100;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(background(x, y), (y * width + x) * 4);
  }
  return {width, height, data};
}

test('removes paper inside a closed stamp and preserves colored ink', () => {
  const stamp = sample((x, y) => {
    const radius = Math.hypot(x - 80, y - 50);
    return radius > 32 && radius < 38 ? [190, 18, 41, 255] : [250, 247, 239, 255];
  });
  assert.equal(removePaper(stamp), true);
  assert.equal(stamp.data[3], 0);
  assert.equal(stamp.data[(50 * 160 + 80) * 4 + 3], 0);
  const edge = (50 * 160 + 115) * 4;
  assert.deepEqual([...stamp.data.slice(edge, edge + 4)], [190, 18, 41, 255]);
});

test('separates blue ink from uneven lighting and preserves partial alpha', () => {
  const photo = sample((x, y) => {
    const light = 190 + Math.round(x * .35) + (y % 4);
    return y === 50 ? [10, 48, 180, 170] : [light, light, light, 255];
  });
  assert.equal(removePaper(photo), true);
  for (let i = 0; i < photo.width * photo.height; i++) {
    assert.equal(photo.data[4 * i + 3], Math.floor(i / photo.width) === 50 ? 170 : 0);
  }
});

test('leaves a transparent image intact and declines an empty result', () => {
  const png = sample((x, y) => y === 50 ? [40, 30, 80, 255] : [0, 0, 0, 0]);
  const before = png.data.slice();
  assert.equal(removePaper(png), false);
  assert.deepEqual(png.data, before);
  assert.equal(removePaper(sample(() => [255, 255, 255, 255])), false);
});
