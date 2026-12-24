/* Tela Inicial (Meus Clientes), isolamento por guia (?projeto=), Novo Cliente e Importação do Promob */

import { state, emit, setDirty, ensureActivePranchaIsMarked } from "./estado.js";
import { escapeHtml, getEmpresasOrigemOptions, getEmpresaTagMeta, iconSvg } from "./utils.js";
import {
  abrirProjetoPorCaminhoAPI,
  criarNovoProjetoAPI,
  escolherArquivoAPI,
  escolherPastaAPI,
  importarPromobAPI,
  importarPromobUploadAPI,
  listarProjetosRecentesAPI,
  listarRendersProjetoAPI,
  removerProjetoRecenteAPI,
  salvarProjetoSilencioso,
  uploadOrInlineAsset
} from "./api.js";
import {
  cloudCreateProjeto,
  cloudDeleteProjeto,
  cloudGetProjeto,
  cloudListProjetos,
  cloudPreloadSignedUrls,
  cloudRenameProjeto
} from "./cloud.js";
import { resetApresentacaoCache } from "./apresentacao.js";
import { ensureDocStructures, setActiveTab } from "./documentos.js";
import { syncOnlyMarkedState } from "./pranchas.js";
import { getOpenTaskCountsByClient, abrirAtividadesParaCliente, abrirModalEmpresas } from "./gestao.js";

const OPEN_TABS_KEY = "ed_open_client_tabs";
const CLI_VIEW_KEY = "ed_cli_view_mode";
const PROJECT_SCREENS = new Set(["apresentacao", "orcamento", "contrato", "detalhamento"]);

let _openTabsCache = null;

function _loadOpenTabs() {
  if (_openTabsCache) return _openTabsCache;
  try {
    const raw = localStorage.getItem(OPEN_TABS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    _openTabsCache = Array.isArray(parsed)
      ? parsed.filter(t => t && typeof t.id === "string" && t.id.trim())
      : [];
  } catch {
    _openTabsCache = [];
  }
  return _openTabsCache;
}

function _saveOpenTabs(tabs) {
  _openTabsCache = Array.isArray(tabs) ? tabs : [];
  try {
    localStorage.setItem(OPEN_TABS_KEY, JSON.stringify(_openTabsCache));
  } catch { /* ignore */ }
}

export function getActiveClientKey() {
  if (!state.hasProject) return "";
  return state.cloudMode ? String(state.cloudProjectId || "") : String(state.projectPath || "");
}

function _getActiveClientTab() {
  return PROJECT_SCREENS.has(state.activeTab) ? state.activeTab : "";
}

export function registrarGuiaClienteAtual(tabOverride = null) {
  const id = getActiveClientKey();
  if (!id) return;
  const tabs = _loadOpenTabs();
  const cliente = nomeDisplayCliente(state.projeto);
  const empresa = String(state.projeto?.empresa || "").trim();
  const lastTab = (tabOverride && PROJECT_SCREENS.has(tabOverride))
    ? tabOverride
    : (_getActiveClientTab() || "apresentacao");
  const idx = tabs.findIndex(t => t.id === id);
  if (idx >= 0) {
    tabs[idx] = { ...tabs[idx], cliente, empresa, lastTab };
  } else {
    tabs.push({ id, cliente, empresa, lastTab });
  }
  _saveOpenTabs(tabs);
}

export function atualizarGuiaAbaAtiva(tab) {
  if (!PROJECT_SCREENS.has(tab)) return;
  const id = getActiveClientKey();
  if (!id) return;
  const tabs = _loadOpenTabs();
  const idx = tabs.findIndex(t => t.id === id);
  if (idx >= 0) {
    tabs[idx].lastTab = tab;
    tabs[idx].cliente = nomeDisplayCliente(state.projeto);
    tabs[idx].empresa = String(state.projeto?.empresa || "").trim();
    _saveOpenTabs(tabs);
  } else {
    tabs.push({
      id,
      cliente: nomeDisplayCliente(state.projeto),
      empresa: String(state.projeto?.empresa || "").trim(),
      lastTab: tab
    });
    _saveOpenTabs(tabs);
  }
}

export function renderClientTabsBar() {
  const bar = document.getElementById("client-tabs-bar");
  if (!bar) return;
  const tabs = _loadOpenTabs();
  if (!tabs.length) {
    bar.style.display = "none";
    bar.innerHTML = "";
    return;
  }
  bar.style.display = "flex";
  const activeKey = getActiveClientKey();
  const inProjectView = PROJECT_SCREENS.has(state.activeTab);

  bar.innerHTML = tabs.map(t => {
    const isLoaded = Boolean(activeKey && t.id === activeKey);
    const isActive = isLoaded && inProjectView;
    const empMeta = getEmpresaTagMeta(t.empresa);
    const dotColor = empMeta ? empMeta.color : "";
    const showDirty = isLoaded && state.dirty;
    const titleTip = `${t.cliente || "Cliente"}${t.empresa ? ` · ${t.empresa}` : ""}${showDirty ? " (alterações não salvas)" : ""}`;
    return `
      <div class="client-tab ${isActive ? "active" : ""} ${isLoaded ? "is-loaded" : ""}"
           role="tab" aria-selected="${isActive ? "true" : "false"}"
           data-tab-id="${escapeHtml(t.id)}" title="${escapeHtml(titleTip)}">
        <span class="client-tab-dot" ${dotColor ? `style="background:${escapeHtml(dotColor)};"` : ""}></span>
        <span class="client-tab-name">${escapeHtml(t.cliente || "Cliente")}</span>
        ${showDirty ? `<span class="client-tab-dirty" title="Alterações pendentes de salvar"></span>` : ""}
        <button type="button" class="client-tab-close" data-close-id="${escapeHtml(t.id)}" title="Fechar guia" aria-label="Fechar guia de ${escapeHtml(t.cliente || "cliente")}">${iconSvg("x")}</button>
      </div>`;
  }).join("") + `
    <button type="button" class="client-tab-add" id="client-tab-add-btn" title="Abrir outro cliente (Meus Clientes)" aria-label="Abrir outro cliente">${iconSvg("plus")}</button>`;

  bar.querySelectorAll(".client-tab[data-tab-id]").forEach(el => {
    el.addEventListener("click", (e) => {
      if (e.target.closest(".client-tab-close")) return;
      const tid = el.dataset.tabId;
      if (!tid) return;
      const tabObj = _loadOpenTabs().find(x => x.id === tid);
      abrirClienteNoEditor(tid, tabObj?.lastTab || null);
    });
  });

  bar.querySelectorAll(".client-tab-close[data-close-id]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const tid = btn.dataset.closeId;
      if (tid) fecharGuiaCliente(tid);
    });
  });

  bar.querySelector("#client-tab-add-btn")?.addEventListener("click", () => {
    setActiveTab("clientes");
  });

  const activeEl = bar.querySelector(".client-tab.active");
  if (activeEl && typeof activeEl.scrollIntoView === "function") {
    try { activeEl.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch { /* ignore */ }
  }
}

