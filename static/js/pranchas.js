/* Lateral esquerda: busca, filtro só marcadas, grupos por ambiente, drag-and-drop e gestão de pranchas */

import {
  state, emit, getActivePrancha, getMarkedIndices,
  ensureActivePranchaIsMarked, pushUndo, setDirty, savePref
} from "./estado.js";
import { PRINT_ZONE, uid, iconSvg } from "./utils.js";
import { resolveThumbUrl, salvarProjetoSilencioso, uploadOrInlineAsset } from "./api.js";
import { cloudPreloadSignedUrls } from "./cloud.js";

function isLocalPendingSrc(src) {
  const s = String(src || "").trim();
  return Boolean(s) && !/^(storage:\/\/|data:|blob:|https?:)/i.test(s);
}

function baseFileName(src) {
  return String(src || "").split(/[\\/]/).pop().trim().toLowerCase();
}

export function updateCloudSyncPrintsBtn() {
  const row = document.getElementById("det-sync-cloud-row");
  const btn = document.getElementById("btn-det-sync-cloud-imgs");
  if (!row || !btn) return;
  if (!state.cloudMode) {
    row.style.display = "none";
    return;
  }
  const pending = new Set();
  (state.projeto.pranchas || []).forEach(p => {
    const f = p?.fundo;
    if (f && isLocalPendingSrc(f.src)) {
      const bn = baseFileName(f.nome || f.src);
      if (bn) pending.add(bn);
    }
  });
  if (pending.size > 0) {
    row.style.display = "";
    btn.disabled = false;
    btn.textContent = `Enviar prints p/ nuvem (${pending.size})`;
  } else {
    row.style.display = "none";
  }
}

export async function syncPrintsToCloud(files) {
  if (!state.cloudMode || !Array.isArray(files) || !files.length) return;
  const btn = document.getElementById("btn-det-sync-cloud-imgs");
  const byName = new Map();
  files.forEach(f => byName.set(String(f.name || "").trim().toLowerCase(), f));

  const needed = new Set();
  (state.projeto.pranchas || []).forEach(p => {
    const f = p?.fundo;
    if (f && isLocalPendingSrc(f.src)) {
      const bn = baseFileName(f.nome || f.src);
      if (bn && byName.has(bn)) needed.add(bn);
    }
  });

  if (!needed.size) {
    emit("toast", { msg: "Nenhum print selecionado corresponde aos nomes das pranchas pendentes.", type: "warn" });
    return;
  }

  const targets = Array.from(needed);
  const uploaded = new Map();
  if (btn) btn.disabled = true;
  try {
    for (let i = 0; i < targets.length; i++) {
      const bn = targets[i];
      if (btn) btn.textContent = `Enviando ${i + 1}/${targets.length}...`;
      const asset = await uploadOrInlineAsset(byName.get(bn));
      if (asset?.src) uploaded.set(bn, asset.src);
    }

    let linkedCount = 0;
    (state.projeto.pranchas || []).forEach(p => {
      const f = p?.fundo;
      if (f && isLocalPendingSrc(f.src)) {
        const bn = baseFileName(f.nome || f.src);
        if (uploaded.has(bn)) {
          f.src = uploaded.get(bn);
          linkedCount += 1;
        }
      }
    });

    await cloudPreloadSignedUrls(state.projeto, state.config);
    setDirty(true);
    salvarProjetoSilencioso();
    emit("renderAll");

    const rest = new Set();
    (state.projeto.pranchas || []).forEach(p => {
      const f = p?.fundo;
      if (f && isLocalPendingSrc(f.src)) {
        const bn = baseFileName(f.nome || f.src);
        if (bn) rest.add(bn);
      }
    });
    emit("toast", {
      msg: rest.size > 0
        ? `${uploaded.size} print(s) enviado(s) (${linkedCount} prancha(s) vinculada(s)). Faltam ${rest.size}.`
        : `Todos os ${uploaded.size} print(s) enviados e vinculados na nuvem!`,
      type: rest.size > 0 ? "warn" : "ok"
    });
  } catch (err) {
    if (btn) btn.disabled = false;
    updateCloudSyncPrintsBtn();
    emit("toast", { msg: "Erro ao enviar prints: " + err.message, type: "err" });
  }
}

