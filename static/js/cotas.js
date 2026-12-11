/* Renderização e manipulação de Cotas, Chamadas, Handles e Clipboard entre pranchas */

import { state, emit, getActivePrancha, pushUndo } from "./estado.js";
import { elSvg, measureTextMM, wrapTextLines, buildFontStack, round2, uid } from "./utils.js";

export function selectItem(type, id) {
  state.selectedItem = { type, id };
  emit("renderStage");
  emit("renderInspector");
  emit("statusChanged");
}

export function renderCotas(svgRoot, p, interactive, handlers) {
  const gCotas = svgRoot.querySelector("#layer-cotas");
  gCotas.innerHTML = "";
  if (!p) return;

  (p.cotas || []).forEach(c => {
    const isSel = interactive && state.selectedItem && state.selectedItem.type === "cota" && state.selectedItem.id === c.id;
    const cor = isSel ? "#1976d2" : (c.cor || "#E53935");
    const fontMm = c.fontSize || 3.5;
    const fontFam = c.fontFamily || "Arial";
    const fontBold = c.fontBold !== false;
    const tick = c.tickSize || 1.3;

    const dx = c.x2 - c.x1;
    const dy = c.y2 - c.y1;
    const L = Math.hypot(dx, dy) || 0.2;
    const ux = dx / L;
    const uy = dy / L;
    const nx = -uy;
    const ny = ux;

    let ang = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (ang > 90) ang -= 180;
    if (ang <= -90) ang += 180;

    const tw = measureTextMM(c.texto, fontMm, fontBold, fontFam);
    const pillW = Math.max(4.5, tw + 1.8);
    const pillH = fontMm + 1.1;

    let cx = 0.5 * (c.x1 + c.x2);
    let cy = 0.5 * (c.y1 + c.y2);
    if (L < pillW + 2.8) {
      const rad = (ang * Math.PI) / 180;
      cx += Math.sin(rad) * 3.4;
      cy -= Math.cos(rad) * 3.4;
    }

    const grp = elSvg("g", { style: "cursor:move;" });

    // Área invisível ampla (~14px) para mover a cota inteira pelo meio
    grp.appendChild(elSvg("line", {
      x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2,
      stroke: "transparent", "stroke-width": 5.2, "stroke-linecap": "butt"
    }));

    // Linha principal + 2 tracinhos perpendiculares
    grp.appendChild(elSvg("line", {
      x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2,
      stroke: cor, "stroke-width": isSel ? 0.55 : 0.44, "stroke-linecap": "round", "pointer-events": "none"
    }));
    grp.appendChild(elSvg("line", {
      x1: c.x1 - nx * tick, y1: c.y1 - ny * tick,
      x2: c.x1 + nx * tick, y2: c.y1 + ny * tick,
      stroke: cor, "stroke-width": isSel ? 0.55 : 0.44, "stroke-linecap": "round", "pointer-events": "none"
    }));
    grp.appendChild(elSvg("line", {
      x1: c.x2 - nx * tick, y1: c.y2 - ny * tick,
      x2: c.x2 + nx * tick, y2: c.y2 + ny * tick,
      stroke: cor, "stroke-width": isSel ? 0.55 : 0.44, "stroke-linecap": "round", "pointer-events": "none"
    }));

    // Número com fundo branco + área de hit confortável
    const lblGrp = elSvg("g", { transform: `rotate(${ang} ${cx} ${cy})` });
    lblGrp.appendChild(elSvg("rect", {
      x: cx - pillW / 2 - 1.2, y: cy - pillH / 2 - 1.0,
      width: pillW + 2.4, height: pillH + 2.0,
      fill: "transparent", style: "cursor:move;"
    }));
    lblGrp.appendChild(elSvg("rect", {
      x: cx - pillW / 2, y: cy - pillH / 2, width: pillW, height: pillH,
      rx: 0.45, fill: "#ffffff",
      stroke: isSel ? "#1976d2" : "none", "stroke-width": isSel ? 0.25 : 0,
      "pointer-events": "none"
    }));
    const txt = elSvg("text", {
      x: cx, y: cy + fontMm * 0.35, "text-anchor": "middle",
      fill: "#000000", "font-family": buildFontStack(fontFam),
      "font-weight": fontBold ? "700" : "400", "font-size": fontMm,
      "pointer-events": "none"
    });
    txt.textContent = c.texto;
    lblGrp.appendChild(txt);
    grp.appendChild(lblGrp);

    if (interactive) {
      grp.addEventListener("mouseenter", () => {
        if (state.dragState) return;
        state.hoveredCotaId = c.id;
        renderHandlesOnly(svgRoot, p, true, handlers);
      });
      grp.addEventListener("mouseleave", () => {
        if (state.dragState) return;
        if (state.hoveredCotaId === c.id) {
          state.hoveredCotaId = null;
          renderHandlesOnly(svgRoot, p, true, handlers);
        }
      });
      grp.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || state.toolMode !== "select" || state.spaceHeld) return;
        e.stopPropagation();
        selectItem("cota", c.id);
        const pt = handlers.clientToSvg(e);
        pushUndo();
        state.dragState = {
          kind: "cota-move", id: c.id,
          startX: pt.x, startY: pt.y,
          ox1: c.x1, oy1: c.y1, ox2: c.x2, oy2: c.y2
        };
      });
      grp.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        handlers.openInlineTextEditor("cota", c.id, cx, cy, c.texto);
      });
    }
    gCotas.appendChild(grp);
  });
}