export async function fecharGuiaCliente(id) {
  const tabs = _loadOpenTabs();
  const idx = tabs.findIndex(t => t.id === id);
  if (idx < 0) return;

  const activeKey = getActiveClientKey();
  const isClosingActive = Boolean(activeKey && id === activeKey);

  const executarFechamento = () => {
    const nextTabs = _loadOpenTabs().filter(t => t.id !== id);
    _saveOpenTabs(nextTabs);
    if (!isClosingActive) {
      renderClientTabsBar();
      if (state.activeTab === "clientes") _refreshClientesItemsOnly();
      return;
    }
    if (nextTabs.length > 0) {
      const nextIdx = Math.min(idx, nextTabs.length - 1);
      const nextTab = nextTabs[nextIdx];
      setDirty(false);
      abrirClienteNoEditor(nextTab.id, nextTab.lastTab || "apresentacao");
    } else {
      _resetParaHomeSemConfirm();
      renderClientTabsBar();
    }
  };

  if (isClosingActive && state.dirty) {
    if (state.cloudMode || state.serverMode) {
      try { await salvarProjetoSilencioso(); } catch { /* ignore */ }
    }
    if (state.dirty) {
      emit("confirm", {
        title: "Fechar guia do cliente",
        msg: "Há alterações não salvas neste cliente. Deseja fechar a guia mesmo assim?",
        onOk: executarFechamento
      });
      return;
    }
  }
  executarFechamento();
}

function _resetParaHomeSemConfirm() {
  state.hasProject = false;
  state.projectPath = "";
  state.cloudProjectId = "";
  state.projeto = {
    schemaVersion: "1.0",
    app: "StudioPlano",
    pastaProjeto: "",
    cliente: "",
    logo: { src: "", bgColor: "#545454" },
    pranchas: []
  };
  state.activePranchaIdx = -1;
  state.selectedItem = null;
  state.undoStack = [];
  state.redoStack = [];
  setDirty(false);
  resetApresentacaoCache();
  try {
    window.history.replaceState(null, "", "/");
  } catch { /* ignore */ }
  atualizarTituloPagina();
  emit("statusChanged");
  setActiveTab("clientes");
}

function nomeDisplayCliente(proj) {
  return String(proj?.orcamento?.cliente || proj?.cliente || proj?.contrato?.nome || "").trim() || "Cliente";
}

export function atualizarTituloPagina() {
  if (state.hasProject) {
    const cli = nomeDisplayCliente(state.projeto);
    document.title = `${cli} — StudioPlano`;
  } else {
    document.title = "Meus Clientes — StudioPlano";
  }
}

export async function abrirClienteNoEditor(projPath, abaInicial = null) {
  if (!projPath) return;
  const activeKey = getActiveClientKey();

  // Salva qual tela o cliente atual estava antes de trocar
  if (state.hasProject && activeKey) {
    const curScreen = _getActiveClientTab();
    if (curScreen) atualizarGuiaAbaAtiva(curScreen);
  }

  // Se já está carregado em memória, só troca de tela instantaneamente
  if (state.hasProject && activeKey && projPath === activeKey) {
    const existing = _loadOpenTabs().find(t => t.id === projPath);
    const destino = abaInicial || existing?.lastTab || (
      (state.projeto.pranchas?.length && !state.projeto.apresentacao) ? "detalhamento" : "apresentacao"
    );
    try {
      const targetUrl = state.cloudMode
        ? `/?projetoId=${encodeURIComponent(state.cloudProjectId)}`
        : `/?projeto=${encodeURIComponent(state.projectPath)}`;
      window.history.replaceState(null, "", targetUrl);
    } catch { /* ignore */ }
    registrarGuiaClienteAtual(destino);
    atualizarTituloPagina();
    setActiveTab(destino);
    renderClientTabsBar();
    return;
  }

  // Salva automaticamente alterações pendentes do cliente anterior antes de trocar
  if (state.hasProject && state.dirty && (state.cloudMode || state.serverMode)) {
    try {
      await salvarProjetoSilencioso();
    } catch { /* segue troca mesmo se falhar offline */ }
  }

  try {
    const res = state.cloudMode
      ? await cloudGetProjeto(projPath)
      : await abrirProjetoPorCaminhoAPI(projPath);
    if (!res.ok || !res.projeto) {
      emit("toast", { msg: res.error || "Não foi possível abrir o projeto.", type: "err" });
      return;
    }
    if (state.cloudMode) {
      await cloudPreloadSignedUrls(res.projeto, state.config);
      state.cloudProjectId = res.id || projPath;
    }
    state.projeto = res.projeto;
    state.projectPath = res.path || projPath;
    if (!state.cloudMode && !state.projeto.pastaProjeto && state.projectPath) {
      state.projeto.pastaProjeto = state.projectPath.replace(/[\\/][^\\/]+$/, "");
    }
    state.hasProject = true;
    state.activePranchaIdx = 0;
    state.selectedItem = null;
    state.undoStack = [];
    state.redoStack = [];
    setDirty(false);
    resetApresentacaoCache();

    try {
      const targetUrl = state.cloudMode
        ? `/?projetoId=${encodeURIComponent(state.cloudProjectId)}`
        : `/?projeto=${encodeURIComponent(state.projectPath)}`;
      window.history.replaceState(null, "", targetUrl);
    } catch { /* ignore */ }
    atualizarTituloPagina();

    ensureDocStructures();
    syncOnlyMarkedState();
    ensureActivePranchaIsMarked();
    emit("renderAll");
    emit("applyZoom");

    const existingTab = _loadOpenTabs().find(t => t.id === (state.cloudMode ? state.cloudProjectId : state.projectPath));
    const destino = abaInicial || existingTab?.lastTab || (
      (state.projeto.pranchas?.length && !state.projeto.apresentacao) ? "detalhamento" : "apresentacao"
    );
    registrarGuiaClienteAtual(destino);
    setActiveTab(destino);
    renderClientTabsBar();
    emit("toast", { msg: `Cliente "${nomeDisplayCliente(state.projeto)}" aberto.`, type: "ok" });
  } catch (err) {
    emit("toast", { msg: "Erro ao abrir cliente: " + err.message, type: "err" });
  }
}

export function fecharProjetoParaHome() {
  const ir = () => {
    _resetParaHomeSemConfirm();
    renderClientTabsBar();
  };

  if (state.hasProject && state.dirty) {
    emit("confirm", {
      title: "Voltar para Meus Clientes",
      msg: "Há alterações não salvas neste cliente. Deseja voltar mesmo assim?",
      onOk: ir
    });
  } else {
    ir();
  }
}

let filtroEmpresaClientes = "todas";
let cliSearchQuery = "";
let cliViewMode = (() => {
  try {
    const v = localStorage.getItem(CLI_VIEW_KEY);
    return v === "lista" ? "lista" : "cards";
  } catch {
    return "cards";
  }
})();
let _clientesListCache = [];
let _clientesPendMapCache = { byId: {}, byName: {} };

