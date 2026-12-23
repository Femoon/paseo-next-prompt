// Web-only adapter. The public Composer API has no inline decoration slot.
const selector = "textarea[data-composer-input]";

/** @param {Element} root @returns {HTMLTextAreaElement[]} */
function visibleComposers(root) {
  const inputs = [];
  for (const node of root.querySelectorAll(selector)) {
    if (node instanceof HTMLTextAreaElement && node.getClientRects().length > 0) inputs.push(node);
  }
  return inputs;
}

/**
 * The composer and chat footer share a column. Walk up from the footer anchor to the
 * closest column holding one visible composer; split panes keep one composer per column.
 * This does not depend on the optional outline rail marker or older pane test IDs.
 * @param {unknown} anchor
 */
function composerColumn(anchor) {
  if (typeof HTMLElement === "undefined" || !(anchor instanceof HTMLElement)) return;
  for (let node = anchor.parentElement; node; node = node.parentElement) {
    if (node === document.body || node === document.documentElement) return;
    const inputs = visibleComposers(node);
    if (inputs.length === 1) return { rail: node, box: inputs[0] };
    if (inputs.length > 1) return;
  }
}

/**
 * @param {unknown} anchor
 */
export function findComposer(anchor) {
  const found = composerColumn(anchor);
  if (!found) return;
  const { rail, box } = found;
  if (box.value || box.disabled || box.readOnly) return;
  const frame = box.offsetParent;
  if (!(frame instanceof HTMLElement) || frame === document.body || frame === document.documentElement) return;
  return { rail, box, frame };
}

/**
 * @param {unknown} anchor
 * @param {string[]} choices
 * @param {{accept: (rank: number, expected: string) => boolean, dismiss: (rank: number) => void, shown: () => void, cycle: (rank: number) => void,
 * index: number, colors: {foreground: string, foregroundMuted: string, surface2: string}, all: string, hint: string}} actions
 */
export function mountGhost(anchor, choices, actions) {
  const editor = findComposer(anchor);
  if (!editor || !(anchor instanceof HTMLElement)) return;
  return decorate(anchor, editor.rail, editor.box, editor.frame, choices, actions);
}

/**
 * @param {HTMLElement} anchor
 * @param {Element} rail
 * @param {HTMLTextAreaElement} box
 * @param {HTMLElement} frame
 * @param {string[]} choices
 * @param {Parameters<typeof mountGhost>[2]} actions
 */