export function renderChamadas(svgRoot, p, interactive, handlers) {
  const gCham = svgRoot.querySelector("#layer-chamadas");
  gCham.innerHTML = "";
  if (!p) return;

  (p.chamadas || []).forEach(ch => {
    const isSel = interactive && state.selectedItem && state.selectedItem.type === "chamada" && state.selectedItem.id === ch.id;
    const cor = isSel ? "#1976d2" : (ch.cor || "#E53935");
    const fontMm = ch.fontSize || 3.1;
    const fontFam = ch.fontFamily || "Arial";
    const fontBold = ch.fontBold !== false;
    const bw = ch.boxW || 34;
    const lines = wrapTextLines(ch.texto, bw - 2.4, fontMm, fontBold, fontFam);
    const bh = Math.max(7.2, lines.length * (fontMm * 1.25) + 2.4);
    ch.boxH = Number(bh.toFixed(2));

    let ex = Math.max(ch.boxX, Math.min(ch.boxX + bw, ch.targetX));
    let ey = Math.max(ch.boxY, Math.min(ch.boxY + bh, ch.targetY));
    if (ch.targetX >= ch.boxX && ch.targetX <= ch.boxX + bw && ch.targetY >= ch.boxY && ch.targetY <= ch.boxY + bh) {
      ex = ch.boxX + bw / 2;
      ey = ch.boxY;
    }

    const grp = elSvg("g", { style: "cursor:move;" });
    grp.appendChild(elSvg("line", {
      x1: ex, y1: ey, x2: ch.targetX, y2: ch.targetY,
      stroke: cor, "stroke-width": 0.42
    }));
    grp.appendChild(elSvg("circle", {
      cx: ch.targetX, cy: ch.targetY, r: 0.95, fill: cor
    }));
    grp.appendChild(elSvg("rect", {
      x: ch.boxX, y: ch.boxY, width: bw, height: bh, rx: 0.5,
      fill: "#ffffff", stroke: cor, "stroke-width": isSel ? 0.5 : 0.36
    }));

    const lineH = fontMm * 1.24;
    const startY = ch.boxY + bh / 2 - (lines.length * lineH) / 2 + fontMm * 0.9;
    lines.forEach((ln, idx) => {
      const t = elSvg("text", {
        x: ch.boxX + bw / 2, y: startY + idx * lineH, "text-anchor": "middle",
        fill: "#000000", "font-family": buildFontStack(fontFam),
        "font-weight": fontBold ? "700" : "400", "font-size": fontMm,
        "pointer-events": "none"
      });
      t.textContent = ln;
      grp.appendChild(t);
    });

    if (interactive) {
      grp.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || state.toolMode !== "select" || state.spaceHeld) return;
        e.stopPropagation();
        selectItem("chamada", ch.id);
        const pt = handlers.clientToSvg(e);
        pushUndo();
        state.dragState = {
          kind: "chamada-move", id: ch.id,
          startX: pt.x, startY: pt.y, origX: ch.boxX, origY: ch.boxY
        };
      });
      grp.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        handlers.openInlineTextEditor("chamada", ch.id, ch.boxX + bw / 2, ch.boxY + bh / 2, ch.texto);
      });
    }
    gCham.appendChild(grp);
  });
}