function _normEmp(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function abrirModalRenomearCliente({ id = "", nomeAtual = "", empresaAtual = "", isProjetoAberto = true, focoEmpresa = false } = {}) {
  document.getElementById("modal-rename-cliente")?.remove();
  const empInit = isProjetoAberto && empresaAtual === "" ? String(state.projeto?.empresa || "") : String(empresaAtual || "");
  const opts = getEmpresasOrigemOptions(state.config, [empInit]);
  const backdrop = document.createElement("div");
  backdrop.id = "modal-rename-cliente";
  backdrop.className = "modal-backdrop open";
  backdrop.innerHTML = `
    <div class="modal-card" style="max-width:460px;">
      <div class="modal-head">
        <h3>Cliente &amp; Empresa</h3>
        <button type="button" class="btn-icon-plain" id="ren-cli-x" aria-label="Fechar">${iconSvg("x")}</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:12px;">
        <label class="fld">
          <span>Nome do cliente</span>
          <input type="text" id="ren-cli-nome" value="${escapeHtml(nomeAtual || "")}" placeholder="Ex.: Condomínio — Arq. Giovana Rossatto">
        </label>
        <div class="fld">
          <span>Empresa / Origem</span>
          <div class="emp-quick-chips" id="ren-cli-emp-chips">
            ${opts.map(o => `<button type="button" class="emp-quick-chip ${_normEmp(empInit) === _normEmp(o) ? "active" : ""}" data-emp="${escapeHtml(o)}">${escapeHtml(o)}</button>`).join("")}
            <button type="button" class="emp-quick-chip emp-quick-clear" data-emp="">Limpar</button>
          </div>
          <input type="text" id="ren-cli-empresa" value="${escapeHtml(empInit)}" placeholder="Selecione acima ou digite outra empresa...">
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text);cursor:pointer;">
          <input type="checkbox" id="ren-cli-sync" checked>
          <span>Atualizar nome também no Orçamento, Contrato e Detalhamento</span>
        </label>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn-outline btn-sm" id="ren-cli-cancel">Cancelar</button>
        <button type="button" class="btn-primary btn-sm" id="ren-cli-save">Salvar</button>
      </div>
    </div>`;
  document.body.appendChild(backdrop);

  const inp = backdrop.querySelector("#ren-cli-nome");
  const inpEmp = backdrop.querySelector("#ren-cli-empresa");
  const chkSync = backdrop.querySelector("#ren-cli-sync");
  const btnSave = backdrop.querySelector("#ren-cli-save");

  const syncChips = () => {
    const cur = _normEmp(inpEmp?.value || "");
    backdrop.querySelectorAll("#ren-cli-emp-chips .emp-quick-chip").forEach(b => {
      const bv = _normEmp(b.dataset.emp || "");
      b.classList.toggle("active", Boolean(bv && bv === cur));
    });
  };
  backdrop.querySelectorAll("#ren-cli-emp-chips .emp-quick-chip").forEach(b => {
    b.addEventListener("click", () => {
      if (inpEmp) inpEmp.value = b.dataset.emp || "";
      syncChips();
    });
  });
  inpEmp?.addEventListener("input", syncChips);

  const close = () => {
    window.removeEventListener("keydown", onKey, true);
    backdrop.remove();
  };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
  };
  window.addEventListener("keydown", onKey, true);

  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  backdrop.querySelector("#ren-cli-x")?.addEventListener("click", close);
  backdrop.querySelector("#ren-cli-cancel")?.addEventListener("click", close);

  const confirmar = async () => {
    const novoNome = String(inp?.value || "").trim();
    const novaEmpresa = String(inpEmp?.value || "").trim();
    if (!novoNome) {
      emit("toast", { msg: "Digite um nome para o cliente.", type: "warn" });
      inp?.focus();
      return;
    }
    const sincronizar = !!chkSync?.checked;
    if (btnSave) { btnSave.disabled = true; btnSave.textContent = "Salvando..."; }
    try {
      if (isProjetoAberto) {
        const oldName = String(state.projeto.cliente || state.projeto.orcamento?.cliente || "").trim();
        state.projeto.cliente = novoNome;
        state.projeto.empresa = novaEmpresa;
        if (sincronizar) {
          if (state.projeto.orcamento) state.projeto.orcamento.cliente = novoNome;
          if (state.projeto.contrato && (!state.projeto.contrato.nome || state.projeto.contrato.nome === oldName)) {
            state.projeto.contrato.nome = novoNome;
          }
          for (const p of (state.projeto.pranchas || [])) {
            if (p?.carimbo && (!p.carimbo.cliente || p.carimbo.cliente === oldName)) {
              p.carimbo.cliente = novoNome;
            }
          }
        }
        atualizarGuiaAbaAtiva(state.activeTab);
        renderClientTabsBar();
        atualizarTituloPagina();
        emit("statusChanged");
        emit("renderAll");
        setDirty(true);
        await salvarProjetoSilencioso();
        if (state.activeTab === "orcamento") {
          const orcInp = document.getElementById("orc-cliente");
          if (orcInp && sincronizar) {
            orcInp.value = novoNome;
            orcInp.dispatchEvent(new Event("input", { bubbles: true }));
          }
        } else if (state.activeTab === "contrato") {
          const conInp = document.getElementById("con-nome");
          if (conInp && sincronizar && (!conInp.value || conInp.value === oldName)) {
            conInp.value = novoNome;
            conInp.dispatchEvent(new Event("input", { bubbles: true }));
          }
        } else if (state.activeTab === "clientes") {
          renderClientesHome();
        }
      } else if (id) {
        const res = await cloudRenameProjeto(id, novoNome, sincronizar, novaEmpresa);
        if (!res.ok) {
          emit("toast", { msg: res.error || "Não foi possível salvar.", type: "err" });
          if (btnSave) { btnSave.disabled = false; btnSave.textContent = "Salvar"; }
          return;
        }
        if (state.hasProject && state.cloudProjectId === id && res.projeto) {
          state.projeto = res.projeto;
          atualizarTituloPagina();
          emit("statusChanged");
        }
        const openTabs = _loadOpenTabs();
        const tIdx = openTabs.findIndex(t => t.id === id);
        if (tIdx >= 0) {
          openTabs[tIdx].cliente = novoNome;
          openTabs[tIdx].empresa = novaEmpresa;
          _saveOpenTabs(openTabs);
        }
        renderClientTabsBar();
        renderClientesHome();
      }
      close();
      const empTxt = novaEmpresa ? ` • ${novaEmpresa}` : "";
      emit("toast", { msg: `Cliente atualizado: "${novoNome}"${empTxt}.`, type: "ok" });
    } catch (err) {
      emit("toast", { msg: "Erro ao salvar: " + (err?.message || err), type: "err" });
      if (btnSave) { btnSave.disabled = false; btnSave.textContent = "Salvar"; }
    }
  };

  btnSave?.addEventListener("click", confirmar);
  inp?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); confirmar(); }
  });
  inpEmp?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); confirmar(); }
  });
  setTimeout(() => {
    if (focoEmpresa && inpEmp) { inpEmp.focus(); inpEmp.select(); }
    else { inp?.focus(); inp?.select(); }
  }, 30);
}

function _bindClientesItemActions(wrap) {
  wrap.querySelectorAll(".cli-emp-tag").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      abrirModalRenomearCliente({
        id: btn.dataset.id || "",
        nomeAtual: btn.dataset.nome || "",
        empresaAtual: btn.dataset.empresa || "",
        isProjetoAberto: state.hasProject && state.cloudProjectId === (btn.dataset.id || ""),
        focoEmpresa: true
      });
    });
  });

  wrap.querySelectorAll(".cli-pend-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      abrirAtividadesParaCliente(btn.dataset.cliente || "");
    });
  });

  wrap.querySelectorAll(".cli-open-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const tid = btn.dataset.path;
      const existing = _loadOpenTabs().find(t => t.id === tid);
      abrirClienteNoEditor(tid, existing?.lastTab || null);
    });
  });

  wrap.querySelectorAll(".cli-rename-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      abrirModalRenomearCliente({
        id: btn.dataset.id || "",
        nomeAtual: btn.dataset.nome || "",
        empresaAtual: btn.dataset.empresa || "",
        isProjetoAberto: state.hasProject && state.cloudProjectId === (btn.dataset.id || "")
      });
    });
  });

  wrap.querySelectorAll(".cli-rm-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const targetId = btn.dataset.path || "";
      const removerGuiaSeExistir = () => {
        const nextTabs = _loadOpenTabs().filter(t => t.id !== targetId);
        _saveOpenTabs(nextTabs);
        if (getActiveClientKey() === targetId) {
          state.hasProject = false;
          state.cloudProjectId = "";
          state.projectPath = "";
          setDirty(false);
          try { window.history.replaceState(null, "", "/"); } catch { /* ignore */ }
          atualizarTituloPagina();
          emit("statusChanged");
        }
        renderClientTabsBar();
      };

      if (state.cloudMode) {
        emit("confirm", {
          title: "Excluir cliente da nuvem?",
          msg: `Tem certeza que deseja excluir "${btn.dataset.nome || "este cliente"}"? Essa ação remove o projeto do banco de dados da loja.`,
          okLabel: "Excluir",
          onOk: async () => {
            await cloudDeleteProjeto(targetId);
            removerGuiaSeExistir();
            emit("toast", { msg: "Cliente excluído.", type: "ok" });
            renderClientesHome();
          }
        });
        return;
      }
      await removerProjetoRecenteAPI(targetId);
      removerGuiaSeExistir();
      renderClientesHome();
    });
  });
}