function decorate(anchor, rail, box, frame, choices, actions) {
  const original = { placeholder: box.placeholder, minHeight: box.style.minHeight };
  const style = getComputedStyle(box);
  const mobile = matchMedia("(pointer: coarse)").matches;
  const row = document.createElement("div");
  row.dataset.paseoPrediction = "";
  Object.assign(row.style, {
    position: "absolute", pointerEvents: "auto", cursor: "text", userSelect: "none", zIndex: "1",
    overflowWrap: "anywhere", whiteSpace: "pre-wrap", font: style.font,
    lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
    color: actions.colors.foreground,
  });
  row.addEventListener("pointerdown", event => {
    event.stopPropagation();
    event.preventDefault();
  });
  row.addEventListener("click", event => {
    event.stopPropagation();
    box.focus({ preventScroll: true });
  });
  const queue = predictionQueue(row, choices, actions, choose, mobile, box);
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  status.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)";
  frame.append(status);
  const opacity = box.style.opacity;
  let collapseTimer = 0;
  let accepted = "";
  /** @type {number | undefined} */
  let pending;
  let shown = false;
  let blurred = false;
  let composing = false;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const observer = new ResizeObserver(position);
  const visibility = new MutationObserver(() => {
    if (!current()) dismiss();
  });
  function current() {
    return !controller.signal.aborted && anchor.isConnected && rail.contains(box) &&
      rail.getAttribute("data-chat-rail-active") !== "false" &&
      box.offsetParent === frame && !box.disabled && !box.readOnly;
  }
  function hide() {
    pending = undefined;
    status.textContent = "";
    if (!row.isConnected) return;
    clearTimeout(collapseTimer);
    box.style.opacity = opacity;
    queue.reset();
    row.remove();
    if (!box.placeholder) box.placeholder = original.placeholder;
    box.style.minHeight = original.minHeight;
  }
  function reveal() {
    if (row.isConnected) return;
    frame.append(row);
    box.placeholder = "";
    position();
  }
  function sync() {
    if (!current() || composing) return;
    if (accepted && box.value === accepted) {
      if (pending !== undefined) choose(pending);
      return;
    }
    accepted = "";
    if (box.value) return hide();
    reveal();
    if (pending !== undefined) choose(pending);
    else status.textContent = choices.join(" · ") + ". " + actions.hint;
  }
  function reportShown() {
    if (shown || document.hidden || !row.isConnected || !current() || !row.getClientRects().length) return;
    shown = true;
    actions.shown();
  }
  document.addEventListener("visibilitychange", reportShown, { signal: controller.signal });
  function position() {
    if (!row.isConnected) return;
    if (!current()) return dismiss();
    const left = parseFloat(style.paddingLeft);
    const top = parseFloat(style.paddingTop);
    row.style.left = box.offsetLeft + box.clientLeft + left + "px";
    row.style.top = box.offsetTop + box.clientTop + top + "px";
    row.style.width = box.clientWidth - left - parseFloat(style.paddingRight) + "px";
    queue.layout();
    box.style.minHeight = Math.max(parseFloat(original.minHeight) || 0,
      row.offsetHeight + top + parseFloat(style.paddingBottom)) + "px";
    reportShown();
  }
  function remove() {
    if (controller.signal.aborted) return;
    controller.abort();
    observer.disconnect();
    visibility.disconnect();
    status.remove();
    hide();
  }
  function dismiss() {
    remove();
    actions.dismiss(queue.index());
  }
  /** @param {number} distance */
  function choose(distance) {
    if (composing || !current() || box.value !== accepted) return;
    const count = choices.length;
    const index = ((queue.index() + distance) % count + count) % count;
    if (!actions.accept(index, accepted)) {
      pending = distance;
      return;
    }
    pending = undefined;
    accepted = choices[index];
    if (count === 1) return hide();
    reveal();
    box.style.opacity = "0";
    if (distance) queue.advance(distance);
    queue.confirm();
    status.textContent = (index + 1) + "/" + count + " " + accepted;
    clearTimeout(collapseTimer);
    collapseTimer = window.setTimeout(hide, 1200);
  }
  function edit() {
    accepted = "";
    hide();
  }
  box.addEventListener("compositionstart", () => {
    composing = true;
    edit();
  }, options);
  box.addEventListener("compositionend", () => {
    composing = false;
    sync();
  }, options);
  box.addEventListener("input", () => {
    edit();
    sync();
  }, options);
  box.addEventListener("pointerdown", () => {
    if (accepted) edit();
  }, options);
  box.addEventListener("blur", () => {
    pending = undefined;
    blurred = true;
    if (accepted) hide();
  }, options);
  // Paseo may consume Escape and blur the editor before keyup.
  window.addEventListener("keyup", event => {
    const fromEditor = event.target === box || (blurred && event.target === document.body);
    if (event.key === "Escape" && fromEditor && !event.isComposing && !composing &&
        (row.isConnected || accepted)) dismiss();
    blurred = false;
  }, options);
  window.addEventListener("keydown", event => {
    blurred = false;
    if (event.target !== box || composing || event.isComposing || event.keyCode === 229 ||
        event.defaultPrevented || !current() || box.value !== accepted) return;
    if (!accepted && !row.isConnected) return;
    const key = event.key;
    if (accepted && (key === "ArrowLeft" || key === "Home" || key === "End" ||
        box.selectionStart !== box.selectionEnd || box.selectionEnd !== box.value.length)) {
      edit();
      return;
    }
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
      if (accepted && key.startsWith("Arrow")) edit();
      return;
    }
    const direction = key === "ArrowUp" || key === "ArrowDown";
    if (key !== "Escape" && key !== "Tab" && key !== "ArrowRight" && !(accepted && direction)) return;
    if (accepted && choices.length === 1) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (key === "Escape") dismiss();
    else if (!accepted && pending === undefined) choose(0);
    else choose((pending ?? 0) + (key === "ArrowUp" ? -1 : 1));
  }, options);
  box.addEventListener("beforeinput", event => {
    if (mobile && !accepted && row.isConnected && event.cancelable && !event.isComposing &&
        event.inputType === "insertText" && event.data === " ") {
      event.preventDefault();
      choose(0);
    } else if (accepted) edit();
  }, options);
  visibility.observe(rail, { attributes: true, attributeFilter: ["data-chat-rail-active"] });
  observer.observe(box);
  observer.observe(row);
  sync();
  return { remove, sync };
}