export function renderHandlesOnly(svgRoot, p, interactive = true) {
  const gHandles = svgRoot?.querySelector("#layer-handles");
  if (!gHandles) return;
  gHandles.innerHTML = "";
  if (!interactive || !p) return;

  // Alças das 2 pontas das cotas (somente selecionada ou hovered)
  (p.cotas || []).forEach(c => {
    const isSel = state.selectedItem && state.selectedItem.type === "cota" && state.selectedItem.id === c.id;
    const isHov = state.hoveredCotaId === c.id;
    if (!isSel && !isHov) return;
    [1, 2].forEach(endIdx => {
      const hx = endIdx === 1 ? c.x1 : c.x2;
      const hy = endIdx === 1 ? c.y1 : c.y2;
      const hit = elSvg("circle", {
        cx: hx, cy: hy, r: 2.5, fill: "transparent", style: "cursor:pointer;"
      });
      const dot = elSvg("circle", {
        cx: hx, cy: hy, r: isSel ? 1.35 : 1.05,
        fill: "#ffffff", stroke: isSel ? "#1976d2" : "#e53935", "stroke-width": 0.45,
        "pointer-events": "none"
      });
      hit.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || state.toolMode !== "select" || state.spaceHeld) return;
        e.stopPropagation();
        selectItem("cota", c.id);
        pushUndo();
        state.dragState = { kind: "cota-end", id: c.id, endIdx };
      });
      gHandles.appendChild(dot);
      gHandles.appendChild(hit);
    });
  });

  // Alça da ponta vermelha da chamada selecionada
  if (state.selectedItem && state.selectedItem.type === "chamada") {
    const ch = (p.chamadas || []).find(it => it.id === state.selectedItem.id);
    if (ch) {
      const hitTip = elSvg("circle", {
        cx: ch.targetX, cy: ch.targetY, r: 2.7, fill: "transparent", style: "cursor:pointer;"
      });
      const dotTip = elSvg("circle", {
        cx: ch.targetX, cy: ch.targetY, r: 1.4,
        fill: "#ffffff", stroke: "#1976d2", "stroke-width": 0.45, "pointer-events": "none"
      });
      hitTip.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || state.toolMode !== "select" || state.spaceHeld) return;
        e.stopPropagation();
        pushUndo();
        state.dragState = { kind: "chamada-tip", id: ch.id };
      });
      gHandles.appendChild(dotTip);
      gHandles.appendChild(hitTip);
    }
  }

  // Alças de Overlay selecionado (cantos + rotação)
  if (state.selectedItem && state.selectedItem.type === "overlay") {
    const ov = (p.overlays || []).find(o => o.id === state.selectedItem.id);
    if (ov && !ov.locked) {
      const cx = ov.x + ov.w / 2;
      const cy = ov.y + ov.h / 2;
      const hGrp = elSvg("g", { transform: `rotate(${ov.rotation || 0} ${cx} ${cy})` });
      hGrp.appendChild(elSvg("rect", {
        x: ov.x, y: ov.y, width: ov.w, height: ov.h,
        fill: "none", stroke: "#1976d2", "stroke-width": 0.4, "stroke-dasharray": "1.6 1.2",
        "pointer-events": "none"
      }));
      const corners = [
        { k: "nw", x: ov.x, y: ov.y, cur: "nwse-resize" },
        { k: "ne", x: ov.x + ov.w, y: ov.y, cur: "nesw-resize" },
        { k: "se", x: ov.x + ov.w, y: ov.y + ov.h, cur: "nwse-resize" },
        { k: "sw", x: ov.x, y: ov.y + ov.h, cur: "nesw-resize" }
      ];
      corners.forEach(cn => {
        const cHit = elSvg("circle", { cx: cn.x, cy: cn.y, r: 2.5, fill: "transparent", style: `cursor:${cn.cur};` });
        const cDot = elSvg("rect", {
          x: cn.x - 1.2, y: cn.y - 1.2, width: 2.4, height: 2.4,
          fill: "#ffffff", stroke: "#1976d2", "stroke-width": 0.4, "pointer-events": "none"
        });
        cHit.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          pushUndo();
          state.dragState = {
            kind: "overlay-resize", id: ov.id, corner: cn.k,
            orig: { x: ov.x, y: ov.y, w: ov.w, h: ov.h, rot: ov.rotation || 0 }
          };
        });
        hGrp.appendChild(cDot);
        hGrp.appendChild(cHit);
      });
      const rx = cx;
      const ry = ov.y - 5.5;
      hGrp.appendChild(elSvg("line", { x1: cx, y1: ov.y, x2: rx, y2: ry, stroke: "#1976d2", "stroke-width": 0.35 }));
      const rHit = elSvg("circle", { cx: rx, cy: ry, r: 2.6, fill: "transparent", style: "cursor:grab;" });
      const rDot = elSvg("circle", {
        cx: rx, cy: ry, r: 1.35, fill: "#1976d2", stroke: "#ffffff", "stroke-width": 0.4, "pointer-events": "none"
      });
      rHit.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        pushUndo();
        state.dragState = { kind: "overlay-rotate", id: ov.id, cx, cy };
      });
      hGrp.appendChild(rDot);
      hGrp.appendChild(rHit);
      gHandles.appendChild(hGrp);
    }
  }
}