let draggedIdx = null;

export function syncOnlyMarkedState() {
  const pranchas = state.projeto.pranchas || [];
  const markedCount = getMarkedIndices().length;
  if (pranchas.length > 0 && markedCount === 0) {
    state.onlyMarked = false;
  } else {
    state.onlyMarked = true;
  }
}

export function updateOnlyEnvSelect() {
  const sel = document.getElementById("sel-only-env");
  if (!sel) return;
  const pranchas = state.projeto.pranchas || [];
  const total = pranchas.length;
  const envStats = new Map();
  let markedTotal = 0;

  pranchas.forEach(p => {
    const env = (p.ambiente || "Geral").trim();
    const isMarked = p.selecionada !== false;
    if (isMarked) markedTotal += 1;
    if (!envStats.has(env)) envStats.set(env, { total: 0, marked: 0 });
    const st = envStats.get(env);
    st.total += 1;
    if (isMarked) st.marked += 1;
  });

  sel.innerHTML = "";
  const optAll = document.createElement("option");
  optAll.value = "__ALL__";
  optAll.textContent = `Todos os ambientes (${total})`;
  sel.appendChild(optAll);

  let singleFullEnv = null;
  let envsWithMarked = 0;
  for (const [envName, st] of envStats.entries()) {
    const opt = document.createElement("option");
    opt.value = envName;
    opt.textContent = `Só: ${envName} (${st.total})`;
    sel.appendChild(opt);
    if (st.marked > 0) {
      envsWithMarked += 1;
      if (st.marked === st.total) singleFullEnv = envName;
    }
  }

  sel.disabled = total === 0;
  if (total === 0 || markedTotal === total) {
    sel.value = "__ALL__";
  } else if (envsWithMarked === 1 && singleFullEnv) {
    sel.value = singleFullEnv;
  } else {
    const optCustom = document.createElement("option");
    optCustom.value = "__CUSTOM__";
    optCustom.textContent = `Seleção personalizada (${markedTotal} de ${total})`;
    optCustom.disabled = true;
    sel.insertBefore(optCustom, optAll.nextSibling);
    sel.value = "__CUSTOM__";
  }
}

export function selecionarSomenteAmbiente(envName) {
  if (!envName || envName === "__ALL__") {
    selecionarTodas(true);
    return;
  }
  const pranchas = state.projeto.pranchas || [];
  let cnt = 0;
  let firstIdx = -1;
  pranchas.forEach((p, idx) => {
    const match = (p.ambiente || "Geral").trim() === envName;
    p.selecionada = match;
    if (match) {
      if (firstIdx < 0) firstIdx = idx;
      cnt += 1;
    }
  });
  if (cnt === 0) return;
  state.onlyMarked = true;
  state.activePranchaIdx = firstIdx;
  state.selectedItem = null;
  ensureActivePranchaIsMarked();
  setDirty(true);
  salvarProjetoSilencioso();
  emit("renderAll");
  emit("toast", {
    msg: `Exibindo somente "${envName}" (${cnt} prancha(s) no preview e no PDF).`,
    type: "ok"
  });
}

export function updateSelectionCount() {
  const pranchas = state.projeto.pranchas || [];
  const n = pranchas.filter(p => p.selecionada !== false).length;
  const lbl = document.getElementById("sel-count-label");
  if (lbl) lbl.textContent = `${n} / ${pranchas.length} no PDF`;
  const btn = document.getElementById("btn-exportar-pdf");
  if (btn) {
    btn.innerHTML = `${iconSvg("fileDown")} Exportar PDF (${n})`;
    btn.disabled = n === 0;
  }
  const btnFilter = document.getElementById("btn-filter-marked");
  if (btnFilter) {
    btnFilter.classList.toggle("active", Boolean(state.onlyMarked));
  }
  updateOnlyEnvSelect();
  updateCloudSyncPrintsBtn();
}