/** @param {number} value */
function smooth(value) {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

/**
 * @param {HTMLElement} row
 * @param {string[]} choices
 * @param {Parameters<typeof mountGhost>[2]} actions
 * @param {(distance: number) => void} choose
 * @param {boolean} mobile
 * @param {HTMLTextAreaElement} box
 */
function predictionQueue(row, choices, actions, choose, mobile, box) {
  const count = choices.length;
  const multiple = count > 1;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const track = document.createElement("div");
  const controls = document.createElement("div");
  const styles = document.createElement("style");
  styles.textContent = `
    [data-paseo-prediction] button[title] > span { pointer-events: var(--prediction-hit, auto); }
    @media (hover: hover) {
      [data-paseo-prediction] button:has(> span:hover) { opacity: 1 !important; }
    }
  `;
  row.append(track, controls, styles);
  Object.assign(row.style, { display: "flex", gap: "8px", alignItems: "flex-start" });
  Object.assign(track.style, { flex: "1", minWidth: "0", position: "relative", overflow: "hidden" });
  Object.assign(controls.style, { display: "flex", gap: "4px", color: actions.colors.foregroundMuted });

  /** @param {string} text @param {(event: MouseEvent) => void} click */
  function button(text, click) {
    const el = document.createElement("button");
    el.type = "button";
    el.tabIndex = -1;
    el.textContent = text;
    el.style.cssText = "font:inherit;letter-spacing:inherit;color:inherit;background:none;border:0;" +
      "padding:0;cursor:pointer;pointer-events:auto;text-align:left;white-space:inherit;overflow-wrap:anywhere";
    el.addEventListener("click", event => {
      event.stopPropagation();
      box.focus({ preventScroll: true });
      click(event);
    });
    return el;
  }

  /** @param {string} text @param {(event: MouseEvent) => void} click */
  function control(text, click) {
    const el = button(text, click);
    el.style.cssText += ";padding:2px 6px;border:1px solid currentColor;border-radius:7px;" +
      "font-size:12px;line-height:17px;white-space:nowrap;font-variant-numeric:tabular-nums";
    controls.append(el);
    return el;
  }

  /** @param {number} value */
  const wrap = value => (value % count + count) % count;
  let target = actions.index;
  let position = target;
  let animation = 0;
  let expanded = false;
  let currentOpacity = .74;
  /** @type {{start: number, distance: number}[]} */
  const steps = [];
  const items = choices.map((text, index) => {
    const item = button(text, () => {
      const distance = (index - wrap(target) + count) % count;
      choose(distance);
    });
    item.title = text;
    item.style.cssText += ";display:block;position:absolute;top:0;left:0;pointer-events:none";
    const label = document.createElement("span");
    label.textContent = text;
    item.replaceChildren(label);
    track.append(item);
    return item;
  });
  const guides = choices.slice(1).map(() => {
    const line = document.createElement("div");
    line.style.cssText = "position:absolute;left:5px;width:13px;border:solid currentColor;" +
      "border-width:0 0 1px 1px;border-bottom-left-radius:4px;opacity:.48";
    track.append(line);
    return line;
  });
  const key = control(mobile ? "Space" : "Tab / →", () => choose(box.value && multiple ? 1 : 0));
  key.title = actions.hint;
  const counter = multiple ? control("", () => choose(1)) : null;
  if (counter) counter.title = actions.hint;
  const all = multiple ? control(actions.all, () => {
    const open = !expanded;
    reset();
    expanded = open;
    if (box.value) confirm();
    layout();
  }) : null;

  let height = 0;
  function layout() {
    const narrow = multiple && row.clientWidth < 470;
    row.style.flexDirection = narrow ? "column" : "row";
    track.style.flex = narrow ? "none" : "1";
    track.style.width = narrow ? "100%" : "";
    controls.style.alignSelf = narrow ? "flex-end" : "flex-start";
    all?.setAttribute("aria-expanded", String(expanded));
    if (all) all.style.background = expanded ? actions.colors.surface2 : "transparent";
    for (const item of items) {
      const compact = multiple && !expanded;
      item.style.paddingBottom = multiple ? "max(0px, 30px - 1lh)" : "0";
      item.style.width = compact ? "calc(100% - 28px)" : "100%";
      item.style.whiteSpace = compact ? "nowrap" : "pre-wrap";
      item.style.overflow = "hidden";
      item.style.textOverflow = "ellipsis";
      item.style.position = expanded ? "relative" : "absolute";
      item.style.boxSizing = "border-box";
    }
    height = items[0].getBoundingClientRect().height;
    track.style.height = expanded ? "auto" : height * count + "px";
    track.style.maxHeight = expanded ? "30vh" : "";
    track.style.overflowY = expanded ? "auto" : "hidden";
    track.style.pointerEvents = expanded ? "auto" : "none";
    for (const line of guides) line.hidden = expanded;
    if (expanded) {
      items.forEach((item, index) => {
        item.style.transform = "none";
        item.style.opacity = index === wrap(target) ? String(currentOpacity) : ".72";
        item.style.removeProperty("--prediction-hit");
      });
    } else {
      track.scrollTop = 0;
      const center = (height - parseFloat(getComputedStyle(items[0]).paddingBottom)) / 2;
      guides.forEach((line, i) => {
        const start = i ? i * height + center : height;
        line.style.top = start + "px";
        line.style.height = (i + 1) * height + center - start + "px";
      });
    }
    paint();
  }

  function paint() {
    const first = Math.floor(position);
    const fraction = position - first;
    const phase = 4 * fraction * (1 - fraction);
    const current = wrap(Math.round(position));
    if (counter) {
      const value = (current + 1) + "/" + count;
      if (counter.textContent !== value) counter.textContent = value;
    }
    if (expanded) return;
    for (let lane = 0; lane < count; lane++) {
      const item = items[wrap(first + lane)];
      // Recycle the outgoing element at the tail only while fully transparent.
      const wraps = lane === 0 && fraction > .5;
      const y = lane - fraction + (wraps ? count : 0);
      const lower = smooth(y);
      const depth = smooth(y - 1);
      const fade = lane === 0 ? smooth(Math.abs(1 - 2 * fraction)) : 1;
      const opacity = (currentOpacity + (.74 - currentOpacity) * lower - .19 * depth) * fade;
      const offset = .13 * phase * phase * (depth - lower * .5) * Math.min(height, 36);
      const x = 28 * smooth((y - .12) / .88);
      const py = y * height + offset;
      item.style.transform = "translate3d(" + x + "px," + py + "px,0)";
      item.style.opacity = String(opacity);
      item.style.setProperty("--prediction-hit", opacity < .16 ? "none" : "auto");
    }
  }

  /** @param {number} now */
  function tick(now) {
    animation = 0;
    if (reduced.matches) steps.length = 0;
    let remaining = 0;
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      const t = (now - step.start) / 250;
      if (t >= 1) steps.splice(i, 1);
      else remaining += step.distance * (1 - smooth(t));
    }
    position = target - remaining;
    paint();
    if (steps.length) animation = requestAnimationFrame(tick);
  }
  /** @param {number} distance */
  function advance(distance) {
    target += distance;
    actions.cycle(wrap(target));
    if (expanded) {
      reset();
      layout();
      return;
    }
    steps.push({ start: performance.now(), distance });
    if (!animation) tick(performance.now());
  }
  function confirm() {
    currentOpacity = 1;
    if (expanded) items[wrap(target)].style.opacity = "1";
    else paint();
    key.textContent = mobile ? "✓" : "✓  ↑ ↓";
  }
  function reset() {
    currentOpacity = .74;
    key.textContent = mobile ? "Space" : "Tab / →";
    cancelAnimationFrame(animation);
    animation = 0;
    steps.length = 0;
    expanded = false;
    position = target;
  }
  return { layout, reset, confirm, advance, index: () => wrap(target) };
}
