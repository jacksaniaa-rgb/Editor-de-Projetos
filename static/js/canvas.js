/* Palco SVG A4, fundo travado, overlays PNG, zoom centrado no cursor e pan */

import { state, emit, getActivePrancha, pushUndo } from "./estado.js";
import { PRINT_ZONE, elSvg, round2, uid } from "./utils.js";
import { resolveImgUrl } from "./api.js";
import { renderCotas, renderChamadas, renderHandlesOnly, selectItem } from "./cotas.js";
import { renderCarimbo } from "./carimbo.js";

export function clientToSvg(evt) {
  const svg = document.getElementById("sheet-svg");
  const pt = svg.createSVGPoint();
  pt.x = evt.clientX;
  pt.y = evt.clientY;
  const inv = svg.getScreenCTM().inverse();
  const res = pt.matrixTransform(inv);
  return { x: res.x, y: res.y };
}

export function openInlineTextEditor(type, id, svgX, svgY, currentText) {
  const svg = document.getElementById("sheet-svg");
  const pt = svg.createSVGPoint();
  pt.x = svgX;
  pt.y = svgY;
  const scr = pt.matrixTransform(svg.getScreenCTM());

  const ed = document.getElementById("inline-editor");
  ed.innerHTML = "";
  const isArea = type === "chamada";
  const inp = document.createElement(isArea ? "textarea" : "input");
  inp.value = currentText || "";
  if (!isArea) inp.type = "text";
  else inp.style.minHeight = "44px";

  ed.style.width = isArea ? "200px" : "116px";
  ed.style.left = `${Math.max(10, scr.x - (isArea ? 100 : 58))}px`;
  ed.style.top = `${Math.max(10, scr.y - 18)}px`;
  ed.style.display = "block";
  ed.appendChild(inp);
  inp.focus();
  inp.select();

  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    const p = getActivePrancha();
    if (p) {
      const arr = type === "cota" ? p.cotas : p.chamadas;
      const it = (arr || []).find(x => x.id === id);
      if (it && inp.value.trim() !== "") {
        pushUndo();
        it.texto = inp.value.trim();
        emit("renderAll");
      }
    }
    ed.style.display = "none";
  };
  const cancel = () => {
    if (done) return;
    done = true;
    ed.style.display = "none";
  };

  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (!isArea || !e.shiftKey)) {
      e.preventDefault();
      commit();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  });
  inp.addEventListener("blur", commit);
}

const stageHandlers = { clientToSvg, openInlineTextEditor };

export function buildPranchaSvgContent(svgRoot, p, interactive = true) {
  const gFundo = svgRoot.querySelector("#layer-fundo");
  const gOvBelow = svgRoot.querySelector("#layer-overlays-below");
  const gCotas = svgRoot.querySelector("#layer-cotas");
  const gCham = svgRoot.querySelector("#layer-chamadas");
  const gOvAbove = svgRoot.querySelector("#layer-overlays-above");
  const gCarimbo = svgRoot.querySelector("#layer-carimbo");
  const gHandles = svgRoot.querySelector("#layer-handles");

  [gFundo, gOvBelow, gCotas, gCham, gOvAbove, gCarimbo, gHandles].forEach(g => {
    if (g) g.innerHTML = "";
  });
  if (!p) return;

  // 1) Fundo sempre travado
  if (p.fundo && p.fundo.src) {
    const fit = p.fundo.fit || PRINT_ZONE;
    gFundo.appendChild(elSvg("image", {
      href: resolveImgUrl(p.fundo.src, interactive ? "display" : "orig"),
      x: fit.x, y: fit.y, width: fit.w, height: fit.h,
      preserveAspectRatio: "none",
      "pointer-events": "none"
    }));
  } else {
    gFundo.appendChild(elSvg("rect", {
      x: PRINT_ZONE.x, y: PRINT_ZONE.y, width: PRINT_ZONE.w, height: PRINT_ZONE.h,
      fill: "#f8fafc", stroke: "#cbd5e1", "stroke-width": 0.4, "stroke-dasharray": "2 2",
      "pointer-events": "none"
    }));
    const t = elSvg("text", {
      x: 148.5, y: 88, "text-anchor": "middle", fill: "#94a3b8",
      "font-family": "Arial, sans-serif", "font-size": 5, "pointer-events": "none"
    });
    t.textContent = 'Use "Trocar Fundo" para inserir uma imagem nesta prancha';
    gFundo.appendChild(t);
  }

  // 2) Overlays PNG
  const renderOverlay = (ov, parent) => {
    const cx = ov.x + ov.w / 2;
    const cy = ov.y + ov.h / 2;
    const rot = ov.rotation || 0;
    const grp = elSvg("g", {
      transform: `rotate(${rot} ${cx} ${cy})`,
      opacity: ov.opacity ?? 1,
      style: ov.locked ? "pointer-events:none;" : "cursor:move;"
    });
    grp.appendChild(elSvg("image", {
      href: resolveImgUrl(ov.src, "orig"),
      x: ov.x, y: ov.y, width: ov.w, height: ov.h,
      preserveAspectRatio: "none"
    }));
    if (interactive && !ov.locked) {
      grp.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || state.toolMode !== "select" || state.spaceHeld) return;
        e.stopPropagation();
        selectItem("overlay", ov.id);
        const pt = clientToSvg(e);
        pushUndo();
        state.dragState = {
          kind: "overlay-move", id: ov.id,
          startX: pt.x, startY: pt.y, origX: ov.x, origY: ov.y
        };
      });
    }
    parent.appendChild(grp);
  };

  (p.overlays || []).forEach(ov => {
    renderOverlay(ov, ov.zOrder === "above_cotas" ? gOvAbove : gOvBelow);
  });

  // 3) Cotas e Chamadas
  renderCotas(svgRoot, p, interactive, stageHandlers);
  renderChamadas(svgRoot, p, interactive, stageHandlers);

  // 4) Carimbo
  renderCarimbo(svgRoot, p, interactive);

  // 5) Handles por cima
  renderHandlesOnly(svgRoot, p, interactive);
}