export function renderSidebar() {
  const list = document.getElementById("thumb-list");
  if (!list) return;
  list.classList.toggle("compact-mode", state.sidebarView === "compact");
  list.innerHTML = "";

  const pranchas = state.projeto.pranchas || [];
  const q = (state.searchQuery || "").trim().toLowerCase();
  const markedCount = getMarkedIndices().length;
  const filterMarkedActive = Boolean(state.onlyMarked) && markedCount > 0;

  // Agrupar pranchas mantendo a ordem da lista
  const groupsMap = new Map();
  pranchas.forEach((p, idx) => {
    const isMarked = p.selecionada !== false;
    if (filterMarkedActive && !isMarked) return;
    const env = (p.ambiente || "Geral").trim();
    const hay = `${p.titulo || ""} ${env} ${p.carimbo?.ambiente || ""}`.toLowerCase();
    if (q && !hay.includes(q)) return;
    if (!groupsMap.has(env)) groupsMap.set(env, []);
    groupsMap.get(env).push({ p, idx });
  });

  if (!groupsMap.size) {
    const emptyMsg = q
      ? `Nenhuma prancha encontrada para "${q}".`
      : "Nenhuma prancha marcada no momento.";
    list.innerHTML = `<div class="empty-state">${iconSvg("search")}<span>${emptyMsg}</span></div>`;
    updateSelectionCount();
    return;
  }

  for (const [envName, items] of groupsMap.entries()) {
    const isCollapsed = Boolean(state.collapsedEnvs[envName]) && !q;
    const grpEl = document.createElement("div");
    grpEl.className = "env-group" + (isCollapsed ? " collapsed" : "");

    const head = document.createElement("div");
    head.className = "env-group-head";

    const chev = document.createElement("span");
    chev.innerHTML = isCollapsed ? iconSvg("chevRight") : iconSvg("chevDown");
    chev.style.display = "inline-flex";
    chev.style.color = "var(--text-muted)";

    // Estado da caixinha do grupo considerando TODAS as pranchas daquele ambiente
    const allEnvItems = pranchas
      .map((p, idx) => ({ p, idx }))
      .filter(it => (it.p.ambiente || "Geral").trim() === envName);
    const selEnvCount = allEnvItems.filter(it => it.p.selecionada !== false).length;

    const grpChk = document.createElement("input");
    grpChk.type = "checkbox";
    grpChk.draggable = false;
    grpChk.checked = selEnvCount === allEnvItems.length && allEnvItems.length > 0;
    grpChk.indeterminate = selEnvCount > 0 && selEnvCount < allEnvItems.length;
    grpChk.title = `Marcar/desmarcar todas de ${envName}`;
    grpChk.addEventListener("mousedown", (e) => e.stopPropagation());
    grpChk.addEventListener("pointerdown", (e) => e.stopPropagation());
    grpChk.addEventListener("click", (e) => e.stopPropagation());
    grpChk.addEventListener("change", () => {
      const checked = grpChk.checked;
      allEnvItems.forEach(it => { it.p.selecionada = checked; });
      if (getMarkedIndices().length === 0) state.onlyMarked = false;
      ensureActivePranchaIsMarked();
      setDirty(true);
      salvarProjetoSilencioso();
      emit("renderAll");
      emit("toast", {
        msg: `${checked ? "Marcadas" : "Desmarcadas"} ${allEnvItems.length} prancha(s) de "${envName}".`,
        type: "ok"
      });
    });

    const nameSpan = document.createElement("span");
    nameSpan.className = "env-group-name";
    nameSpan.textContent = envName;
    nameSpan.title = envName;

    const btnOnly = document.createElement("button");
    btnOnly.type = "button";
    btnOnly.className = "btn-only-env";
    btnOnly.textContent = "Só este";
    btnOnly.title = `Mostrar e exportar somente "${envName}"`;
    btnOnly.addEventListener("mousedown", (e) => e.stopPropagation());
    btnOnly.addEventListener("pointerdown", (e) => e.stopPropagation());
    btnOnly.addEventListener("click", (e) => {
      e.stopPropagation();
      selecionarSomenteAmbiente(envName);
    });

    const cntSpan = document.createElement("span");
    cntSpan.className = "env-group-count";
    cntSpan.textContent = String(items.length);

    head.appendChild(chev);
    head.appendChild(grpChk);
    head.appendChild(nameSpan);
    head.appendChild(btnOnly);
    head.appendChild(cntSpan);
    head.addEventListener("click", () => {
      state.collapsedEnvs[envName] = !state.collapsedEnvs[envName];
      savePref("collapsedEnvs", state.collapsedEnvs);
      renderSidebar();
    });

    const grpList = document.createElement("div");
    grpList.className = "env-group-list";

    items.forEach(({ p, idx }) => {
      const pranchaId = p.id;
      const isMarked = p.selecionada !== false;
      const card = document.createElement("div");
      card.className = "thumb-card"
        + (idx === state.activePranchaIdx && isMarked ? " active" : "")
        + (!isMarked ? " unchecked" : "");
      card.draggable = true;
      card.dataset.idx = String(idx);
      card.dataset.id = pranchaId;

      card.addEventListener("dragstart", (e) => {
        if (e.target && e.target.closest("input, button")) {
          e.preventDefault();
          return;
        }
        draggedIdx = idx;
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      card.addEventListener("dragend", () => {
        draggedIdx = null;
        card.classList.remove("dragging");
        list.querySelectorAll(".drag-over-top, .drag-over-bottom").forEach(el => {
          el.classList.remove("drag-over-top", "drag-over-bottom");
        });
      });
      card.addEventListener("dragover", (e) => {
        if (draggedIdx === null || draggedIdx === idx) return;
        e.preventDefault();
        const rect = card.getBoundingClientRect();
        const after = (e.clientY - rect.top) > rect.height / 2;
        card.classList.toggle("drag-over-bottom", after);
        card.classList.toggle("drag-over-top", !after);
      });
      card.addEventListener("dragleave", () => {
        card.classList.remove("drag-over-top", "drag-over-bottom");
      });
      card.addEventListener("drop", (e) => {
        e.preventDefault();
        if (draggedIdx === null || draggedIdx === idx) return;
        const rect = card.getBoundingClientRect();
        const after = (e.clientY - rect.top) > rect.height / 2;
        let targetIdx = after ? idx + 1 : idx;
        if (draggedIdx < targetIdx) targetIdx -= 1;
        reordenarPrancha(draggedIdx, targetIdx);
      });

      const top = document.createElement("div");
      top.className = "thumb-top";

      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.draggable = false;
      chk.checked = isMarked;
      chk.title = "Incluir esta prancha no PDF";
      chk.dataset.pranchaId = pranchaId;
      chk.addEventListener("mousedown", (e) => e.stopPropagation());
      chk.addEventListener("pointerdown", (e) => e.stopPropagation());
      chk.addEventListener("click", (e) => e.stopPropagation());
      chk.addEventListener("change", (e) => {
        e.stopPropagation();
        const target = (state.projeto.pranchas || []).find(x => x.id === pranchaId);
        if (!target) return;
        target.selecionada = chk.checked;
        const targetIdx = state.projeto.pranchas.indexOf(target);

        if (chk.checked && state.activePranchaIdx < 0) {
          state.activePranchaIdx = targetIdx;
          state.selectedItem = null;
        } else {
          ensureActivePranchaIsMarked();
        }
        if (getMarkedIndices().length === 0) {
          state.onlyMarked = false;
        }

        setDirty(true);
        salvarProjetoSilencioso();
        emit("renderAll");
      });

      const num = document.createElement("span");
      num.className = "thumb-num";
      num.textContent = String(idx + 1).padStart(2, "0");

      const title = document.createElement("div");
      title.className = "thumb-title";
      title.textContent = p.titulo || p.ambiente || `Prancha ${idx + 1}`;
      title.title = title.textContent;

      top.appendChild(chk);
      top.appendChild(num);
      top.appendChild(title);

      const wrap = document.createElement("div");
      wrap.className = "thumb-img-wrap";
      if (p.fundo && p.fundo.src) {
        const im = document.createElement("img");
        im.loading = "lazy";
        im.src = resolveThumbUrl(p.fundo.src);
        wrap.appendChild(im);
      } else {
        wrap.innerHTML = '<span style="font-size:10px;color:var(--text-muted);">Em branco</span>';
      }

      const nCotas = (p.cotas || []).length;
      const nCham = (p.chamadas || []).length;
      const chamWord = nCham === 1 ? "chamada" : "chamadas";
      const meta = document.createElement("div");
      meta.className = "thumb-meta";

      const infoSpan = document.createElement("span");
      infoSpan.className = "thumb-pills";
      infoSpan.innerHTML =
        `<span class="pill-tag">${nCotas} cotas</span>` +
        `<span class="pill-tag">${nCham} ${chamWord}</span>` +
        (nCotas === 0
          ? `<span class="pill-tag pill-warn" title="Prancha sem cotas">${iconSvg("warn")}Sem cotas</span>`
          : `<span class="pill-tag pill-ok" title="Prancha cotada">${iconSvg("check")}Pronta</span>`);

      const actions = document.createElement("span");
      actions.className = "thumb-actions";
      const bUp = document.createElement("button");
      bUp.className = "xs";
      bUp.innerHTML = iconSvg("arrowUp");
      bUp.title = "Mover para cima";
      bUp.disabled = idx === 0;
      bUp.onclick = (e) => { e.stopPropagation(); moverPrancha(idx, -1); };

      const bDn = document.createElement("button");
      bDn.className = "xs";
      bDn.innerHTML = iconSvg("arrowDown");
      bDn.title = "Mover para baixo";
      bDn.disabled = idx === pranchas.length - 1;
      bDn.onclick = (e) => { e.stopPropagation(); moverPrancha(idx, 1); };

      actions.appendChild(bUp);
      actions.appendChild(bDn);
      meta.appendChild(infoSpan);
      meta.appendChild(actions);

      card.appendChild(top);
      card.appendChild(wrap);
      card.appendChild(meta);

      card.addEventListener("click", (e) => {
        if (e.target && e.target.closest("input, button")) return;
        const target = (state.projeto.pranchas || []).find(x => x.id === pranchaId);
        if (!target) return;
        if (target.selecionada === false) {
          emit("toast", { msg: "Marque a caixinha desta prancha para visualizá-la no preview e no PDF.", type: "warn" });
          return;
        }
        state.activePranchaIdx = state.projeto.pranchas.indexOf(target);
        state.selectedItem = null;
        emit("renderAll");
      });

      grpList.appendChild(card);
    });

    grpEl.appendChild(head);
    grpEl.appendChild(grpList);
    list.appendChild(grpEl);
  }

  // Botão rápido caso existam pranchas desmarcadas ocultas pelo filtro
  if (filterMarkedActive && markedCount < pranchas.length && !q) {
    const hidden = pranchas.length - markedCount;
    const revBtn = document.createElement("button");
    revBtn.className = "xs";
    revBtn.style.width = "100%";
    revBtn.style.marginTop = "4px";
    revBtn.textContent = `Mostrar +${hidden} desmarcada(s)`;
    revBtn.onclick = () => {
      state.onlyMarked = false;
      renderSidebar();
    };
    list.appendChild(revBtn);
  }

  updateSelectionCount();
}

export function selecionarTodas(flag) {
  (state.projeto.pranchas || []).forEach(p => { p.selecionada = flag; });
  state.onlyMarked = Boolean(flag);
  if (flag && state.activePranchaIdx < 0 && (state.projeto.pranchas || []).length) {
    state.activePranchaIdx = 0;
  }
  ensureActivePranchaIsMarked();
  setDirty(true);
  salvarProjetoSilencioso();
  emit("renderAll");
  emit("toast", { msg: flag ? "Todas as pranchas marcadas." : "Todas as pranchas desmarcadas.", type: "ok" });
}

export function moverPrancha(idx, delta) {
  const ni = idx + delta;
  if (ni < 0 || ni >= state.projeto.pranchas.length) return;
  reordenarPrancha(idx, ni);
}

export function reordenarPrancha(fromIdx, toIdx) {
  const len = state.projeto.pranchas.length;
  if (fromIdx < 0 || fromIdx >= len || toIdx < 0 || toIdx >= len || fromIdx === toIdx) return;
  pushUndo();
  const activeId = getActivePrancha()?.id;
  const [item] = state.projeto.pranchas.splice(fromIdx, 1);
  state.projeto.pranchas.splice(toIdx, 0, item);
  if (activeId) {
    const newActive = state.projeto.pranchas.findIndex(p => p.id === activeId);
    if (newActive >= 0) state.activePranchaIdx = newActive;
  }
  ensureActivePranchaIsMarked();
  salvarProjetoSilencioso();
  emit("renderAll");
}

export function irParaPrancha(delta) {
  const marked = getMarkedIndices();
  if (marked.length <= 1) return;
  const curPos = marked.indexOf(state.activePranchaIdx);
  const safeCur = curPos >= 0 ? curPos : 0;
  const nextPos = Math.max(0, Math.min(marked.length - 1, safeCur + delta));
  if (nextPos === curPos) return;
  state.activePranchaIdx = marked[nextPos];
  state.selectedItem = null;
  emit("renderAll");
  const activeCard = document.querySelector(".thumb-card.active");
  activeCard?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

export function duplicarPrancha() {
  const p = getActivePrancha();
  if (!p) return;
  pushUndo();
  const clone = JSON.parse(JSON.stringify(p));
  clone.id = uid("prancha");
  clone.selecionada = true;
  clone.titulo = `${p.titulo || p.ambiente} (Cópia)`;
  state.projeto.pranchas.splice(state.activePranchaIdx + 1, 0, clone);
  state.activePranchaIdx += 1;
  state.selectedItem = null;
  emit("renderAll");
  emit("toast", { msg: "Prancha duplicada! Você já pode trocar a imagem de fundo.", type: "ok" });
}

export function novaPrancha() {
  pushUndo();
  const baseCli = state.projeto.cliente || getActivePrancha()?.carimbo?.cliente || "";
  const baseAmb = getActivePrancha()?.ambiente || "Ambiente";
  const np = {
    id: uid("prancha"),
    titulo: `${baseAmb} — Nova Prancha`,
    ambiente: baseAmb,
    areaPromob: "",
    tipoVista: "perspectiva",
    selecionada: true,
    fundo: { src: "", nome: "", origW: 0, origH: 0, fit: { ...PRINT_ZONE } },
    carimbo: { cliente: baseCli, ambiente: baseAmb, obs: "OBS: 100% MDF." },
    overlays: [],
    cotas: [],
    chamadas: []
  };
  const insertAt = state.activePranchaIdx >= 0 ? state.activePranchaIdx + 1 : state.projeto.pranchas.length;
  state.projeto.pranchas.splice(insertAt, 0, np);
  state.activePranchaIdx = insertAt;
  state.selectedItem = null;
  emit("renderAll");
}

export function excluirPrancha() {
  if (state.projeto.pranchas.length <= 1) {
    emit("toast", { msg: "É necessário manter pelo menos 1 prancha no projeto.", type: "warn" });
    return;
  }
  const atual = getActivePrancha() || state.projeto.pranchas[0];
  const delIdx = state.projeto.pranchas.indexOf(atual);
  emit("confirm", {
    title: "Excluir prancha",
    msg: `Deseja realmente excluir "${atual?.titulo || "esta prancha"}"? (Você pode desfazer com Ctrl+Z.)`,
    okLabel: "Excluir prancha",
    onOk: () => {
      pushUndo();
      state.projeto.pranchas.splice(delIdx, 1);
      ensureActivePranchaIsMarked();
      state.selectedItem = null;
      emit("renderAll");
      emit("toast", { msg: "Prancha excluída.", type: "ok" });
    }
  });
}
