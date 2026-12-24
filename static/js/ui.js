/* Interface: ícones Lucide, tema Claro/Escuro, acordeão, inspetor, toasts, modais e barra de status */

import { DEFAULT_NAV_ORDER, state, emit, getActivePrancha, getMarkedIndices, pushUndo, setDirty, savePref } from "./estado.js";
import { FONT_CHOICES, MM_TO_PT, PT_TO_MM, escapeHtml, getEmpresaTagMeta, iconSvg, round2 } from "./utils.js";
import { abrirPastaProjeto, abrirCaminhoNoSistema } from "./api.js";

export function applyTheme(theme) {
  state.theme = theme === "light" ? "light" : "dark";
  if (state.theme === "light") document.documentElement.setAttribute("data-theme", "light");
  else document.documentElement.removeAttribute("data-theme");
  savePref("theme", state.theme);
  const btn = document.getElementById("btn-theme");
  if (btn) {
    btn.innerHTML = state.theme === "dark" ? iconSvg("sun") : iconSvg("moon");
    btn.title = state.theme === "dark" ? "Mudar para tema Claro" : "Mudar para tema Escuro";
  }
}

export function injectStaticIcons() {
  const mapBtn = [
    ["brand-logo-icon", "logo", null],
    ["nav-ic-det", "layers", null],
    ["nav-ic-orc", "fileText", null],
    ["nav-ic-con", "fileCheck", null],
    ["nav-ic-ap", "presentation", null],
    ["nav-ic-atividades", "checkSquare", null],
    ["nav-ic-comissoes", "dollarSign", null],
    ["nav-ic-clientes", "users", null],
    ["nav-ic-abrir", "folderOpen", null],
    ["nav-ic-salvar", "save", null],
    ["nav-ic-config", "settings", null],
    ["btn-importar-promob", "upload", "Importar do Promob"],
    ["btn-toggle-nav", "panelLeft", null],
    ["btn-close-nav-mobile", "x", null],
    ["btn-rename-cliente", "edit", "Alterar nome"],
    ["btn-hero-new-sheet", "plus", "Nova prancha"],
    ["btn-mode-select", "pointer", "Selecionar"],
    ["btn-mode-cota", "ruler", "Cota"],
    ["btn-mode-chamada", "message", "Chamada"],
    ["btn-dup-item", "copy", null],
    ["btn-del-item", "trash", null],
    ["btn-undo", "undo", null],
    ["btn-redo", "redo", null],
    ["btn-add-png", "imagePlus", "+ PNG"],
    ["btn-swap-bg", "image", "Fundo"],
    ["btn-swap-logo", "stamp", "Logo"],
    ["btn-new-sheet", "filePlus", "+ Prancha"],
    ["btn-dup-sheet", "copy", "Duplicar Prancha"],
    ["btn-del-sheet", "trash", null],
    ["search-icon-slot", "search", null],
    ["btn-view-cards", "grid", null],
    ["btn-view-compact", "list", null],
    ["btn-zoom-out", "zoomOut", null],
    ["btn-zoom-in", "zoomIn", null]
  ];
  mapBtn.forEach(([id, ic, label]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = label === null ? iconSvg(ic) : `${iconSvg(ic)}<span>${label}</span>`;
  });
}

export function closeMobileNav() {
  document.getElementById("app-nav")?.classList.remove("mobile-open");
  document.getElementById("nav-backdrop")?.classList.remove("open");
}

export function initNavShell() {
  const shell = document.querySelector(".app-shell");
  const nav = document.getElementById("app-nav");
  const backdrop = document.getElementById("nav-backdrop");
  const btnToggle = document.getElementById("btn-toggle-nav");
  const btnMobileClose = document.getElementById("btn-close-nav-mobile");

  const syncDesktop = () => {
    shell?.classList.toggle("nav-collapsed", Boolean(state.navCollapsed));
  };
  syncDesktop();

  btnToggle?.addEventListener("click", () => {
    if (window.innerWidth <= 960) {
      const opening = !nav?.classList.contains("mobile-open");
      nav?.classList.toggle("mobile-open", opening);
      backdrop?.classList.toggle("open", opening);
    } else {
      state.navCollapsed = !state.navCollapsed;
      savePref("navCollapsed", state.navCollapsed ? "1" : "0");
      syncDesktop();
    }
  });

  btnMobileClose?.addEventListener("click", closeMobileNav);
  backdrop?.addEventListener("click", closeMobileNav);
  document.querySelectorAll(".app-nav .nav-item").forEach(btn => {
    btn.addEventListener("click", () => {
      if (window.innerWidth <= 960) closeMobileNav();
    });
  });

  initNavTabReorder();
}