export function renderStage() {
  const p = getActivePrancha();
  const frame = document.getElementById("sheet-frame");
  const emptyMsg = document.getElementById("empty-preview-msg");
  const zoomFloat = document.querySelector(".zoom-float");
  const tipPop = document.getElementById("tip-popover");

  if (!p) {
    if (frame) frame.style.display = "none";
    if (emptyMsg) emptyMsg.style.display = "flex";
    if (zoomFloat) zoomFloat.style.display = "none";
    if (tipPop) tipPop.style.display = "none";
    return;
  }

  if (tipPop) tipPop.style.display = "";
  if (frame) frame.style.display = "block";
  if (emptyMsg) emptyMsg.style.display = "none";
  if (zoomFloat) zoomFloat.style.display = "inline-flex";

  const svg = document.getElementById("sheet-svg");
  buildPranchaSvgContent(svg, p, true);
}

export function renderHandles() {
  renderHandlesOnly(document.getElementById("sheet-svg"), getActivePrancha(), true);
}

export function setMode(mode) {
  state.toolMode = mode;
  ["select", "cota", "chamada"].forEach(m => {
    document.getElementById(`btn-mode-${m}`)?.classList.toggle("active-tool", m === mode);
  });
  const svg = document.getElementById("sheet-svg");
  if (svg) svg.className.baseVal = mode === "select" ? "" : `mode-${mode}`;
  emit("statusChanged");
}

const REAL_A4_W_PX = 1122.5; // 297mm em 96 DPI

export function getFitBaseWidth() {
  const vp = document.getElementById("stage-viewport");
  if (!vp) return 800;
  const maxW = Math.max(400, vp.clientWidth - 56);
  const maxH = Math.max(300, vp.clientHeight - 56);
  return Math.min(maxW, maxH * (297 / 210));
}

export function applyZoom(clientX = null, clientY = null, prevZoom = null) {
  const vp = document.getElementById("stage-viewport");
  const frame = document.getElementById("sheet-frame");
  if (!vp || !frame) return;

  let ratioX = 0.5;
  let ratioY = 0.5;
  let offsetX = 0;
  let offsetY = 0;
  if (clientX !== null && clientY !== null && prevZoom) {
    const fRect = frame.getBoundingClientRect();
    const vRect = vp.getBoundingClientRect();
    ratioX = (clientX - fRect.left) / Math.max(1, fRect.width);
    ratioY = (clientY - fRect.top) / Math.max(1, fRect.height);
    offsetX = clientX - vRect.left;
    offsetY = clientY - vRect.top;
  }

  const newW = Math.round(REAL_A4_W_PX * state.zoomLevel);
  const newH = Math.round((REAL_A4_W_PX * 210 / 297) * state.zoomLevel);
  frame.style.width = `${newW}px`;
  frame.style.height = `${newH}px`;

  if (clientX !== null && clientY !== null && prevZoom) {
    const fRect2 = frame.getBoundingClientRect();
    const vRect2 = vp.getBoundingClientRect();
    const curX = (fRect2.left - vRect2.left) + vp.scrollLeft + ratioX * fRect2.width;
    const curY = (fRect2.top - vRect2.top) + vp.scrollTop + ratioY * fRect2.height;
    vp.scrollLeft = curX - offsetX;
    vp.scrollTop = curY - offsetY;
  }

  const lbl = document.getElementById("zoom-label");
  if (lbl) lbl.textContent = `${Math.round(state.zoomLevel * 100)}%`;
  emit("statusChanged");
}

