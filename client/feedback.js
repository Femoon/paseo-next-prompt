import { findComposer } from "./ghost";

/** @typedef {import("../shared/settings").Preferences["effect"]} Effect */

const styles = `
:host { position:absolute; inset:-1px; border-radius:inherit; pointer-events:none;
  z-index:2; --accent:#53c5b3; }
div { position:absolute; inset:0; border-radius:inherit }
.spectrum,.pulse {
  padding:2px; overflow:hidden;
  mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
  mask-composite:exclude;
}
.spectrum::before {
  content:""; position:absolute; width:150%; aspect-ratio:1; top:50%; left:50%;
  background:conic-gradient(#48ccff,#797aff,#c772ff,#ff6caa,#ffad68,#ff709e,#ab77ff,#48ccff);
  animation:spin 4s linear infinite;
}
.pulse { background:linear-gradient(110deg,#6cf0e0,#9891ff,#e792ff); animation:pulse 2.6s ease-in-out infinite }
.hint {
  padding:2px; overflow:hidden; filter:drop-shadow(0 0 5px rgba(158,150,255,.75));
  mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
  mask-composite:exclude; animation:breathe 2.4s ease-in-out infinite;
}
.hint::before {
  content:""; position:absolute; width:150%; aspect-ratio:1; top:50%; left:50%;
  background:conic-gradient(#48ccff,#797aff,#c772ff,#ff6caa,#ffad68,#ff709e,#ab77ff,#48ccff);
  animation:spin 3s linear infinite;
}
.comet::before,.orbit::before,.orbit::after {
  content:""; position:absolute; top:0; left:0; width:8px; height:3px;
  border-radius:8px; offset-path:inset(1px round var(--radius));
  background:white; box-shadow:0 0 6px #9ff,-7px 0 8px 2px #90dfff,-18px 0 12px 3px #7986ff,-30px 0 16px 3px #995aff;
  animation:travel 3.6s linear infinite;
}
.orbit::before,.orbit::after {
  width:6px; height:2px; animation-duration:4.5s;
  box-shadow:0 0 6px 2px #6dfbe7,-9px 0 12px 3px #57a8ff;
}
.orbit::after { animation-delay:-2.25s; box-shadow:0 0 6px 2px #ff9ebc,-9px 0 12px 3px #b486ff }
svg { width:100%; height:100%; overflow:visible; filter:drop-shadow(0 0 3px var(--accent)) }
rect { width:calc(100% - 2px); height:calc(100% - 2px); fill:none; stroke:var(--accent);
  stroke-width:2; stroke-linecap:round; animation:ring 3s linear infinite }
.toolbar { color:var(--accent); white-space:nowrap; inset:auto auto 6px 16px; display:flex; gap:7px; align-items:center; font-size:13px }
.toolbar::before { content:""; width:10px; height:10px; border:2px solid currentColor;
  border-left-color:transparent; border-radius:50%; animation:rotate .9s linear infinite }
@keyframes ring { from { stroke-dashoffset:var(--start) } to { stroke-dashoffset:calc(var(--start) - 1000px) } }
@keyframes travel { to { offset-distance:100% } }
@keyframes spin { from { transform:translate(-50%,-50%) } to { transform:translate(-50%,-50%) rotate(360deg) } }
@keyframes rotate { to { transform:rotate(360deg) } }
@keyframes pulse { 0%,100% { opacity:.16 } 50% { opacity:1 } }
@keyframes breathe { 0%,100% { opacity:.72 } 50% { opacity:1 } }
@media(prefers-reduced-motion:reduce) { *,*::before,*::after { animation:none!important }
  .spectrum::before,.hint::before { transform:translate(-50%,-50%) } rect { stroke-dashoffset:var(--start) } }
`;

/** @param {unknown} target @param {Effect | "hint"} effect @param {string} status */
export function mountEffect(target, effect, status) {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement) || effect === "none") return;
  const layer = document.createElement("div");
  layer.dataset.predictionEffect = effect;
  const radius = getComputedStyle(target).borderTopLeftRadius;
  layer.style.setProperty("--radius", radius);
  const root = layer.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = styles;
  const ring = document.createElement("div");
  ring.className = effect;
  if (effect === "toolbar") ring.textContent = status;
  if (effect === "sweep") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (let step = 0; step < 60; step++) {
      const segment = document.createElementNS(svg.namespaceURI, "rect");
      segment.setAttribute("x", "1");
      segment.setAttribute("y", "1");
      segment.setAttribute("rx", radius);
      segment.setAttribute("pathLength", "1000");
      segment.setAttribute("stroke-dasharray", "4 996");
      segment.setAttribute("style", "--start:" + (-4 * step) + "px;opacity:" +
        Math.sin(Math.PI * (step + .5) / 60) ** 2);
      svg.append(segment);
    }
    ring.append(svg);
  }
  root.append(style, ring);
  target.append(layer);
  return () => layer.remove();
}

/** @param {unknown} anchor */
function composerSurface(anchor) {
  const editor = findComposer(anchor);
  if (!editor) return;
  const { box, frame } = editor;
  const boundary = box.closest('[data-testid="message-input-root"]');
  let parent = frame;
  while (boundary && parent !== boundary && parent.parentElement &&
      !parseFloat(getComputedStyle(parent).borderTopLeftRadius)) parent = parent.parentElement;
  return { box, parent };
}

/** @param {unknown} anchor @param {Effect} effect @param {string} caption */
export function showPending(anchor, effect, caption) {
  const target = composerSurface(anchor);
  if (!target) return;
  const { box, parent } = target;
  const previous = box.placeholder;
  if (caption && effect !== "toolbar") box.placeholder = caption;
  const removeEffect = mountEffect(effect === "toolbar" ? anchor : parent, effect, caption);
  function remove() {
    removeEffect?.();
    if (caption && box.placeholder === caption) box.placeholder = previous;
    box.removeEventListener("input", remove);
    box.removeEventListener("compositionstart", remove);
  }
  box.addEventListener("input", remove);
  box.addEventListener("compositionstart", remove);
  return remove;
}

/** Highlights the composer while a prediction is ready and still unaccepted. @param {unknown} anchor */
export function showSuggestion(anchor) {
  const target = composerSurface(anchor);
  if (!target) return;
  const { box, parent } = target;
  const removeEffect = mountEffect(parent, "hint", "");
  function remove() {
    removeEffect?.();
    box.removeEventListener("input", remove);
    box.removeEventListener("compositionstart", remove);
    box.removeEventListener("keydown", keys, true);
  }
  /** @param {KeyboardEvent} event */
  function keys(event) {
    if (["Tab", "Enter", "Escape", "ArrowRight"].includes(event.key)) remove();
  }
  box.addEventListener("input", remove);
  box.addEventListener("compositionstart", remove);
  box.addEventListener("keydown", keys, true);
  return remove;
}