function initNavTabReorder() {
  const list = document.getElementById("nav-tabs-list");
  if (!list) return;

  list.querySelectorAll(".nav-drag-handle").forEach(slot => {
    slot.innerHTML = iconSvg("gripVertical");
  });

  // Aplica ordem salva em localStorage (preservando os event listeners de cada botão)
  const byTab = new Map();
  list.querySelectorAll(".nav-item[data-tab]").forEach(btn => {
    byTab.set(btn.dataset.tab, btn);
  });
  const saved = Array.isArray(state.navTabOrder) ? state.navTabOrder : DEFAULT_NAV_ORDER;
  const finalOrder = [];
  for (const key of saved) {
    if (byTab.has(key) && !finalOrder.includes(key)) finalOrder.push(key);
  }
  for (const key of DEFAULT_NAV_ORDER) {
    if (byTab.has(key) && !finalOrder.includes(key)) finalOrder.push(key);
  }
  for (const key of byTab.keys()) {
    if (!finalOrder.includes(key)) finalOrder.push(key);
  }
  finalOrder.forEach(key => {
    const el = byTab.get(key);
    if (el) list.appendChild(el);
  });

  let draggedKey = null;
  const clearIndicators = () => {
    list.querySelectorAll(".nav-item[data-tab]").forEach(el => {
      el.classList.remove("dragging", "drag-over-top", "drag-over-bottom");
    });
  };

  list.querySelectorAll(".nav-item[data-tab]").forEach(btn => {
    btn.addEventListener("dragstart", (e) => {
      if (window.innerWidth <= 960) {
        e.preventDefault();
        return;
      }
      draggedKey = btn.dataset.tab;
      btn.classList.add("dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", draggedKey);
      }
    });

    btn.addEventListener("dragover", (e) => {
      if (!draggedKey || btn.dataset.tab === draggedKey) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      const rect = btn.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      list.querySelectorAll(".nav-item[data-tab]").forEach(el => {
        if (el !== btn) el.classList.remove("drag-over-top", "drag-over-bottom");
      });
      btn.classList.toggle("drag-over-top", before);
      btn.classList.toggle("drag-over-bottom", !before);
    });

    btn.addEventListener("dragleave", () => {
      btn.classList.remove("drag-over-top", "drag-over-bottom");
    });

    btn.addEventListener("drop", (e) => {
      e.preventDefault();
      const srcKey = draggedKey || e.dataTransfer?.getData("text/plain");
      const srcBtn = srcKey ? list.querySelector(`.nav-item[data-tab="${srcKey}"]`) : null;
      if (srcBtn && srcBtn !== btn) {
        const rect = btn.getBoundingClientRect();
        const before = e.clientY < rect.top + rect.height / 2;
        list.insertBefore(srcBtn, before ? btn : btn.nextSibling);
        const novaOrdem = Array.from(list.querySelectorAll(".nav-item[data-tab]")).map(el => el.dataset.tab);
        state.navTabOrder = novaOrdem;
        savePref("navTabOrder", novaOrdem);
        emit("toast", { msg: "Ordem das abas atualizada.", type: "ok" });
      }
      draggedKey = null;
      clearIndicators();
    });

    btn.addEventListener("dragend", () => {
      draggedKey = null;
      clearIndicators();
    });
  });
}