export function adjustZoom(delta, clientX = null, clientY = null) {
  const prev = state.zoomLevel;
  state.zoomLevel = Math.max(0.25, Math.min(3.5, round2(state.zoomLevel + delta)));
  applyZoom(clientX, clientY, prev);
}

export function fitZoom() {
  state.zoomLevel = round2(Math.max(0.25, Math.min(2.0, getFitBaseWidth() / REAL_A4_W_PX)));
  applyZoom();
}

export function setZoom100() {
  state.zoomLevel = 1.0;
  applyZoom();
}

export function setupStageInteractions() {
  const svg = document.getElementById("sheet-svg");
  const vp = document.getElementById("stage-viewport");
  const gPrev = document.getElementById("layer-preview");

  svg.addEventListener("mousedown", (e) => {
    // Botão do meio ou espaço -> Pan
    if (e.button === 1 || state.spaceHeld) {
      e.preventDefault();
      state.panState = { sx: e.clientX, sy: e.clientY, sl: vp.scrollLeft, st: vp.scrollTop };
      vp.style.cursor = "grabbing";
      return;
    }
    if (e.button !== 0) return;

    const p = getActivePrancha();
    if (!p) return;
    const pt = clientToSvg(e);

    if (state.toolMode === "cota") {
      e.stopPropagation();
      state.drawDraft = { kind: "cota", x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
      return;
    }
    if (state.toolMode === "chamada") {
      e.stopPropagation();
      pushUndo();
      const id = uid("cham");
      const ch = {
        id,
        boxX: Math.max(7, Math.min(250, pt.x - 16)),
        boxY: Math.max(4, pt.y - 14),
        boxW: 34,
        boxH: 8,
        targetX: pt.x,
        targetY: pt.y,
        texto: "Observação técnica",
        fontSize: 3.1,
        cor: "#E53935"
      };
      p.chamadas = p.chamadas || [];
      p.chamadas.push(ch);
      setMode("select");
      selectItem("chamada", id);
      openInlineTextEditor("chamada", id, ch.boxX + ch.boxW / 2, ch.boxY + ch.boxH / 2, ch.texto);
      return;
    }

    if (state.selectedItem) {
      state.selectedItem = null;
      renderStage();
      emit("renderInspector");
      emit("statusChanged");
    }
  });

  svg.addEventListener("mousemove", (e) => {
    const pt = clientToSvg(e);
    state.cursorMm = {
      x: Math.max(0, Math.min(297, round2(pt.x))),
      y: Math.max(0, Math.min(210, round2(pt.y)))
    };
    emit("cursorMoved");
  });

  window.addEventListener("mousemove", (e) => {
    if (state.panState) {
      vp.scrollLeft = state.panState.sl - (e.clientX - state.panState.sx);
      vp.scrollTop = state.panState.st - (e.clientY - state.panState.sy);
      return;
    }
    const p = getActivePrancha();
    if (!p) return;
    const pt = clientToSvg(e);

    if (state.drawDraft && state.drawDraft.kind === "cota") {
      let x2 = pt.x;
      let y2 = pt.y;
      if (e.shiftKey) {
        if (Math.abs(x2 - state.drawDraft.x1) >= Math.abs(y2 - state.drawDraft.y1)) y2 = state.drawDraft.y1;
        else x2 = state.drawDraft.x1;
      }
      state.drawDraft.x2 = x2;
      state.drawDraft.y2 = y2;
      gPrev.innerHTML = "";
      gPrev.appendChild(elSvg("line", {
        x1: state.drawDraft.x1, y1: state.drawDraft.y1, x2, y2,
        stroke: "#3b82f6", "stroke-width": 0.5, "stroke-dasharray": "1.5 1"
      }));
      return;
    }

    if (!state.dragState) return;
    const ds = state.dragState;

    if (ds.kind === "cota-end") {
      const c = (p.cotas || []).find(it => it.id === ds.id);
      if (!c) return;
      const anchorX = ds.endIdx === 1 ? c.x2 : c.x1;
      const anchorY = ds.endIdx === 1 ? c.y2 : c.y1;
      let nx = pt.x;
      let ny = pt.y;
      if (e.shiftKey) {
        if (Math.abs(nx - anchorX) >= Math.abs(ny - anchorY)) ny = anchorY;
        else nx = anchorX;
      }
      if (ds.endIdx === 1) { c.x1 = round2(nx); c.y1 = round2(ny); }
      else { c.x2 = round2(nx); c.y2 = round2(ny); }
      renderStage();
    } else if (ds.kind === "cota-move") {
      const c = (p.cotas || []).find(it => it.id === ds.id);
      if (!c) return;
      const dx = pt.x - ds.startX;
      const dy = pt.y - ds.startY;
      c.x1 = round2(ds.ox1 + dx); c.y1 = round2(ds.oy1 + dy);
      c.x2 = round2(ds.ox2 + dx); c.y2 = round2(ds.oy2 + dy);
      renderStage();
    } else if (ds.kind === "chamada-move") {
      const ch = (p.chamadas || []).find(it => it.id === ds.id);
      if (!ch) return;
      ch.boxX = round2(ds.origX + (pt.x - ds.startX));
      ch.boxY = round2(ds.origY + (pt.y - ds.startY));
      renderStage();
    } else if (ds.kind === "chamada-tip") {
      const ch = (p.chamadas || []).find(it => it.id === ds.id);
      if (!ch) return;
      ch.targetX = round2(pt.x);
      ch.targetY = round2(pt.y);
      renderStage();
    } else if (ds.kind === "overlay-move") {
      const ov = (p.overlays || []).find(it => it.id === ds.id);
      if (!ov) return;
      ov.x = round2(ds.origX + (pt.x - ds.startX));
      ov.y = round2(ds.origY + (pt.y - ds.startY));
      renderStage();
    } else if (ds.kind === "overlay-resize") {
      const ov = (p.overlays || []).find(it => it.id === ds.id);
      if (!ov) return;
      const o = ds.orig;
      const ratio = o.w / Math.max(0.1, o.h);
      let x = o.x, y = o.y, w = o.w, h = o.h;
      const k = ds.corner;
      if (k.includes("e")) w = Math.max(3, pt.x - o.x);
      if (k.includes("s")) h = Math.max(3, pt.y - o.y);
      if (k.includes("w")) { w = Math.max(3, (o.x + o.w) - pt.x); x = (o.x + o.w) - w; }
      if (k.includes("n")) { h = Math.max(3, (o.y + o.h) - pt.y); y = (o.y + o.h) - h; }
      if (!e.altKey) {
        if (Math.abs(w - o.w) >= Math.abs(h - o.h)) {
          const nh = w / ratio;
          if (k.includes("n")) y = (o.y + o.h) - nh;
          h = nh;
        } else {
          const nw = h * ratio;
          if (k.includes("w")) x = (o.x + o.w) - nw;
          w = nw;
        }
      }
      ov.x = round2(x); ov.y = round2(y); ov.w = round2(w); ov.h = round2(h);
      renderStage();
    } else if (ds.kind === "overlay-rotate") {
      const ov = (p.overlays || []).find(it => it.id === ds.id);
      if (!ov) return;
      let deg = (Math.atan2(pt.y - ds.cy, pt.x - ds.cx) * 180) / Math.PI + 90;
      if (e.shiftKey) deg = Math.round(deg / 15) * 15;
      ov.rotation = round2(deg);
      renderStage();
      emit("renderInspector");
    }
  });

  window.addEventListener("mouseup", () => {
    if (state.panState) {
      state.panState = null;
      vp.style.cursor = state.spaceHeld ? "grab" : "default";
    }
    if (state.drawDraft && state.drawDraft.kind === "cota") {
      gPrev.innerHTML = "";
      const L = Math.hypot(state.drawDraft.x2 - state.drawDraft.x1, state.drawDraft.y2 - state.drawDraft.y1);
      if (L >= 2.0) {
        const p = getActivePrancha();
        pushUndo();
        const id = uid("cota");
        const c = {
          id,
          x1: round2(state.drawDraft.x1), y1: round2(state.drawDraft.y1),
          x2: round2(state.drawDraft.x2), y2: round2(state.drawDraft.y2),
          texto: "1000", fontSize: 3.5, cor: "#E53935", tickSize: 1.3
        };
        p.cotas = p.cotas || [];
        p.cotas.push(c);
        setMode("select");
        selectItem("cota", id);
        emit("renderSidebar");
        openInlineTextEditor("cota", id, 0.5 * (c.x1 + c.x2), 0.5 * (c.y1 + c.y2), c.texto);
      }
      state.drawDraft = null;
    }
    if (state.dragState) {
      state.dragState = null;
      emit("renderSidebar");
    }
  });

  vp.addEventListener("wheel", (e) => {
    if (e.ctrlKey) {
      e.preventDefault();
      adjustZoom(e.deltaY < 0 ? 0.1 : -0.1, e.clientX, e.clientY);
    }
  }, { passive: false });

  window.addEventListener("resize", () => applyZoom());
}
