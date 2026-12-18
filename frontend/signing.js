const fonts = ['Allura', 'Alex Brush', 'Great Vibes', 'Sacramento', 'Dancing Script', 'Caveat'];

function fontFamily(mode, index) {
  return mode === 'date' ? '"Trebuchet MS", sans-serif' : `"${fonts[index]}", cursive`;
}

const inks = ['#000000', '#ffffff', '#bdbdbd', '#ff1515', '#a3ce35', '#2196f3', '#df41ed', '#ff9900'];

export function setupSigning(onPlace, showImageCrop, images) {
  const dialog = document.querySelector('#signature-modal');
  const el = id => dialog.querySelector('#' + id);
  const pad = el('signature-pad');
  const entry = el('sig-entry');
  const size = el('sig-size');
  const pen = el('sig-width');
  const preview = el('sig-preview');
  const done = el('sig-use-btn');
  const picker = el('sig-color');
  const hex = el('sig-hex');
  const styles = {
    type: { text: '', size: 24, weight: 400, color: inks[0], font: 0 },
    date: { text: '', size: 10, weight: 400, color: inks[0], font: 4 },
  };
  let mode = 'draw';
  let drawColor = inks[0];
  let imported = null;
  let editingItem = null;
  const cropButton = el('sig-crop');
  const removeBackground = el('sig-remove-background');
  const photoPreview = el('sig-photo');

  // Work on a draft so Back never changes an already placed signature or stamp.
  const controls = el('sig-adjustments');
  const transform = document.querySelector('#image-options .image-transform').cloneNode(true);
  const slider = document.querySelector('#image-options .inspector-sliders').cloneNode(true);
  const opacity = slider.querySelector('input');
  opacity.id = 'sig-opacity';
  slider.querySelector('output').setAttribute('for', opacity.id);
  for (const button of transform.querySelectorAll('button')) {
    button.dataset.adjust = button.dataset.image;
    delete button.dataset.image;
  }
  controls.append(transform, slider);
  let adjustments;
  transform.onclick = event => {
    const action = event.target.closest('button')?.dataset.adjust;
    if (!action || !imported) return;
    Object.assign(adjustments, images.transformPatch(adjustments, action));
    renderImport();
  };
  opacity.oninput = () => {
    adjustments.opacity = Number(opacity.value) / 100;
    images.syncTransforms(controls, adjustments);
    photoPreview.style.opacity = adjustments.opacity;
  };

  function resetImport() {
    controls.hidden = true;
    imported = null;
    cropButton.hidden = true;
    photoPreview.hidden = true;
    photoPreview.removeAttribute('src');
    el('sig-background').hidden = true;
    el('sig-error').textContent = '';
  }

  let fileVersion = 0;
  let pointer = null;
  let strokes = [];

  function choice(container, group, value, label, accessibleName, update) {
    const wrapper = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = group;
    input.value = value;
    input.setAttribute('aria-label', accessibleName);
    input.addEventListener('change', () => update(value));
    const span = document.createElement('span');
    span.textContent = label;
    wrapper.append(input, span);
    container.append(wrapper);
    return span;
  }

  fonts.forEach((name, index) => {
    const span = choice(el('sig-fonts'), 'signature-font', index, 'Your Name', name, value => {
      styles.type.font = value;
      refresh();
    });
    span.style.fontFamily = fontFamily('type', index);
    span.title = name;
  });
  for (const weight of [300, 400, 600, 800]) {
    const span = choice(dialog.querySelector('.sig-weights'), 'signature-weight', weight, 'Aa', 'Weight ' + weight, value => {
      styles[mode].weight = value;
      refresh();
    });
    span.style.fontWeight = weight;
  }
  function setInk(value) {
    if (mode === 'draw') {
      drawColor = value;
      for (const stroke of strokes) stroke.color = value;
      paintPad();
    } else if (styles[mode]) {
      styles[mode].color = value;
    }
    refresh();
  }

  for (const color of inks) {
    const span = choice(dialog.querySelector('.sig-colors'), 'signature-ink', color, '', color, setInk);
    span.style.backgroundColor = color;
  }
  picker.oninput = () => setInk(picker.value);
  hex.onfocus = () => hex.select();
  hex.oninput = () => {
    const value = hex.value.replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(value)) setInk('#' + value.toLowerCase());
  };
  hex.onblur = () => { hex.value = picker.value.toUpperCase(); };

  function refresh() {
    const textStyle = styles[mode];
    done.disabled = mode === 'draw' ? !strokes.length : textStyle ? !textStyle.text.trim() : !imported;
    if (textStyle) {
      const family = fontFamily(mode, textStyle.font);
      Object.assign(preview.style, {fontFamily: family, fontWeight: textStyle.weight,
        fontSize: textStyle.size + 'pt', color: textStyle.color});
      preview.textContent = textStyle.text;
      size.nextElementSibling.value = textStyle.size + ' pt';
      el('sig-fonts').querySelectorAll('span').forEach(span => { span.textContent = textStyle.text || 'Your Name'; });
      dialog.querySelector(`[name="signature-weight"][value="${textStyle.weight}"]`).checked = true;
      dialog.querySelector(`[name="signature-font"][value="${textStyle.font}"]`).checked = true;
    }
    const ink = textStyle?.color || drawColor;
    for (const preset of dialog.querySelectorAll('[name="signature-ink"]')) {
      preset.checked = preset.value === ink;
    }
    picker.value = ink;
    hex.value = ink.toUpperCase();
    hex.style.setProperty('--ink', ink);
  }

  function switchMode(next) {
    fileVersion++;
    pointer = null;
    mode = next;
    const importing = mode === 'import' || mode === 'stamp';
    const textStyle = styles[mode];
    dialog.dataset.mode = mode;
    el('sig-font-error').hidden = true;
    el('sig-title').textContent = mode === 'stamp' ? 'Import stamp' : mode === 'date' ? 'Date' : importing ? 'Import signature' : 'Draw Signature';
    el('sig-tabs').hidden = mode === 'stamp' || mode === 'date';
    for (const button of el('sig-tabs').children) button.setAttribute('aria-pressed', button.dataset.mode === mode);
    el('sig-drawing').hidden = mode !== 'draw';
    el('sig-clear').hidden = mode !== 'draw';
    el('sig-import').hidden = !importing;
    el('sig-import-title').hidden = mode === 'stamp';
    el('sig-typing').hidden = !textStyle;
    el('sig-colors').hidden = importing;
    el('sig-fonts').hidden = mode !== 'type';
    el('sig-entry-label').textContent = mode === 'date' ? 'Date' : 'Enter your name';
    el('sig-error').textContent = '';
    if (textStyle) {
      entry.value = textStyle.text;
      size.value = textStyle.size;
    }
    refresh();
    if (mode === 'draw' && dialog.open) paintPad();
  }

  function paintPad() {
    if (!dialog.open || mode !== 'draw') return;
    const w = Math.max(1, pad.clientWidth), h = Math.max(1, pad.clientHeight);
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const width = Math.round(w * dpr), height = Math.round(h * dpr);
    if (pad.width !== width || pad.height !== height) { pad.width = width; pad.height = height; }
    const ctx = pad.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (const stroke of strokes) {
      const [first, ...rest] = stroke.points;
      ctx.fillStyle = ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.width;
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath();
      if (!rest.length) {
        ctx.arc(first.x * w, first.y * h, stroke.width / 2, 0, 2 * Math.PI);
        ctx.fill();
      } else {
        ctx.moveTo(first.x * w, first.y * h);
        for (const p of rest) ctx.lineTo(p.x * w, p.y * h);
        ctx.stroke();
      }
    }
  }
  new ResizeObserver(paintPad).observe(pad);

  function point(e) {
    const r = pad.getBoundingClientRect();
    return {x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height};
  }
  pad.onpointerdown = event => {
    if (pointer !== null || event.button !== 0) return;
    pointer = event.pointerId;
    pad.setPointerCapture(pointer);
    strokes.push({color: drawColor, width: Number(pen.value), points: [point(event)]});
    paintPad();
    refresh();
  };
  function extend(event) {
    if (event.pointerId !== pointer) return;
    const samples = event.getCoalescedEvents?.() || [];
    const points = strokes.at(-1).points;
    for (const sample of [...samples, event]) {
      const next = point(sample);
      const last = points.at(-1);
      if (next.x !== last.x || next.y !== last.y) points.push(next);
    }
    paintPad();
  }
  pad.onpointermove = extend;
  pad.onpointerup = extend;
  pad.onlostpointercapture = () => { pointer = null; };
  el('sig-clear').onclick = () => { strokes.length = 0; paintPad(); refresh(); };
  pen.oninput = () => {
    pen.nextElementSibling.value = pen.value;
    for (const stroke of strokes) stroke.width = Number(pen.value);
    paintPad();
  };

  function croppedDrawing() {
    // Trim the transparent margins so the placed box follows the ink.
    const pixels = pad.getContext('2d').getImageData(0, 0, pad.width, pad.height).data;
    let left = pad.width, top = pad.height, right = -1, bottom = -1;
    for (let y = 0; y < pad.height; y++) {
      for (let x = 0; x < pad.width; x++) {
        if (!pixels[(y * pad.width + x) * 4 + 3]) continue;
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
    }
    if (right < left) return null;
    const result = document.createElement('canvas');
    result.width = right - left + 1; result.height = bottom - top + 1;
    result.getContext('2d').drawImage(pad, -left, -top);
    return result;
  }

  function typedMark(style) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const family = fontFamily(mode, style.font);
    const font = `${style.weight} ${style.size}px ${family}`;
    ctx.font = font;
    const text = style.text.trim();
    const metrics = ctx.measureText(text);
    const left = Math.max(0, metrics.actualBoundingBoxLeft);
    const ascent = Math.max(1, metrics.actualBoundingBoxAscent);
    const widthPt = Math.ceil(left + Math.max(metrics.width, metrics.actualBoundingBoxRight) + 4);
    const scale = Math.min(4, 4096 / widthPt);
    canvas.width = Math.ceil(widthPt * scale);
    canvas.height = Math.ceil((ascent + Math.max(1, metrics.actualBoundingBoxDescent) + 4) * scale);
    ctx.scale(scale, scale);
    ctx.font = font;
    ctx.fillStyle = style.color;
    ctx.fillText(text, left + 2, ascent + 2);
    return {canvas, widthPt};
  }

  function importSource() {
    return removeBackground.checked && imported.transparent ? imported.transparent : imported.original;
  }

  function renderImport() {
    controls.hidden = false;
    images.syncTransforms(controls, adjustments);
    const canvas = images.renderImage(importSource(), {
      ...adjustments, crop: imported.crop, rotation: editingItem?.rotation, opacity: 1,
    });
    photoPreview.style.opacity = adjustments.opacity;
    photoPreview.src = canvas.toDataURL('image/png');
    photoPreview.hidden = false;
    cropButton.hidden = false;
  }

  cropButton.onclick = () => {
    const source = imported;
    showImageCrop(importSource(), source.crop, crop => {
      if (!dialog.open || source !== imported) return;
      source.crop = crop;
      renderImport();
    });
  };
  removeBackground.onchange = renderImport;

  function showImport(source, remove = true) {
    imported = source;
    el('sig-background').hidden = !source.transparent;
    removeBackground.checked = !!source.transparent && remove;
    renderImport();
    refresh();
  }

  async function loadImport(file) {
    const version = ++fileVersion;
    const url = URL.createObjectURL(file);
    resetImport();
    refresh();
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      if (version !== fileVersion || !dialog.open) return;
      const scale = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
      const original = document.createElement('canvas');
      original.width = Math.max(1, Math.round(img.naturalWidth * scale));
      original.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = original.getContext('2d');
      ctx.drawImage(img, 0, 0, original.width, original.height);
      showImport({original, transparent: images.cutoutImage(original)});
    } catch {
      if (version === fileVersion) el('sig-error').textContent = 'Could not open this image. Try a PNG or JPEG.';
    } finally {
      URL.revokeObjectURL(url);
      refresh();
    }
  }

  for (const input of [el('sig-gallery'), el('sig-camera')]) {
    input.onchange = () => {
      const file = input.files[0];
      input.value = '';
      if (file) loadImport(file);
    };
  }
  size.oninput = () => { styles[mode].size = Number(size.value); refresh(); };
  entry.oninput = () => { styles[mode].text = entry.value; refresh(); };
  el('sig-tabs').onclick = event => {
    if (event.target.dataset.mode) switchMode(event.target.dataset.mode);
  };
  el('sig-back').onclick = () => dialog.close();
  dialog.onclose = () => { fileVersion++; pointer = null; resetImport(); };
  done.onclick = async () => {
    const error = el('sig-font-error');
    error.hidden = true;
    if (mode === 'type') {
      const selected = styles.type.font;
      const session = fileVersion;
      const descriptor = `${styles.type.weight} 24px "${fonts[selected]}"`;
      if (!document.fonts.check(descriptor)) {
        done.disabled = true;
        try {
          await document.fonts.load(descriptor);
        } catch {
          error.hidden = false;
          refresh();
          return;
        }
        if (!dialog.open || session !== fileVersion || styles.type.font !== selected) return;
        refresh();
        if (done.disabled) return;
      }
    }
    const settings = {mode};
    let source, widthPt, backgroundSource;
    let crop = editingItem?.signMark.mode === mode ? editingItem.crop : null;
    if (styles[mode]) {
      const mark = typedMark(styles[mode]);
      settings.style = {...styles[mode]};
      widthPt = mark.widthPt;
      source = images.storeImage(mark.canvas);
    } else if (mode === 'draw') {
      const canvas = croppedDrawing();
      if (!canvas) return;
      Object.assign(settings, {strokes: structuredClone(strokes), ink: drawColor, penWidth: pen.value});
      source = images.storeImage(canvas);
    } else if (imported) {
      source = imported.key || images.storeImage(imported.original, imported.transparent);
      crop = imported.crop;
      ({source, backgroundSource} = images.imageSource(source, removeBackground.checked));
    } else return;
    const name = mode === 'date' ? 'date' : mode === 'stamp' ? 'stamp' : 'signature';
    const mark = {source, backgroundSource, crop, name, settings, widthPt};
    if (mode === 'import' || mode === 'stamp') mark.adjustments = adjustments;
    mark.aspect = images.aspect(mark);
    dialog.close();
    onPlace(mark, editingItem?.id);
  };
  return {
    reset() {
      fileVersion++;
      editingItem = null;
      resetImport();
    },
    open(tool, item = null) {
      editingItem = item;
      adjustments = {
        angle: item?.angle || 0, opacity: item?.opacity ?? 1,
        flipX: !!item?.flipX, flipY: !!item?.flipY,
        freeResize: !!item?.freeResize, positionLocked: !!item?.positionLocked,
      };
      const saved = item?.signMark;
      const next = saved?.mode || (tool === 'sign' ? 'draw' : tool);
      resetImport();
      if (saved?.style) styles[next] = {...saved.style};
      if (saved?.mode === 'draw') {
        strokes = structuredClone(saved.strokes);
        drawColor = saved.ink;
        pen.value = saved.penWidth;
        pen.nextElementSibling.value = pen.value;
      }
      if (next === 'date' && !styles.date.text) styles.date.text = new Date().toLocaleDateString('en-GB');
      switchMode(next);
      dialog.showModal();
      if (saved && (next === 'import' || next === 'stamp')) {
        showImport({...images.getSources(item), crop: item.crop}, !!item.backgroundSource);
      }
      if (mode === 'draw') paintPad();
    },
  };
}