export function initSidebarControls() {
  const sbLeft = document.getElementById("sidebar-left");
  const btnCollapse = document.getElementById("btn-collapse-left");
  const resizer = document.getElementById("sidebar-resizer");

  const syncSidebarState = () => {
    sbLeft.style.width = `${state.sidebarW}px`;
    sbLeft.classList.toggle("collapsed", state.sidebarCollapsed);
    btnCollapse.innerHTML = state.sidebarCollapsed ? iconSvg("chevRight") : iconSvg("chevLeft");
    document.getElementById("btn-view-cards")?.classList.toggle("active", state.sidebarView === "cards");
    document.getElementById("btn-view-compact")?.classList.toggle("active", state.sidebarView === "compact");
  };
  syncSidebarState();

  btnCollapse?.addEventListener("click", () => {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    savePref("sidebarCollapsed", state.sidebarCollapsed ? "1" : "0");
    syncSidebarState();
    emit("applyZoom");
  });

  document.getElementById("btn-view-cards")?.addEventListener("click", () => {
    state.sidebarView = "cards";
    savePref("sidebarView", "cards");
    syncSidebarState();
    emit("renderSidebar");
  });

  document.getElementById("btn-view-compact")?.addEventListener("click", () => {
    state.sidebarView = "compact";
    savePref("sidebarView", "compact");
    syncSidebarState();
    emit("renderSidebar");
  });

  // Redimensionamento da barra lateral
  let resizing = false;
  resizer?.addEventListener("mousedown", (e) => {
    if (state.sidebarCollapsed) return;
    e.preventDefault();
    resizing = true;
    resizer.classList.add("active");
  });
  window.addEventListener("mousemove", (e) => {
    if (!resizing) return;
    const rect = sbLeft.getBoundingClientRect();
    const nw = Math.max(240, Math.min(440, Math.round(e.clientX - rect.left)));
    state.sidebarW = nw;
    sbLeft.style.width = `${nw}px`;
  });
  window.addEventListener("mouseup", () => {
    if (!resizing) return;
    resizing = false;
    resizer.classList.remove("active");
    savePref("sidebarW", state.sidebarW);
    emit("applyZoom");
  });
}

export function initAccordions() {
  document.querySelectorAll(".accordion").forEach(acc => {
    const key = acc.dataset.acc;
    const sync = () => {
      const open = state.accordions[key] !== false;
      acc.classList.toggle("collapsed", !open);
      const chev = acc.querySelector(".acc-chev");
      if (chev) chev.innerHTML = open ? iconSvg("chevDown") : iconSvg("chevRight");
    };
    sync();
    acc.querySelector(".accordion-head")?.addEventListener("click", () => {
      state.accordions[key] = !(state.accordions[key] !== false);
      savePref("accordions", state.accordions);
      sync();
    });
  });
}

export function openAccordionSection(key) {
  state.accordions[key] = true;
  savePref("accordions", state.accordions);
  const acc = document.querySelector(`.accordion[data-acc="${key}"]`);
  if (acc) {
    acc.classList.remove("collapsed");
    const chev = acc.querySelector(".acc-chev");
    if (chev) chev.innerHTML = iconSvg("chevDown");
  }
}

export function initTipPopover() {
  const pop = document.getElementById("tip-popover");
  const chk = document.getElementById("chk-hide-tip");
  const btnClose = document.getElementById("btn-close-tip");
  if (!pop) return;
  if (!state.hideTip) pop.classList.add("show");
  chk.checked = state.hideTip;
  btnClose?.addEventListener("click", () => {
    if (chk.checked) {
      state.hideTip = true;
      savePref("hideTip", "1");
    }
    pop.classList.remove("show");
  });
}