export function duplicarSelecionado() {
  const p = getActivePrancha();
  if (!p || !state.selectedItem) return;
  pushUndo();
  if (state.selectedItem.type === "cota") {
    const src = (p.cotas || []).find(c => c.id === state.selectedItem.id);
    if (!src) return;
    const copy = { ...src, id: uid("cota"), x1: src.x1 + 5, y1: src.y1 + 5, x2: src.x2 + 5, y2: src.y2 + 5 };
    p.cotas.push(copy);
    selectItem("cota", copy.id);
  } else if (state.selectedItem.type === "chamada") {
    const src = (p.chamadas || []).find(c => c.id === state.selectedItem.id);
    if (!src) return;
    const copy = { ...src, id: uid("cham"), boxX: src.boxX + 6, boxY: src.boxY + 6, targetX: src.targetX + 6, targetY: src.targetY + 6 };
    p.chamadas.push(copy);
    selectItem("chamada", copy.id);
  } else if (state.selectedItem.type === "overlay") {
    const src = (p.overlays || []).find(o => o.id === state.selectedItem.id);
    if (!src) return;
    const copy = { ...src, id: uid("ov"), x: src.x + 6, y: src.y + 6, locked: false };
    p.overlays.push(copy);
    selectItem("overlay", copy.id);
  }
  emit("renderSidebar");
}

export function excluirSelecionado() {
  const p = getActivePrancha();
  if (!p || !state.selectedItem) return;
  pushUndo();
  if (state.selectedItem.type === "cota") p.cotas = (p.cotas || []).filter(c => c.id !== state.selectedItem.id);
  if (state.selectedItem.type === "chamada") p.chamadas = (p.chamadas || []).filter(c => c.id !== state.selectedItem.id);
  if (state.selectedItem.type === "overlay") p.overlays = (p.overlays || []).filter(o => o.id !== state.selectedItem.id);
  state.selectedItem = null;
  emit("renderAll");
}

export function copiarSelecionado() {
  const p = getActivePrancha();
  if (!p || !state.selectedItem) return false;
  let src = null;
  if (state.selectedItem.type === "cota") src = (p.cotas || []).find(c => c.id === state.selectedItem.id);
  if (state.selectedItem.type === "chamada") src = (p.chamadas || []).find(c => c.id === state.selectedItem.id);
  if (state.selectedItem.type === "overlay") src = (p.overlays || []).find(o => o.id === state.selectedItem.id);
  if (!src) return false;
  state.clipboardItem = {
    type: state.selectedItem.type,
    data: JSON.parse(JSON.stringify(src)),
    sourcePranchaId: p.id,
    pasteCountByPrancha: {}
  };
  emit("toast", { msg: "Elemento copiado! Use Ctrl+V na mesma ou em outra prancha.", type: "ok" });
  return true;
}

export function colarClipboard() {
  const p = getActivePrancha();
  if (!p || !state.clipboardItem) return false;
  pushUndo();
  const cnt = state.clipboardItem.pasteCountByPrancha[p.id] || 0;
  const off = (state.clipboardItem.sourcePranchaId === p.id) ? 5 * (cnt + 1) : 5 * cnt;
  state.clipboardItem.pasteCountByPrancha[p.id] = cnt + 1;

  const clone = JSON.parse(JSON.stringify(state.clipboardItem.data));
  if (state.clipboardItem.type === "cota") {
    clone.id = uid("cota");
    clone.x1 = round2(Math.max(4, Math.min(293, clone.x1 + off)));
    clone.y1 = round2(Math.max(2, Math.min(173, clone.y1 + off)));
    clone.x2 = round2(Math.max(4, Math.min(293, clone.x2 + off)));
    clone.y2 = round2(Math.max(2, Math.min(173, clone.y2 + off)));
    p.cotas = p.cotas || [];
    p.cotas.push(clone);
    selectItem("cota", clone.id);
  } else if (state.clipboardItem.type === "chamada") {
    clone.id = uid("cham");
    clone.boxX = round2(Math.max(4, Math.min(265, clone.boxX + off)));
    clone.boxY = round2(Math.max(2, Math.min(165, clone.boxY + off)));
    clone.targetX = round2(Math.max(4, Math.min(293, clone.targetX + off)));
    clone.targetY = round2(Math.max(2, Math.min(173, clone.targetY + off)));
    p.chamadas = p.chamadas || [];
    p.chamadas.push(clone);
    selectItem("chamada", clone.id);
  } else if (state.clipboardItem.type === "overlay") {
    clone.id = uid("ov");
    clone.locked = false;
    clone.x = round2(Math.max(2, Math.min(275, clone.x + off)));
    clone.y = round2(Math.max(2, Math.min(160, clone.y + off)));
    p.overlays = p.overlays || [];
    p.overlays.push(clone);
    selectItem("overlay", clone.id);
  }
  emit("renderSidebar");
  emit("toast", { msg: "Elemento colado nesta prancha!", type: "ok" });
  return true;
}
