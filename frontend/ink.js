// Estimate the paper from the perimeter, then follow gradual lighting changes
// across a photographed page. A local estimate must stay close to the border
// color so a solid stamp or a thick pen stroke cannot become the background.
function median(values) {
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

function contrast(data, i, rgb) {
  return Math.max(Math.abs(data[i] - rgb[0]), Math.abs(data[i + 1] - rgb[1]),
    Math.abs(data[i + 2] - rgb[2]));
}

function paperColor({data, width, height}) {
  const samples = [];
  function sample(x, y) {
    const i = (y * width + x) * 4;
    if (data[i + 3] >= 240) samples.push(i);
  }
  for (let x = 0; x < width; x++) {
    sample(x, 0);
    sample(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    sample(0, y);
    sample(width - 1, y);
  }
  // Leave existing transparent cutouts alone.
  if (samples.length < width + height) return null;
  const color = [0, 1, 2].map(c => median(samples.map(i => data[i + c])));
  const spread = median(samples.map(i => contrast(data, i, color)));
  if (spread > 45) return null;
  return {color, tolerance: Math.min(75, 18 + spread * 3)};
}

// Returns true only when the edited pixels should replace the source canvas.
export function removePaper(image) {
  const paper = paperColor(image);
  if (!paper) return false;
  const {width, height, data} = image;
  const step = Math.max(24, Math.ceil(Math.max(width, height) / 20));
  const cols = Math.ceil(width / step);
  const rows = Math.ceil(height / step);
  const grid = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const channels = [[], [], []];
      const bottom = Math.min((row + 1) * step, height);
      const right = Math.min((col + 1) * step, width);
      for (let y = row * step; y < bottom; y += 3) {
        for (let x = col * step; x < right; x += 3) {
          const i = (y * width + x) * 4;
          if (data[i + 3] < 240 || contrast(data, i, paper.color) > paper.tolerance) continue;
          for (let c = 0; c < 3; c++) channels[c].push(data[i + c]);
        }
      }
      grid.push(channels[0].length ? channels.map(median) : paper.color);
    }
  }

  let ink = 0;
  const bg = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    const v = Math.max(0, y / step - 0.5);
    const top = Math.floor(v) * cols;
    const bottom = Math.min(top + cols, (rows - 1) * cols);
    const dy = v - Math.floor(v);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!data[i + 3]) continue;
      const u = Math.max(0, x / step - 0.5);
      const left = Math.floor(u);
      const right = Math.min(left + 1, cols - 1);
      const dx = u - left;
      for (let c = 0; c < 3; c++) {
        const a = grid[top + left][c] * (1 - dx) + grid[top + right][c] * dx;
        const b = grid[bottom + left][c] * (1 - dx) + grid[bottom + right][c] * dx;
        bg[c] = a * (1 - dy) + b * dy;
      }

      const distance = contrast(data, i, bg);
      if (distance <= 12) {
        data[i + 3] = 0;
        continue;
      }
      // Fade noisy edges and undo the paper tint on partially covered pixels.
      if (distance < 140) {
        const alpha = (distance - 12) / 128;
        data[i + 3] *= alpha;
        for (let c = 0; c < 3; c++) data[i + c] = bg[c] + (data[i + c] - bg[c]) / alpha;
      }
      if (data[i + 3] > 32) ink++;
    }
  }
  return ink > 0;
}