export function bindScrubLabels(root = document) {
  root.querySelectorAll(".scrub-label").forEach(lbl => {
    if (lbl.dataset.scrubBound) return;
    lbl.dataset.scrubBound = "1";
    lbl.title = "Arraste horizontalmente para ajustar o valor";
    lbl.addEventListener("mousedown", (e) => {
      const targetId = lbl.dataset.scrubTarget;
      const inp = document.getElementById(targetId);
      if (!inp) return;
      e.preventDefault();
      const startX = e.clientX;
      const startVal = Number(inp.value) || 0;
      const step = Number(inp.step) || 0.5;
      const min = inp.min !== "" ? Number(inp.min) : -9999;
      const max = inp.max !== "" ? Number(inp.max) : 9999;

      const onMove = (ev) => {
        const deltaSteps = Math.round((ev.clientX - startX) / 4);
        const next = Math.max(min, Math.min(max, round2(startVal + deltaSteps * step)));
        inp.value = String(next);
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  });
}

export function updateHeaderAndStatusBar() {
  const p = getActivePrancha();
  const pranchas = state.projeto.pranchas || [];

  // Badge do cliente no header
  const badge = document.getElementById("project-badge");
  const empBadge = document.getElementById("project-empresa-badge");
  const btnRename = document.getElementById("btn-rename-cliente");
  if (badge) {
    if (state.hasProject) {
      badge.textContent = state.projeto.orcamento?.cliente || state.projeto.cliente || "Projeto sem título";
    } else if (state.activeTab === "atividades" || state.activeTab === "comissoes") {
      badge.textContent = "Gestão Geral";
    } else {
      badge.textContent = "Nenhum cliente aberto";
    }
  }
  if (empBadge) {
    const meta = state.hasProject ? getEmpresaTagMeta(state.projeto?.empresa) : null;
    if (meta) {
      empBadge.textContent = meta.label;
      empBadge.style.display = "inline-flex";
      empBadge.style.color = meta.color;
      empBadge.style.background = meta.bg;
      empBadge.style.borderColor = meta.border;
    } else {
      empBadge.style.display = "none";
    }
  }
  if (btnRename) {
    btnRename.style.display = state.hasProject ? "inline-flex" : "none";
  }

  // Status de salvamento
  const pill = document.getElementById("status-pill");
  if (pill) {
    const prefix = state.cloudMode ? "Nuvem" : (state.serverMode ? "Local" : "Offline");
    if (!state.hasProject && (state.serverMode || state.cloudMode)) {
      pill.innerHTML = `${iconSvg("users")} Início`;
      pill.className = "status-pill saved";
    } else if (state.saving) {
      pill.innerHTML = `${iconSvg("save")} Salvando…`;
      pill.className = "status-pill saving";
    } else if (state.dirty) {
      pill.innerHTML = `${iconSvg("warn")} ${prefix} • Alterações não salvas`;
      pill.className = "status-pill dirty";
    } else {
      pill.innerHTML = `${iconSvg("check")} ${prefix} • Salvo`;
      pill.className = "status-pill saved";
    }
  }

  // Barra de status rodapé
  const toolNames = { select: "Selecionar (V)", cota: "Nova Cota (C)", chamada: "Nova Chamada (T)" };
  const sbTool = document.getElementById("sb-tool");
  if (sbTool) sbTool.textContent = `Ferramenta: ${toolNames[state.toolMode] || "Selecionar"}`;

  const sbSel = document.getElementById("sb-sel");
  if (sbSel) {
    if (!state.selectedItem) {
      sbSel.textContent = "Nenhum elemento selecionado";
    } else if (state.selectedItem.type === "cota") {
      const c = (p?.cotas || []).find(x => x.id === state.selectedItem.id);
      sbSel.textContent = `Cota "${c?.texto || ""}"`;
    } else if (state.selectedItem.type === "chamada") {
      sbSel.textContent = "Chamada selecionada";
    } else {
      const ov = (p?.overlays || []).find(x => x.id === state.selectedItem.id);
      sbSel.textContent = `PNG: ${ov?.nome || "Imagem"}`;
    }
  }

  const sbZoom = document.getElementById("sb-zoom");
  if (sbZoom) sbZoom.textContent = `${Math.round(state.zoomLevel * 100)}%`;

  const sbPage = document.getElementById("sb-page");
  if (sbPage) {
    const marked = getMarkedIndices();
    if (!marked.length) {
      sbPage.textContent = "0 de 0 selecionadas";
    } else {
      const pos = marked.indexOf(state.activePranchaIdx);
      const disp = pos >= 0 ? pos + 1 : 1;
      sbPage.textContent = `Prancha ${disp} de ${marked.length}`;
    }
  }
}

export function updateCursorStatus() {
  const el = document.getElementById("sb-coords");
  if (!el) return;
  const x = state.cursorMm.x.toFixed(1).replace(".", ",");
  const y = state.cursorMm.y.toFixed(1).replace(".", ",");
  el.textContent = `X: ${x} mm  Y: ${y} mm`;
}

export function updateUndoButtons() {
  const bU = document.getElementById("btn-undo");
  const bR = document.getElementById("btn-redo");
  if (bU) bU.disabled = state.undoStack.length === 0;
  if (bR) bR.disabled = state.redoStack.length === 0;

  const hasSel = Boolean(state.selectedItem);
  const bDup = document.getElementById("btn-dup-item");
  const bDel = document.getElementById("btn-del-item");
  if (bDup) bDup.disabled = !hasSel;
  if (bDel) bDel.disabled = !hasSel;
}

export function renderInspector() {
  const p = getActivePrancha();
  const car = (p && p.carimbo) || {};

  document.getElementById("inp-titulo").value = p ? (p.titulo || "") : "";
  document.getElementById("inp-cliente").value = car.cliente || "";
  document.getElementById("inp-ambiente").value = car.ambiente || "";
  document.getElementById("inp-obs").value = car.obs || "";
  document.getElementById("inp-carimbo-font").value = car.fontFamily || "Arial";
  document.getElementById("inp-carimbo-info-pt").value = car.infoFontPt || 10;
  document.getElementById("inp-carimbo-obs-pt").value = car.obsFontPt || 10.5;
  document.getElementById("inp-logo-bg").value = (state.projeto.logo && state.projeto.logo.bgColor) || "#545454";

  // Lista de Overlays
  const ovList = document.getElementById("overlays-list");
  const overlays = (p && p.overlays) || [];
  const ovBadge = document.getElementById("ov-count-badge");
  if (ovBadge) ovBadge.textContent = `(${overlays.length})`;

  ovList.innerHTML = "";
  if (!overlays.length) {
    ovList.innerHTML = `<div class="empty-state">${iconSvg("image")}<span>Nenhum PNG adicionado nesta prancha.</span></div>`;
  } else {
    overlays.forEach(ov => {
      const isSel = state.selectedItem && state.selectedItem.type === "overlay" && state.selectedItem.id === ov.id;
      const row = document.createElement("div");
      row.className = "overlay-item" + (isSel ? " sel" : "");
      row.onclick = () => {
        state.selectedItem = { type: "overlay", id: ov.id };
        emit("renderStage");
        renderInspector();
        emit("statusChanged");
      };

      const nm = document.createElement("span");
      nm.style.flex = "1";
      nm.style.overflow = "hidden";
      nm.style.textOverflow = "ellipsis";
      nm.style.whiteSpace = "nowrap";
      nm.textContent = ov.nome || "PNG";

      const lockBtn = document.createElement("button");
      lockBtn.className = "xs";
      lockBtn.innerHTML = ov.locked ? `${iconSvg("lock")} Travado` : `${iconSvg("unlock")} Livre`;
      lockBtn.onclick = (e) => {
        e.stopPropagation();
        pushUndo();
        ov.locked = !ov.locked;
        emit("renderAll");
      };

      const delBtn = document.createElement("button");
      delBtn.className = "xs btn-danger-soft";
      delBtn.innerHTML = iconSvg("trash");
      delBtn.title = "Remover PNG";
      delBtn.onclick = (e) => {
        e.stopPropagation();
        pushUndo();
        p.overlays = p.overlays.filter(o => o.id !== ov.id);
        if (state.selectedItem && state.selectedItem.id === ov.id) state.selectedItem = null;
        emit("renderAll");
      };

      row.appendChild(nm);
      row.appendChild(lockBtn);
      row.appendChild(delBtn);
      ovList.appendChild(row);
    });
  }

  // Propriedades do elemento selecionado
  const elBody = document.getElementById("el-props-body");
  const elTitle = document.getElementById("el-sec-title");
  if (!p || !state.selectedItem) {
    elTitle.textContent = "Elemento";
    elBody.innerHTML = `<div class="empty-state">${iconSvg("pointer")}<span>Selecione uma cota, chamada ou PNG na prancha para ajustar fonte, tamanho ou estilo.</span></div>`;
    updateUndoButtons();
    return;
  }

  const fontOptsHtml = (cur) => FONT_CHOICES.map(f =>
    `<option value="${f}" ${(cur || "Arial") === f ? "selected" : ""}>${f}</option>`
  ).join("");

  if (state.selectedItem.type === "cota") {
    const c = (p.cotas || []).find(it => it.id === state.selectedItem.id);
    if (!c) return;
    const sizePt = Math.round(((c.fontSize || 3.5) * MM_TO_PT) * 2) / 2;
    const isBold = c.fontBold !== false;
    elTitle.textContent = "Cota Selecionada";
    elBody.innerHTML = `
      <label class="fld">Medida / Texto
        <input type="text" id="prop-cota-txt" value="${escapeHtml(c.texto)}">
      </label>
      <div class="row2">
        <label class="fld">Fonte
          <select id="prop-cota-ff">${fontOptsHtml(c.fontFamily)}</select>
        </label>
        <label class="fld">
          <span class="scrub-label" data-scrub-target="prop-cota-fs">Tamanho</span>
          <div class="input-unit">
            <input type="number" step="0.5" min="5" max="28" id="prop-cota-fs" value="${sizePt}">
            <span class="unit">pt</span>
          </div>
        </label>
      </div>
      <div class="row2">
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;cursor:pointer;">
          <input type="checkbox" id="prop-cota-bold" ${isBold ? "checked" : ""}> Negrito
        </label>
        <label class="fld">Cor
          <input type="color" id="prop-cota-cor" value="${c.cor || "#E53935"}" style="height:28px;padding:2px;">
        </label>
      </div>
      <div class="row2">
        <button class="xs" id="btn-cota-h">Alinhar Horiz.</button>
        <button class="xs" id="btn-cota-v">Alinhar Vert.</button>
      </div>
    `;
    document.getElementById("prop-cota-txt").oninput = (e) => { c.texto = e.target.value; setDirty(true); emit("renderStage"); emit("statusChanged"); };
    document.getElementById("prop-cota-ff").onchange = (e) => { pushUndo(); c.fontFamily = e.target.value; emit("renderStage"); };
    document.getElementById("prop-cota-fs").oninput = (e) => {
      const pt = Math.max(5, Math.min(28, Number(e.target.value) || 10));
      c.fontSize = round2(pt * PT_TO_MM);
      setDirty(true); emit("renderStage");
    };
    document.getElementById("prop-cota-bold").onchange = (e) => { pushUndo(); c.fontBold = e.target.checked; emit("renderStage"); };
    document.getElementById("prop-cota-cor").oninput = (e) => { c.cor = e.target.value; setDirty(true); emit("renderStage"); };
    document.getElementById("btn-cota-h").onclick = () => { pushUndo(); c.y2 = c.y1; emit("renderStage"); };
    document.getElementById("btn-cota-v").onclick = () => { pushUndo(); c.x2 = c.x1; emit("renderStage"); };
    bindScrubLabels(elBody);
  } else if (state.selectedItem.type === "chamada") {
    const ch = (p.chamadas || []).find(it => it.id === state.selectedItem.id);
    if (!ch) return;
    const sizePt = Math.round(((ch.fontSize || 3.1) * MM_TO_PT) * 2) / 2;
    const isBold = ch.fontBold !== false;
    elTitle.textContent = "Chamada Selecionada";
    elBody.innerHTML = `
      <label class="fld">Texto da chamada
        <textarea id="prop-ch-txt" style="min-height:54px;">${escapeHtml(ch.texto)}</textarea>
      </label>
      <div class="row2">
        <label class="fld">Fonte
          <select id="prop-ch-ff">${fontOptsHtml(ch.fontFamily)}</select>
        </label>
        <label class="fld">
          <span class="scrub-label" data-scrub-target="prop-ch-fs">Tamanho</span>
          <div class="input-unit">
            <input type="number" step="0.5" min="5" max="24" id="prop-ch-fs" value="${sizePt}">
            <span class="unit">pt</span>
          </div>
        </label>
      </div>
      <div class="row2">
        <label class="fld">
          <span class="scrub-label" data-scrub-target="prop-ch-w">Largura</span>
          <div class="input-unit">
            <input type="number" step="1" min="14" max="90" id="prop-ch-w" value="${ch.boxW || 34}">
            <span class="unit">mm</span>
          </div>
        </label>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;cursor:pointer;padding-top:14px;">
          <input type="checkbox" id="prop-ch-bold" ${isBold ? "checked" : ""}> Negrito
        </label>
      </div>
    `;
    document.getElementById("prop-ch-txt").oninput = (e) => { ch.texto = e.target.value; setDirty(true); emit("renderStage"); };
    document.getElementById("prop-ch-ff").onchange = (e) => { pushUndo(); ch.fontFamily = e.target.value; emit("renderStage"); };
    document.getElementById("prop-ch-fs").oninput = (e) => {
      const pt = Math.max(5, Math.min(24, Number(e.target.value) || 9));
      ch.fontSize = round2(pt * PT_TO_MM);
      setDirty(true); emit("renderStage");
    };
    document.getElementById("prop-ch-w").oninput = (e) => { ch.boxW = Math.max(14, Number(e.target.value) || 34); setDirty(true); emit("renderStage"); };
    document.getElementById("prop-ch-bold").onchange = (e) => { pushUndo(); ch.fontBold = e.target.checked; emit("renderStage"); };
    bindScrubLabels(elBody);
  } else if (state.selectedItem.type === "overlay") {
    const ov = (p.overlays || []).find(it => it.id === state.selectedItem.id);
    if (!ov) return;
    elTitle.textContent = "PNG Sobreposto";
    const opPct = Math.round((ov.opacity ?? 1) * 100);
    elBody.innerHTML = `
      <label class="fld">Opacidade: <span id="lbl-ov-op">${opPct}%</span>
        <input type="range" min="5" max="100" value="${opPct}" id="prop-ov-op">
      </label>
      <label class="fld">
        <span class="scrub-label" data-scrub-target="prop-ov-rot">Rotação</span>
        <div class="input-unit">
          <input type="number" step="1" min="-360" max="360" value="${Math.round(ov.rotation || 0)}" id="prop-ov-rot">
          <span class="unit">°</span>
        </div>
      </label>
      <label class="fld">Camada (Ordem Z)
        <select id="prop-ov-z">
          <option value="below_cotas" ${ov.zOrder !== "above_cotas" ? "selected" : ""}>Atrás das cotas (padrão)</option>
          <option value="above_cotas" ${ov.zOrder === "above_cotas" ? "selected" : ""}>Acima das cotas</option>
        </select>
      </label>
      <button class="xs" id="prop-ov-lock">${ov.locked ? "Destravar Imagem PNG" : "Travar Imagem PNG"}</button>
    `;
    document.getElementById("prop-ov-op").oninput = (e) => {
      const v = Number(e.target.value);
      ov.opacity = v / 100;
      document.getElementById("lbl-ov-op").textContent = `${v}%`;
      setDirty(true); emit("renderStage");
    };
    document.getElementById("prop-ov-rot").oninput = (e) => {
      ov.rotation = Number(e.target.value) || 0;
      setDirty(true); emit("renderStage");
    };
    document.getElementById("prop-ov-z").onchange = (e) => { pushUndo(); ov.zOrder = e.target.value; emit("renderStage"); };
    document.getElementById("prop-ov-lock").onclick = () => { pushUndo(); ov.locked = !ov.locked; emit("renderAll"); };
    bindScrubLabels(elBody);
  }

  updateUndoButtons();
}

export function showToast({ msg, type = "ok" }) {
  const cont = document.getElementById("toast-container");
  if (!cont) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  const ic = type === "err" ? "warn" : (type === "warn" ? "warn" : "check");
  el.innerHTML = `${iconSvg(ic)}<span>${escapeHtml(msg)}</span>`;
  cont.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 220);
  }, 2800);
}