function _getClientesFiltradosOrdenados() {
  const q = _normEmp(cliSearchQuery);
  return _clientesListCache
    .filter(p => {
      if (filtroEmpresaClientes !== "todas") {
        const k = _normEmp(p.empresa);
        if (filtroEmpresaClientes === "__sem__") {
          if (k) return false;
        } else if (k !== filtroEmpresaClientes) {
          return false;
        }
      }
      if (q) {
        const nomeMatch = _normEmp(p.cliente).includes(q);
        const empMatch = _normEmp(p.empresa).includes(q);
        if (!nomeMatch && !empMatch) return false;
      }
      return true;
    })
    .slice()
    .sort((a, b) => String(a.cliente || "").localeCompare(String(b.cliente || ""), "pt-BR", { sensitivity: "base" }));
}

function _refreshClientesItemsOnly() {
  const wrap = document.getElementById("cli-list-wrap");
  if (!wrap) return;
  const openIds = new Set(_loadOpenTabs().map(t => t.id));
  const listaFiltrada = _getClientesFiltradosOrdenados();
  const pendMap = _clientesPendMapCache || { byId: {}, byName: {} };

  wrap.className = cliViewMode === "lista" ? "clientes-list-wrap" : "clientes-grid";

  if (!listaFiltrada.length) {
    wrap.innerHTML = `
      <div class="empty-state" style="grid-column:1 / -1;">
        ${iconSvg("users")}
        <span>Nenhum cliente encontrado${cliSearchQuery ? ` para "${escapeHtml(cliSearchQuery)}"` : " para este filtro de empresa"}.</span>
      </div>`;
    return;
  }

  if (cliViewMode === "lista") {
    const rowsHtml = listaFiltrada.map(p => {
      const pid = p.id || p.path;
      const isOpenTab = openIds.has(pid);
      const empMeta = getEmpresaTagMeta(p.empresa);
      const empTagHtml = empMeta
        ? `<button type="button" class="emp-tag cli-emp-tag" data-id="${escapeHtml(p.id || "")}" data-nome="${escapeHtml(p.cliente || "Cliente")}" data-empresa="${escapeHtml(p.empresa || "")}" style="color:${empMeta.color};background:${empMeta.bg};border-color:${empMeta.border};" title="Clique para alterar a empresa">${escapeHtml(empMeta.label)}</button>`
        : (state.cloudMode
          ? `<button type="button" class="emp-tag emp-tag-empty cli-emp-tag" data-id="${escapeHtml(p.id || "")}" data-nome="${escapeHtml(p.cliente || "Cliente")}" data-empresa="" title="Clique para definir a empresa">+ Empresa</button>`
          : `<span style="color:var(--text-muted);font-size:12px;">—</span>`);
      const normName = _normEmp(p.cliente);
      const pendCount = Math.max(
        pendMap?.byId?.[p.id || ""] || 0,
        pendMap?.byName?.[normName] || 0
      );
      const pendHtml = pendCount > 0
        ? `<button type="button" class="pill-tag pill-pendencia cli-pend-btn" data-cliente="${escapeHtml(p.cliente || "")}" title="Ver atividades pendentes deste cliente">${pendCount} pendência${pendCount === 1 ? "" : "s"}</button>`
        : `<span style="color:var(--text-muted);font-size:12px;">—</span>`;
      const resumo = `${Number(p.slidesCount || 0)} slides · ${Number(p.orcamentoCount || 0)} itens · ${Number(p.pranchasCount || 0)} pranchas`;
      return `
        <tr class="${isOpenTab ? "is-open-tab" : ""}">
          <td>
            <div class="cli-list-name-cell">
              <button type="button" class="cli-list-name-btn cli-open-btn" data-path="${escapeHtml(pid)}" ${p.existe ? "" : "disabled"}>${escapeHtml(p.cliente || "Cliente")}</button>
              ${isOpenTab ? `<span class="pill-tag pill-open-tab">Guia aberta</span>` : ""}
              ${!p.existe ? `<span class="pill-tag pill-warn">Pasta não encontrada</span>` : ""}
            </div>
          </td>
          <td>${empTagHtml}</td>
          <td class="cli-list-resumo">${resumo}</td>
          <td>${pendHtml}</td>
          <td class="cli-list-date">${escapeHtml(p.atualizadoEm || "—")}</td>
          <td class="num">
            <div class="cli-list-acts">
              <button type="button" class="btn-primary btn-xs cli-open-btn" data-path="${escapeHtml(pid)}" ${p.existe ? "" : "disabled"}>${isOpenTab ? "Ir para guia" : "Abrir"}</button>
              ${state.cloudMode ? `<button type="button" class="btn-outline btn-xs cli-rename-btn" data-id="${escapeHtml(p.id || "")}" data-nome="${escapeHtml(p.cliente || "Cliente")}" data-empresa="${escapeHtml(p.empresa || "")}" title="Alterar nome ou empresa">${iconSvg("edit")}</button>` : ""}
              <button type="button" class="btn-outline btn-xs cli-rm-btn" data-path="${escapeHtml(pid)}" data-nome="${escapeHtml(p.cliente || "Cliente")}" title="${state.cloudMode ? "Excluir projeto da nuvem" : "Remover da lista de recentes (não apaga arquivos)"}">${iconSvg(state.cloudMode ? "trash" : "x")}</button>
            </div>
          </td>
        </tr>`;
    }).join("");

    wrap.innerHTML = `
      <div class="table-scroll">
        <table class="cli-list-table">
          <thead>
            <tr>
              <th>Cliente (A → Z)</th>
              <th>Empresa</th>
              <th>Resumo</th>
              <th>Pendências</th>
              <th>Atualizado</th>
              <th class="num">Ações</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
  } else {
    wrap.innerHTML = listaFiltrada.map((p, idx) => {
      const pid = p.id || p.path;
      const isOpenTab = openIds.has(pid);
      const statusBadge = p.existe
        ? (isOpenTab
          ? `<span class="pill-tag pill-open-tab">Guia aberta</span>`
          : `<span class="pill-tag pill-ok">${state.cloudMode ? "Nuvem" : "Pronto"}</span>`)
        : `<span class="pill-tag pill-warn">Pasta não encontrada</span>`;
      const empMeta = getEmpresaTagMeta(p.empresa);
      const empTagHtml = empMeta
        ? `<button type="button" class="emp-tag cli-emp-tag" data-id="${escapeHtml(p.id || "")}" data-nome="${escapeHtml(p.cliente || "Cliente")}" data-empresa="${escapeHtml(p.empresa || "")}" style="color:${empMeta.color};background:${empMeta.bg};border-color:${empMeta.border};" title="Clique para alterar a empresa">${escapeHtml(empMeta.label)}</button>`
        : (state.cloudMode
          ? `<button type="button" class="emp-tag emp-tag-empty cli-emp-tag" data-id="${escapeHtml(p.id || "")}" data-nome="${escapeHtml(p.cliente || "Cliente")}" data-empresa="" title="Clique para definir a empresa">+ Empresa</button>`
          : "");
      const normName = _normEmp(p.cliente);
      const pendCount = Math.max(
        pendMap?.byId?.[p.id || ""] || 0,
        pendMap?.byName?.[normName] || 0
      );
      const pendPill = pendCount > 0
        ? `<button type="button" class="pill-tag pill-pendencia cli-pend-btn" data-cliente="${escapeHtml(p.cliente || "")}" title="Ver atividades pendentes deste cliente">${pendCount} pendência${pendCount === 1 ? "" : "s"}</button>`
        : "";
      return `
        <article class="cliente-card ${isOpenTab ? "is-open-tab" : ""}" data-idx="${idx}">
          <div class="cliente-card-top">
            <div class="cliente-icon">${iconSvg("users")}</div>
            <div class="cliente-card-info">
              <div class="cliente-card-title">${escapeHtml(p.cliente || "Cliente")}</div>
              <div class="cliente-card-path" title="${escapeHtml(p.pastaProjeto || p.path)}">${escapeHtml(p.atualizadoEm || p.pastaProjeto || p.path)}</div>
            </div>
            ${statusBadge}
          </div>
          <div class="cliente-card-meta">
            ${empTagHtml}
            <span class="pill-tag">${Number(p.slidesCount || 0)} slides</span>
            <span class="pill-tag">${Number(p.orcamentoCount || 0)} itens no orçamento</span>
            <span class="pill-tag">${Number(p.pranchasCount || 0)} pranchas</span>
            ${pendPill}
          </div>
          <div class="cliente-card-actions">
            <button type="button" class="btn-primary btn-sm cli-open-btn" data-path="${escapeHtml(pid)}" ${p.existe ? "" : "disabled"}>${isOpenTab ? "Ir para guia" : "Abrir"}</button>
            ${state.cloudMode ? `<button type="button" class="btn-outline btn-xs cli-rename-btn" data-id="${escapeHtml(p.id || "")}" data-nome="${escapeHtml(p.cliente || "Cliente")}" data-empresa="${escapeHtml(p.empresa || "")}" title="Alterar nome ou empresa">${iconSvg("edit")}</button>` : ""}
            <button type="button" class="btn-outline btn-xs cli-rm-btn" data-path="${escapeHtml(pid)}" data-nome="${escapeHtml(p.cliente || "Cliente")}" title="${state.cloudMode ? "Excluir projeto da nuvem" : "Remover da lista de recentes (não apaga arquivos)"}">${iconSvg(state.cloudMode ? "trash" : "x")}</button>
          </div>
        </article>`;
    }).join("");
  }

  _bindClientesItemActions(wrap);
}

export async function renderClientesHome() {
  const root = document.getElementById("view-clientes");
  if (!root) return;

  root.innerHTML = `
    <div class="doc-page-container">
      <section class="page-hero">
        <div class="hero-copy">
          <div class="hero-eyebrow">INÍCIO • GESTÃO DE CLIENTES</div>
          <h1 class="hero-title">Meus Clientes</h1>
          <p class="hero-sub">Abra um projeto existente ou comece um novo cliente direto pela Apresentação e Orçamento — os clientes abertos ficam em guias no topo para você alternar sem abrir várias janelas.</p>
        </div>
        <div class="hero-actions">
          <button type="button" class="btn-outline btn-sm" id="cli-btn-abrir-json">${iconSvg("folderOpen")}<span>Abrir arquivo (.json)</span></button>
          <button type="button" class="btn-primary" id="cli-btn-novo">${iconSvg("folderPlus")}<span>+ Novo Cliente</span></button>
        </div>
      </section>

      <div class="doc-card">
        <div class="doc-card-head">
          <span>Clientes (Ordem alfabética)</span>
          <span class="badge-chip" id="cli-hint-tabs">Dica: cada cliente aberto vira uma guia no topo</span>
        </div>
        <div id="cli-emp-filter" class="emp-filter-bar" style="display:none;"></div>
        <div class="cli-toolbar" id="cli-toolbar" style="display:none;">
          <div class="cli-search-wrap">
            ${iconSvg("search")}
            <input type="search" id="cli-search" placeholder="Buscar cliente ou empresa..." value="${escapeHtml(cliSearchQuery)}" autocomplete="off">
          </div>
          <div class="cli-toolbar-right">
            <span class="cli-sort-pill">Ordem: A → Z</span>
            <div class="seg-toggle" role="tablist" aria-label="Modo de visualização dos clientes">
              <button type="button" class="seg-btn ${cliViewMode === "cards" ? "active" : ""}" data-cview="cards" title="Ver como cards">${iconSvg("grid")}<span>Cards</span></button>
              <button type="button" class="seg-btn ${cliViewMode === "lista" ? "active" : ""}" data-cview="lista" title="Ver como lista compacta">${iconSvg("list")}<span>Lista</span></button>
            </div>
          </div>
        </div>
        <div id="cli-list-wrap" class="${cliViewMode === "lista" ? "clientes-list-wrap" : "clientes-grid"}">
          <div class="empty-state"><span>Carregando clientes...</span></div>
        </div>
      </div>
    </div>`;

  document.getElementById("cli-btn-abrir-json")?.addEventListener("click", () => {
    document.getElementById("file-json")?.click();
  });
  document.getElementById("cli-btn-novo")?.addEventListener("click", abrirModalNovoCliente);

  const wrap = document.getElementById("cli-list-wrap");
  if (!state.serverMode && !state.cloudMode) {
    if (wrap) {
      wrap.innerHTML = `<div class="empty-state">${iconSvg("folderOpen")}<span>Modo offline ativo. Clique em <b>Abrir arquivo (.json)</b> acima para carregar um projeto.</span></div>`;
    }
    return;
  }

  try {
    const [listaRaw, pendMap] = await Promise.all([
      state.cloudMode
        ? cloudListProjetos()
        : listarProjetosRecentesAPI().then(r => (r.ok ? r.projetos || [] : [])),
      getOpenTaskCountsByClient().catch(() => ({ byId: {}, byName: {} }))
    ]);
    const lista = listaRaw || [];
    _clientesListCache = lista;
    _clientesPendMapCache = pendMap || { byId: {}, byName: {} };
    if (!wrap) return;
    if (!lista.length) {
      wrap.innerHTML = `
        <div class="empty-state" style="grid-column:1 / -1;">
          ${iconSvg("users")}
          <span>Nenhum cliente cadastrado ainda. Clique em <b>+ Novo Cliente</b> para começar pela Apresentação e Orçamento.</span>
        </div>`;
      return;
    }

    // Barra de filtro rápido por empresa (DF, Studio Z, Meu, extras, Sem empresa)
    const filterBar = document.getElementById("cli-emp-filter");
    const extrasLista = lista.map(x => String(x.empresa || "").trim()).filter(Boolean);
    const empOpts = getEmpresasOrigemOptions(state.config, extrasLista);
    const countByEmp = new Map();
    let countSemEmp = 0;
    for (const p of lista) {
      const k = _normEmp(p.empresa);
      if (!k) countSemEmp += 1;
      else countByEmp.set(k, (countByEmp.get(k) || 0) + 1);
    }
    if (filterBar) {
      filterBar.style.display = "flex";
      const btns = [
        `<button type="button" class="emp-filter-btn ${filtroEmpresaClientes === "todas" ? "active" : ""}" data-emp-filter="todas">Todas (${lista.length})</button>`
      ];
      for (const opt of empOpts) {
        const k = _normEmp(opt);
        const cnt = countByEmp.get(k) || 0;
        const meta = getEmpresaTagMeta(opt);
        const active = filtroEmpresaClientes === k;
        const styleStr = active && meta ? `background:${meta.bg};color:${meta.color};border-color:${meta.border};` : "";
        btns.push(`<button type="button" class="emp-filter-btn ${active ? "active" : ""}" data-emp-filter="${escapeHtml(k)}" style="${styleStr}">${escapeHtml(opt)} (${cnt})</button>`);
      }
      if (countSemEmp > 0) {
        btns.push(`<button type="button" class="emp-filter-btn ${filtroEmpresaClientes === "__sem__" ? "active" : ""}" data-emp-filter="__sem__">Sem empresa (${countSemEmp})</button>`);
      }
      btns.push(`<button type="button" class="emp-filter-btn emp-filter-edit" id="cli-btn-empresas" style="border-style:dashed;gap:5px;" title="Adicionar, renomear ou remover empresas">${iconSvg("edit")}<span>Editar empresas</span></button>`);
      filterBar.innerHTML = btns.join("");
      filterBar.querySelectorAll(".emp-filter-btn[data-emp-filter]").forEach(b => {
        b.addEventListener("click", () => {
          filtroEmpresaClientes = b.dataset.empFilter || "todas";
          filterBar.querySelectorAll(".emp-filter-btn[data-emp-filter]").forEach(el => {
            const isAct = el.dataset.empFilter === filtroEmpresaClientes;
            el.classList.toggle("active", isAct);
            if (!isAct) el.removeAttribute("style");
          });
          const curOpt = empOpts.find(o => _normEmp(o) === filtroEmpresaClientes);
          if (curOpt) {
            const meta = getEmpresaTagMeta(curOpt);
            const activeBtn = filterBar.querySelector(`.emp-filter-btn[data-emp-filter="${filtroEmpresaClientes}"]`);
            if (activeBtn && meta) {
              activeBtn.style.background = meta.bg;
              activeBtn.style.color = meta.color;
              activeBtn.style.borderColor = meta.border;
            }
          }
          _refreshClientesItemsOnly();
        });
      });
      filterBar.querySelector("#cli-btn-empresas")?.addEventListener("click", () => {
        abrirModalEmpresas(() => renderClientesHome());
      });
    }

    const toolbar = document.getElementById("cli-toolbar");
    if (toolbar) {
      toolbar.style.display = "flex";
      const searchInp = document.getElementById("cli-search");
      searchInp?.addEventListener("input", (e) => {
        cliSearchQuery = e.target.value || "";
        _refreshClientesItemsOnly();
      });
      toolbar.querySelectorAll("[data-cview]").forEach(btn => {
        btn.addEventListener("click", () => {
          const next = btn.dataset.cview === "lista" ? "lista" : "cards";
          cliViewMode = next;
          try { localStorage.setItem(CLI_VIEW_KEY, next); } catch { /* ignore */ }
          toolbar.querySelectorAll("[data-cview]").forEach(b => b.classList.toggle("active", b.dataset.cview === next));
          _refreshClientesItemsOnly();
        });
      });
    }

    _refreshClientesItemsOnly();
  } catch (err) {
    if (wrap) wrap.innerHTML = `<div class="doc-alert err">Erro ao carregar clientes: ${escapeHtml(err.message)}</div>`;
  }
}

export function abrirModalNovoCliente() {
  const modal = document.getElementById("modal-novo-cliente");
  if (!modal) return;
  const inpCli = document.getElementById("nc-cliente");
  const inpEmp = document.getElementById("nc-empresa");
  const inpPasta = document.getElementById("nc-pasta");
  const pastaWrap = document.getElementById("nc-pasta-wrap");
  if (inpCli) inpCli.value = "";
  if (inpEmp) inpEmp.value = "";
  if (inpPasta) inpPasta.value = "";
  if (pastaWrap) pastaWrap.style.display = state.cloudMode ? "none" : "";
  const chipsWrap = modal.querySelector("#nc-empresa-chips");
  if (chipsWrap) {
    const ncOpts = getEmpresasOrigemOptions(state.config);
    chipsWrap.innerHTML = ncOpts.map(o => `<button type="button" class="emp-quick-chip" data-emp="${escapeHtml(o)}">${escapeHtml(o)}</button>`).join("");
  }
  const syncNcChips = () => {
    const cur = _normEmp(inpEmp?.value || "");
    modal.querySelectorAll("#nc-empresa-chips .emp-quick-chip").forEach(b => {
      b.classList.toggle("active", Boolean(cur && _normEmp(b.dataset.emp || "") === cur));
    });
  };
  modal.querySelectorAll("#nc-empresa-chips .emp-quick-chip").forEach(b => {
    b.onclick = () => {
      if (inpEmp) inpEmp.value = b.dataset.emp || "";
      syncNcChips();
    };
  });
  if (inpEmp) inpEmp.oninput = syncNcChips;
  syncNcChips();
  modal.classList.add("open");
  inpCli?.focus();

  const btnBrowse = document.getElementById("nc-btn-browse");
  const btnCancel = document.getElementById("nc-btn-cancel");
  const btnCreate = document.getElementById("nc-btn-create");

  btnBrowse.onclick = async () => {
    const res = await escolherPastaAPI(inpPasta?.value || "", "Escolha a pasta do cliente");
    if (res.ok && res.path) {
      if (inpPasta) inpPasta.value = res.path;
      if (inpCli && !inpCli.value.trim()) {
        const nomePasta = res.path.split(/[\\/]/).filter(Boolean).pop() || "";
        inpCli.value = nomePasta.replace(/^\d+[-_\s]*/, "").trim();
      }
    }
  };
  btnCancel.onclick = () => modal.classList.remove("open");
  btnCreate.onclick = async () => {
    const cliente = (inpCli?.value || "").trim();
    const empresa = (inpEmp?.value || "").trim();
    const pasta = (inpPasta?.value || "").trim();
    if (!cliente) {
      emit("toast", { msg: "Informe o nome do cliente.", type: "warn" });
      inpCli?.focus();
      return;
    }
    if (!state.cloudMode && !pasta) {
      emit("toast", { msg: "Informe a pasta do cliente.", type: "warn" });
      inpPasta?.focus();
      return;
    }
    btnCreate.disabled = true;
    const oldTxt = btnCreate.textContent;
    btnCreate.textContent = "Criando...";
    try {
      const res = state.cloudMode
        ? await cloudCreateProjeto(cliente, null, empresa)
        : await criarNovoProjetoAPI(cliente, pasta, empresa);
      if (!res.ok) {
        emit("toast", { msg: res.error || "Erro ao criar projeto.", type: "err" });
        return;
      }
      modal.classList.remove("open");
      await abrirClienteNoEditor(res.id || res.path, "apresentacao");
    } catch (err) {
      emit("toast", { msg: "Erro ao criar cliente: " + err.message, type: "err" });
    } finally {
      btnCreate.disabled = false;
      btnCreate.textContent = oldTxt;
    }
  };
}

export async function abrirModalImportarPromob() {
  if ((!state.serverMode && !state.cloudMode) || !state.hasProject) {
    emit("toast", { msg: "Abra um cliente antes de importar do Promob.", type: "warn" });
    return;
  }
  const modal = document.getElementById("modal-importar-promob");
  if (!modal) return;

  const localFields = document.getElementById("ip-local-fields");
  const cloudFields = document.getElementById("ip-cloud-fields");
  if (localFields) localFields.style.display = state.cloudMode ? "none" : "flex";
  if (cloudFields) cloudFields.style.display = state.cloudMode ? "flex" : "none";

  const prevCount = (state.projeto.pranchas || []).length;
  const modoWrap = document.getElementById("ip-modo-wrap");
  const radioAdd = document.getElementById("ip-modo-add");
  const radioReplace = document.getElementById("ip-modo-replace");
  const modoCount = document.getElementById("ip-modo-count");
  if (modoWrap) {
    modoWrap.style.display = prevCount > 0 ? "flex" : "none";
  }
  if (radioAdd) radioAdd.checked = true;
  if (radioReplace && prevCount === 0) radioReplace.checked = true;
  if (modoCount) modoCount.textContent = `(mantém as ${prevCount} prancha(s) já existentes)`;

  // Sugestões de ambientes do Orçamento / pranchas atuais
  const dl = document.getElementById("ip-ambientes-datalist");
  if (dl) {
    const names = new Set();
    (state.projeto.orcamento?.itens || []).forEach(it => {
      const nm = String(it?.ambiente || it?.titulo || "").trim();
      if (nm) names.add(nm);
    });
    (state.projeto.pranchas || []).forEach(pr => {
      const nm = String(pr?.ambiente || "").trim();
      if (nm) names.add(nm);
    });
    dl.innerHTML = Array.from(names).map(n => `<option value="${escapeHtml(n)}"></option>`).join("");
  }

  const inpAmbFiltro = document.getElementById("ip-ambiente-filtro");
  const chkFiltrarPrints = document.getElementById("ip-filtrar-prints");
  const chkOrc = document.getElementById("ip-usar-orc");
  const btnRun = document.getElementById("ip-btn-run");
  if (inpAmbFiltro) inpAmbFiltro.value = "";
  if (chkFiltrarPrints) chkFiltrarPrints.checked = true;
  if (chkOrc) chkOrc.checked = true;

  const getSelectedMode = () => (prevCount > 0 && radioAdd?.checked) ? "adicionar" : "substituir";
  document.getElementById("ip-btn-cancel").onclick = () => modal.classList.remove("open");
  modal.classList.add("open");

  if (state.cloudMode) {
    const inpSavFile = document.getElementById("ip-sav-file");
    const inpSavInfo = document.getElementById("ip-sav-file-info");
    const inpPrintsFiles = document.getElementById("ip-prints-files");
    if (inpSavFile) inpSavFile.value = "";
    if (inpPrintsFiles) inpPrintsFiles.value = "";
    if (inpSavInfo) {
      inpSavInfo.textContent = "Você pode selecionar 1 arquivo da casa inteira ou vários arquivos separados por ambiente (ex.: Cozinha.promob, Suíte.promob).";
    }
    if (inpSavFile) {
      inpSavFile.onchange = () => {
        const fs = Array.from(inpSavFile.files || []);
        if (!inpSavInfo) return;
        if (!fs.length) {
          inpSavInfo.textContent = "Você pode selecionar 1 arquivo da casa inteira ou vários arquivos separados por ambiente.";
        } else if (fs.length === 1) {
          inpSavInfo.textContent = `1 arquivo selecionado: ${fs[0].name}`;
        } else {
          const preview = fs.slice(0, 4).map(f => f.name).join(", ");
          inpSavInfo.textContent = `${fs.length} arquivos selecionados: ${preview}${fs.length > 4 ? ` (+${fs.length - 4})` : ""}`;
        }
      };
    }

    btnRun.onclick = async () => {
      const savFiles = Array.from(inpSavFile?.files || []);
      if (!savFiles.length) {
        emit("toast", { msg: "Selecione pelo menos um arquivo .sav ou .promob.", type: "warn" });
        return;
      }
      const modo = getSelectedMode();
      const ambienteFiltro = (inpAmbFiltro?.value || "").trim();
      const filtrarPrints = Boolean(chkFiltrarPrints?.checked);
      btnRun.disabled = true;
      const oldTxt = btnRun.textContent;
      btnRun.textContent = "Enviando e processando...";
      try {
        const readAsB64 = (file) => new Promise((res, rej) => {
          const rd = new FileReader();
          rd.onload = () => {
            const raw = String(rd.result || "");
            const idxComma = raw.indexOf(",");
            res(idxComma >= 0 ? raw.slice(idxComma + 1) : raw);
          };
          rd.onerror = rej;
          rd.readAsDataURL(file);
        });

        const savPayloads = [];
        for (const sf of savFiles) {
          savPayloads.push({ name: sf.name, base64: await readAsB64(sf) });
        }

        const printFiles = Array.from(inpPrintsFiles?.files || []);
        const uploadedPrints = [];
        for (let i = 0; i < printFiles.length; i++) {
          btnRun.textContent = `Enviando print ${i + 1}/${printFiles.length}...`;
          const f = printFiles[i];
          const asset = await uploadOrInlineAsset(f);
          uploadedPrints.push({ nome: f.name, src: asset.src, w: asset.w, h: asset.h });
        }

        // Agrupar em lotes <= 2.8MB base64 para nunca exceder o limite da Vercel
        const MAX_BATCH = 2800000;
        const batches = [];
        let curBatch = [];
        let curSize = 0;
        for (const sp of savPayloads) {
          const len = sp.base64.length;
          if (curBatch.length > 0 && curSize + len > MAX_BATCH) {
            batches.push(curBatch);
            curBatch = [];
            curSize = 0;
          }
          curBatch.push(sp);
          curSize += len;
        }
        if (curBatch.length) batches.push(curBatch);

        const novasPranchas = [];
        const avisosAll = [];
        for (let b = 0; b < batches.length; b++) {
          btnRun.textContent = batches.length > 1
            ? `Processando lote ${b + 1}/${batches.length}...`
            : "Processando Promob...";
          const res = await importarPromobUploadAPI({
            savFiles: batches[b],
            prints: uploadedPrints,
            cliente: state.projeto.orcamento?.cliente || state.projeto.cliente || "",
            orcamentoItens: chkOrc?.checked ? (state.projeto.orcamento?.itens || []) : null,
            ambienteFiltro: ambienteFiltro || undefined,
            apenasPrintsDosAmbientes: batches.length > 1 ? true : filtrarPrints
          });
          if (!res.ok) {
            emit("toast", { msg: res.error || "Falha ao processar arquivo(s) Promob.", type: "err" });
            return;
          }
          (res.pranchas || []).forEach(pr => novasPranchas.push(pr));
          (res.resumo?.avisos || []).forEach(av => avisosAll.push(av));
        }

        const existing = Array.isArray(state.projeto.pranchas) ? state.projeto.pranchas : [];
        if (modo === "adicionar" && existing.length > 0) {
          const usedIds = new Set(existing.map(p => String(p.id || "")));
          novasPranchas.forEach((np, idx) => {
            let pid = String(np.id || "");
            if (!pid || usedIds.has(pid)) {
              pid = `prancha_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
              np.id = pid;
            }
            usedIds.add(pid);
          });
          state.projeto.pranchas = existing.concat(novasPranchas);
          state.activePranchaIdx = novasPranchas.length ? existing.length : state.activePranchaIdx;
        } else {
          state.projeto.pranchas = novasPranchas;
          state.activePranchaIdx = 0;
        }

        await cloudPreloadSignedUrls(state.projeto, state.config);
        state.selectedItem = null;
        state.undoStack = [];
        state.redoStack = [];
        ensureDocStructures();
        syncOnlyMarkedState();
        ensureActivePranchaIsMarked();
        emit("renderAll");
        emit("applyZoom");
        salvarProjetoSilencioso();
        modal.classList.remove("open");
        const acaoTxt = (modo === "adicionar" && existing.length > 0)
          ? `${novasPranchas.length} prancha(s) adicionada(s) (total: ${state.projeto.pranchas.length})`
          : `${novasPranchas.length} prancha(s) gerada(s)`;
        emit("toast", {
          msg: avisosAll.length
            ? `${acaoTxt}. Aviso: ${avisosAll[0]}`
            : `${acaoTxt}! Apresentação, Orçamento e Contrato preservados.`,
          type: avisosAll.length ? "warn" : "ok"
        });
      } catch (err) {
        emit("toast", { msg: "Erro ao importar Promob: " + err.message, type: "err" });
      } finally {
        btnRun.disabled = false;
        btnRun.textContent = oldTxt;
      }
    };
    return;
  }

  const savListWrap = document.getElementById("ip-sav-list-wrap");
  const savListEl = document.getElementById("ip-sav-list");
  const savListTitle = document.getElementById("ip-sav-list-title");
  const inpSav = document.getElementById("ip-sav-path");
  const selPrints = document.getElementById("ip-prints-sel");
  const inpPrints = document.getElementById("ip-prints-dir");

  if (inpSav) inpSav.value = "";
  if (inpPrints) inpPrints.value = state.projeto.fontes?.pastaPrints || "";
  if (savListWrap) savListWrap.style.display = "none";
  if (savListEl) savListEl.innerHTML = "";
  if (selPrints) { selPrints.innerHTML = ""; selPrints.style.display = "none"; }

  const getCheckedSavPaths = () => {
    if (!savListEl) return [];
    return Array.from(savListEl.querySelectorAll("input[type='checkbox']:checked"))
      .map(el => el.value)
      .filter(Boolean);
  };

  try {
    const scan = await listarRendersProjetoAPI();
    if (scan.ok) {
      const savs = scan.arquivosPromob || [];
      if (savs.length && savListWrap && savListEl) {
        savListWrap.style.display = "";
        if (savListTitle) savListTitle.textContent = `Arquivos Promob encontrados na pasta (${savs.length})`;
        savListEl.innerHTML = savs.map(a => `
          <label class="ip-sav-item">
            <input type="checkbox" value="${escapeHtml(a.absPath)}">
            <span title="${escapeHtml(a.relPath)}">${escapeHtml(a.relPath)}</span>
          </label>
        `).join("");
        const btnAllSav = document.getElementById("ip-sav-sel-all");
        const btnNoneSav = document.getElementById("ip-sav-sel-none");
        if (btnAllSav) btnAllSav.onclick = () => {
          savListEl.querySelectorAll("input[type='checkbox']").forEach(cb => { cb.checked = true; });
        };
        if (btnNoneSav) btnNoneSav.onclick = () => {
          savListEl.querySelectorAll("input[type='checkbox']").forEach(cb => { cb.checked = false; });
        };
      }
      const pastas = scan.pastas || [];
      if (pastas.length && selPrints) {
        const baseDir = (state.projeto.pastaProjeto || "").replace(/[\\/]+$/, "");
        selPrints.style.display = "";
        selPrints.innerHTML = `<option value="">-- Selecionar subpasta de prints (${pastas.length}) --</option>` +
          pastas.map(p => {
            const absP = p.nome === "Pasta raiz do projeto" ? baseDir : `${baseDir}\\${p.nome.replace(/\//g, "\\")}`;
            return `<option value="${escapeHtml(absP)}">${escapeHtml(p.nome)} (${p.qtd} imgs)</option>`;
          }).join("");
        selPrints.onchange = () => { if (selPrints.value && inpPrints) inpPrints.value = selPrints.value; };
      }
    }
  } catch { /* ignore */ }

  document.getElementById("ip-btn-sav-browse").onclick = async () => {
    const res = await escolherArquivoAPI(
      state.projeto.pastaProjeto || "",
      "Selecionar arquivo(s) do Promob (.sav ou .promob)",
      [["Arquivos Promob", "*.sav *.promob"], ["Todos os arquivos", "*.*"]],
      true
    );
    if (res.ok && !res.cancelled) {
      const paths = Array.isArray(res.paths) && res.paths.length ? res.paths : (res.path ? [res.path] : []);
      if (paths.length && inpSav) inpSav.value = paths.join(" ; ");
    }
  };
  document.getElementById("ip-btn-prints-browse").onclick = async () => {
    const res = await escolherPastaAPI(state.projeto.pastaProjeto || "", "Selecionar pasta de prints técnicos");
    if (res.ok && res.path && inpPrints) inpPrints.value = res.path;
  };
  document.getElementById("ip-btn-cancel").onclick = () => modal.classList.remove("open");

  btnRun.onclick = async () => {
    const checkedPaths = getCheckedSavPaths();
    const typedPaths = (inpSav?.value || "").split(";").map(s => s.trim()).filter(Boolean);
    const seenP = new Set();
    const savPaths = [];
    for (const p of checkedPaths.concat(typedPaths)) {
      const k = p.toLowerCase();
      if (!seenP.has(k)) { seenP.add(k); savPaths.push(p); }
    }
    const modo = getSelectedMode();
    const ambienteFiltro = (inpAmbFiltro?.value || "").trim();
    const filtrarPrints = Boolean(chkFiltrarPrints?.checked);

    btnRun.disabled = true;
    const oldTxt = btnRun.textContent;
    btnRun.textContent = "Lendo Promob e cotando...";
    try {
      const res = await importarPromobAPI({
        projectPath: state.projectPath || "",
        pastaProjeto: state.projeto.pastaProjeto || "",
        savPath: savPaths[0] || "",
        savPaths,
        printsDir: (inpPrints?.value || "").trim(),
        usarObsOrcamento: Boolean(chkOrc?.checked),
        modoImportacao: modo,
        ambienteFiltro: ambienteFiltro || undefined,
        apenasPrintsDosAmbientes: filtrarPrints,
        projetoAtual: state.projeto
      });
      if (!res.ok || !res.projeto) {
        emit("toast", { msg: res.error || "Falha ao importar do Promob.", type: "err" });
        return;
      }
      const antes = res.resumo?.pranchasAntes ?? prevCount;
      const novas = res.resumo?.pranchasNovas ?? 0;
      state.projeto = res.projeto;
      if (res.path) state.projectPath = res.path;
      state.activePranchaIdx = (modo === "adicionar" && antes > 0 && novas > 0) ? antes : 0;
      state.selectedItem = null;
      state.undoStack = [];
      state.redoStack = [];
      setDirty(false);
      ensureDocStructures();
      syncOnlyMarkedState();
      ensureActivePranchaIsMarked();
      emit("renderAll");
      emit("applyZoom");
      modal.classList.remove("open");
      const total = (state.projeto.pranchas || []).length;
      const avisos = res.resumo?.avisos || [];
      const acaoTxt = (modo === "adicionar" && antes > 0)
        ? `${novas} prancha(s) adicionada(s) (total: ${total})`
        : `${total} prancha(s) gerada(s)`;
      emit("toast", {
        msg: avisos.length
          ? `${acaoTxt}. Aviso: ${avisos[0]}`
          : `${acaoTxt}. Apresentação, Orçamento e Contrato preservados!`,
        type: avisos.length ? "warn" : "ok"
      });
    } catch (err) {
      emit("toast", { msg: "Erro ao importar do Promob: " + err.message, type: "err" });
    } finally {
      btnRun.disabled = false;
      btnRun.textContent = oldTxt;
    }
  };
}
