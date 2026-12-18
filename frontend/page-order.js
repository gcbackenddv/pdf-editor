// IDs stay attached to page content. Insert at the target's original index
// so a downward move lands after it and an upward move lands before it.
export function reorderedPages(order, source, target) {
  const from = order.indexOf(source);
  const to = order.indexOf(target);
  if (from < 0 || to < 0 || from === to) return order;
  const next = order.slice();
  next.splice(from, 1);
  next.splice(to, 0, source);
  return next;
}

export function setupPageDrag(list, movePage) {
  let drag = null;

  function start(event, point, touch) {
    const card = event.target.closest(".thumb-card");
    if (drag || !card || event.target.closest("button") || list.children.length < 2) return;
    const { clientX: x, clientY: y } = point;
    drag = { card, x, y, startX: x, startY: y, pointer: point.pointerId };
    if (touch) {
      // A quick swipe still scrolls the list. The page number doubles as a grip.
      if (event.target.closest(".thumb-actions span")) lift();
      else drag.timer = setTimeout(lift, 300);
    }
  }

  function lift() {
    const { card } = drag;
    const image = card.querySelector("canvas");
    const preview = document.createElement("canvas");
    preview.className = "page-drag-preview";
    preview.width = image.width;
    preview.height = image.height;
    preview.getContext("2d").drawImage(image, 0, 0);
    const marker = document.createElement("div");
    marker.className = "page-drop-marker";
    document.body.append(preview, marker);
    card.classList.add("drag-origin");
    list.classList.add("reordering");
    Object.assign(drag, { preview, marker });
    paint();
  }

  // Locate the insertion gap without scanning every page on each frame.
  function destination(y, bounds) {
    const cards = list.children;
    const origin = drag.card.getBoundingClientRect().top;
    let low = 0, high = cards.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const rect = cards[mid].querySelector("canvas").getBoundingClientRect();
      // Dropping near a card's center takes that card's position in either direction.
      const below = rect.top > origin;
      if (y > rect.top + rect.height * (below ? 0.45 : 0.55)) low = mid + 1;
      else high = mid;
    }
    const before = cards[low - 1], after = cards[low];
    if (before === drag.card || after === drag.card) return null;
    const top = before?.getBoundingClientRect().bottom ?? bounds.top;
    const bottom = after?.getBoundingClientRect().top ?? bounds.bottom;
    const line = before && after ? (top + bottom) / 2 : before ? top + 4 : bottom - 4;
    drag.marker.style.top = Math.max(bounds.top, Math.min(bounds.bottom - 3, line - 1.5)) + "px";
    return before && origin < top ? before : after;
  }

  function paint() {
    const { x, y, card, preview, marker } = drag;
    const bounds = list.getBoundingClientRect();
    if (!card.isConnected || !bounds.height) return cancel();
    preview.style.transform = `translate(${x + 15}px, ${y}px) translateY(-50%) rotate(3deg)`;
    const inside = x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
    drag.target = inside ? destination(y, bounds) : null;
    marker.hidden = !drag.target;
    marker.style.left = bounds.left + 6 + "px";
    marker.style.width = bounds.width - 12 + "px";

    const edge = Math.min(50, bounds.height / 4);
    const speed = Math.max(0, y - bounds.bottom + edge) - Math.max(0, bounds.top + edge - y);
    if (inside && speed && !drag.frame && Math.abs(y - drag.startY) >= 7) {
      drag.frame = requestAnimationFrame(() => {
        drag.frame = null;
        const old = list.scrollTop;
        list.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) / 4);
        if (old !== list.scrollTop) paint();
      });
    }
  }

  function cancel() {
    if (!drag) return;
    clearTimeout(drag.timer);
    cancelAnimationFrame(drag.frame);
    drag.card.classList.remove("drag-origin");
    list.classList.remove("reordering");
    drag.preview?.remove();
    drag.marker?.remove();
    drag = null;
  }

  function move(point) {
    drag.x = point.clientX;
    drag.y = point.clientY;
    if (drag.preview) return paint();
    if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 7) return;
    if (drag.pointer == null) return cancel();
    list.setPointerCapture(drag.pointer);
    lift();
  }

  function drop(point) {
    if (drag.preview) move(point);
    if (!drag) return;
    const { card, target } = drag;
    cancel();
    if (target) movePage(Number(card.dataset.page), Number(target.dataset.page));
  }

  list.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch" && event.isPrimary && event.button === 0) {
      start(event, event, false);
    }
  });
  window.addEventListener("pointermove", event => {
    if (drag?.pointer === event.pointerId) move(event);
  });
  window.addEventListener("pointerup", event => {
    if (drag?.pointer === event.pointerId) drop(event);
  });
  for (const name of ["pointercancel", "lostpointercapture"]) {
    list.addEventListener(name, event => {
      if (drag?.pointer === event.pointerId) cancel();
    });
  }
  list.addEventListener("scroll", () => {
    if (drag?.preview) paint();
  }, { passive: true });
  list.addEventListener("touchstart", event => {
    if (event.touches.length !== 1) return cancel();
    start(event, event.touches[0], true);
  }, { passive: true });
  list.addEventListener("touchmove", event => {
    if (!drag || drag.pointer != null) return;
    if (drag.preview) event.preventDefault();
    move(event.touches[0]);
  }, { passive: false });
  list.addEventListener("touchend", event => {
    if (!drag || drag.pointer != null) return;
    if (drag.preview) event.preventDefault();
    drop(event.changedTouches[0]);
  });
  list.addEventListener("touchcancel", cancel);
  list.addEventListener("contextmenu", event => {
    if (drag?.preview) event.preventDefault();
  });
  window.addEventListener("blur", cancel);
  window.addEventListener("keydown", event => {
    if (drag && event.key === "Escape") {
      event.stopImmediatePropagation();
      cancel();
    }
  }, true);
  return cancel;
}