export function openConfirmModal({ title, msg, okLabel = "Confirmar", onOk }) {
  const backdrop = document.getElementById("modal-confirm");
  document.getElementById("modal-confirm-title").textContent = title || "Confirmar";
  document.getElementById("modal-confirm-msg").textContent = msg || "";
  const btnOk = document.getElementById("btn-modal-ok");
  const btnCancel = document.getElementById("btn-modal-cancel");
  btnOk.textContent = okLabel;
  backdrop.classList.add("open");

  const close = () => backdrop.classList.remove("open");
  btnCancel.onclick = close;
  btnOk.onclick = () => {
    close();
    if (onOk) onOk();
  };
}

export function handlePdfProgress(info) {
  const backdrop = document.getElementById("modal-pdf");
  const title = document.getElementById("modal-pdf-title");
  const msg = document.getElementById("modal-pdf-msg");
  const bar = document.getElementById("modal-pdf-bar");
  const bOpen = document.getElementById("btn-pdf-open");
  const bFolder = document.getElementById("btn-pdf-folder");
  const bDrive = document.getElementById("btn-pdf-drive-folder");
  const bDl = document.getElementById("btn-pdf-download");
  const bClose = document.getElementById("btn-pdf-close");

  if (info.state === "close") {
    backdrop?.classList.remove("open");
    return;
  }

  if (info.state === "start") {
    backdrop.classList.add("open");
    title.textContent = "Exportando PDF";
    msg.textContent = `Gerando prancha 0 de ${info.total}…`;
    bar.style.width = "4%";
    if (bOpen) bOpen.style.display = "none";
    bFolder.style.display = "none";
    if (bDrive) bDrive.style.display = "none";
    bDl.style.display = "none";
    bClose.textContent = "Aguarde...";
    bClose.disabled = true;
  } else if (info.state === "running") {
    const pct = Math.max(5, Math.round((info.done / Math.max(1, info.total)) * 100));
    msg.textContent = `Gerando prancha ${info.done} de ${info.total}…`;
    bar.style.width = `${pct}%`;
  } else if (info.state === "ready") {
    bar.style.width = "100%";
    title.textContent = "PDF gerado com sucesso";
    const partes = [];
    if (info.savedPath) partes.push(`Salvo na pasta do projeto: ${info.savedPath}`);
    else partes.push(`${info.total} prancha(s) exportada(s) (${info.filename}).`);
    if (info.driveOk && info.drivePath) partes.push(`Cópia salva no Google Drive: ${info.drivePath}`);
    else if (info.driveErro) partes.push(`Aviso Google Drive: ${info.driveErro}`);
    msg.innerHTML = partes.map(p => `<div>${escapeHtml(p)}</div>`).join("");

    if (bOpen) {
      bOpen.style.display = (state.serverMode && info.savedPath) ? "inline-flex" : "none";
      bOpen.onclick = () => abrirCaminhoNoSistema(info.savedPath);
    }
    bFolder.style.display = state.serverMode ? "inline-flex" : "none";
    bFolder.onclick = () => abrirPastaProjeto();
    if (bDrive) {
      bDrive.style.display = (state.serverMode && info.driveOk && info.drivePath) ? "inline-flex" : "none";
      const drvDir = info.drivePath ? info.drivePath.replace(/[\\/][^\\/]+$/, "") : "";
      bDrive.onclick = () => abrirCaminhoNoSistema(drvDir);
    }
    bDl.style.display = "inline-flex";
    bDl.onclick = () => {
      const a = document.createElement("a");
      a.href = info.downloadUrl;
      a.download = info.filename || "Detalhamento.pdf";
      a.click();
    };
    bClose.textContent = "Fechar";
    bClose.disabled = false;
    bClose.onclick = () => backdrop.classList.remove("open");
  } else if (info.state === "error") {
    title.textContent = "Erro na exportação";
    msg.textContent = info.msg || "Falha ao exportar PDF.";
    bClose.textContent = "Fechar";
    bClose.disabled = false;
    bClose.onclick = () => backdrop.classList.remove("open");
  }
}
