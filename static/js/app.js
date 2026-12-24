/* Ponto de entrada, ligação de eventos e atalhos de teclado */

import { state, on, emit, getActivePrancha, ensureActivePranchaIsMarked, pushUndo, undo, redo, setDirty } from "./estado.js";
import { PRINT_ZONE, elSvg, round2, uid } from "./utils.js";
import { checkServerAndLoad, uploadOrInlineAsset, makeFitForAsset, salvarProjeto, exportarPdfComProgresso } from "./api.js";
import { duplicarSelecionado, excluirSelecionado, copiarSelecionado, colarClipboard } from "./cotas.js";
import { updateCarimboProp, updateCarimboStyle, updateLogoBg, aplicarObsEmLote, aplicarClienteEmTodas, aplicarEstiloCarimboEmTodas } from "./carimbo.js";
import { buildPranchaSvgContent, renderStage, setupStageInteractions, setMode, applyZoom, adjustZoom, fitZoom, setZoom100 } from "./canvas.js";
import { renderSidebar, selecionarTodas, selecionarSomenteAmbiente, syncOnlyMarkedState, syncPrintsToCloud, irParaPrancha, duplicarPrancha, novaPrancha, excluirPrancha } from "./pranchas.js";
import {
  applyTheme, injectStaticIcons, initNavShell, initSidebarControls, initAccordions, openAccordionSection,
  initTipPopover, bindScrubLabels, updateHeaderAndStatusBar, updateCursorStatus,
  updateUndoButtons, renderInspector, showToast, openConfirmModal, handlePdfProgress
} from "./ui.js";
import { initDocumentos, ensureDocStructures, renderOrcamento, renderContrato, setActiveTab } from "./documentos.js";
import { renderApresentacao, resetApresentacaoCache, handleApresentacaoKeydown } from "./apresentacao.js";
import {
  abrirClienteNoEditor,
  abrirModalImportarPromob,
  abrirModalRenomearCliente,
  atualizarGuiaAbaAtiva,
  atualizarTituloPagina,
  registrarGuiaClienteAtual,
  renderClientTabsBar
} from "./clientes.js";
import { cloudSignIn, cloudSignUp, cloudSignOut, cloudCheckMembership } from "./cloud.js";
import { refreshGestaoBadges } from "./gestao.js";

function renderAll() {
  renderStage();
  renderSidebar();
  renderInspector();
  updateHeaderAndStatusBar();
}

function buildOfflinePrintPages(selecionadas) {
  const root = document.getElementById("print-root");
  root.innerHTML = "";
  selecionadas.forEach(p => {
    const pageDiv = document.createElement("div");
    pageDiv.className = "print-page";
    const s = elSvg("svg", { viewBox: "0 0 297 210" });
    ["fundo", "overlays-below", "cotas", "chamadas", "overlays-above", "carimbo"].forEach(l => {
      s.appendChild(elSvg("g", { id: `layer-${l}` }));
    });
    s.insertBefore(elSvg("rect", { x: 0, y: 0, width: 297, height: 210, fill: "#ffffff" }), s.firstChild);
    buildPranchaSvgContent(s, p, false);
    pageDiv.appendChild(s);
    root.appendChild(pageDiv);
  });
}

function wireToolbarAndInputs() {
  // Barramento interno entre módulos
  on("renderAll", renderAll);
  on("renderStage", renderStage);
  on("renderSidebar", renderSidebar);
  on("renderInspector", renderInspector);
  on("statusChanged", () => {
    updateHeaderAndStatusBar();
    renderClientTabsBar();
  });
  on("tabChanged", (tab) => {
    atualizarGuiaAbaAtiva(tab);
    renderClientTabsBar();
  });
  on("abrirCliente", ({ id, aba } = {}) => abrirClienteNoEditor(id, aba || null));
  on("cursorMoved", updateCursorStatus);
  on("undoChanged", updateUndoButtons);
  on("applyZoom", () => applyZoom());
  on("toast", showToast);
  on("confirm", openConfirmModal);
  on("pdfProgress", handlePdfProgress);
  on("openAccordion", openAccordionSection);

  // Header & Menu Lateral
  const btnTheme = document.getElementById("btn-theme");
  if (btnTheme) btnTheme.onclick = () => applyTheme(state.theme === "dark" ? "light" : "dark");
  document.getElementById("btn-meus-clientes").onclick = () => setActiveTab("clientes");
  document.getElementById("btn-abrir").onclick = () => document.getElementById("file-json").click();
  document.getElementById("btn-salvar").onclick = () => salvarProjeto();
  document.getElementById("btn-exportar-pdf").onclick = () => exportarPdfComProgresso(buildOfflinePrintPages);
  document.getElementById("btn-rename-cliente")?.addEventListener("click", () => {
    if (!state.hasProject) return;
    abrirModalRenomearCliente({
      id: state.cloudProjectId || "",
      nomeAtual: state.projeto.orcamento?.cliente || state.projeto.cliente || "",
      empresaAtual: state.projeto.empresa || "",
      isProjetoAberto: true
    });
  });
  const btnImportPromob = document.getElementById("btn-importar-promob");
  if (btnImportPromob) btnImportPromob.onclick = () => abrirModalImportarPromob();
  const btnEmptyPromob = document.getElementById("btn-empty-importar-promob");
  if (btnEmptyPromob) btnEmptyPromob.onclick = () => abrirModalImportarPromob();
  const btnHeroNew = document.getElementById("btn-hero-new-sheet");
  if (btnHeroNew) btnHeroNew.onclick = novaPrancha;

  // Barra de ferramentas horizontal
  document.getElementById("btn-mode-select").onclick = () => setMode("select");
  document.getElementById("btn-mode-cota").onclick = () => setMode("cota");
  document.getElementById("btn-mode-chamada").onclick = () => setMode("chamada");
  document.getElementById("btn-dup-item").onclick = duplicarSelecionado;
  document.getElementById("btn-del-item").onclick = excluirSelecionado;
  document.getElementById("btn-undo").onclick = undo;
  document.getElementById("btn-redo").onclick = redo;
  document.getElementById("btn-add-png").onclick = () => document.getElementById("file-overlay").click();
  document.getElementById("btn-add-png-panel").onclick = () => document.getElementById("file-overlay").click();
  document.getElementById("btn-swap-bg").onclick = () => document.getElementById("file-bg").click();
  document.getElementById("btn-swap-logo").onclick = () => document.getElementById("file-logo").click();
  document.getElementById("btn-new-sheet").onclick = novaPrancha;
  document.getElementById("btn-dup-sheet").onclick = duplicarPrancha;
  document.getElementById("btn-del-sheet").onclick = excluirPrancha;

  // Sidebar esquerda
  document.getElementById("btn-sel-all").onclick = () => selecionarTodas(true);
  document.getElementById("btn-sel-none").onclick = () => selecionarTodas(false);
  document.getElementById("sel-only-env")?.addEventListener("change", (e) => {
    const val = e.target.value;
    if (val && val !== "__CUSTOM__") selecionarSomenteAmbiente(val);
  });
  document.getElementById("btn-filter-marked").onclick = () => {
    state.onlyMarked = !state.onlyMarked;
    renderSidebar();
  };
  document.getElementById("btn-det-sync-cloud-imgs")?.addEventListener("click", () => {
    document.getElementById("file-det-sync-cloud")?.click();
  });
  document.getElementById("file-det-sync-cloud")?.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length) await syncPrintsToCloud(files);
  });
  document.getElementById("inp-search-sheet").oninput = (e) => {
    state.searchQuery = e.target.value || "";
    renderSidebar();
  };

  // Zoom flutuante
  document.getElementById("btn-zoom-out").onclick = () => adjustZoom(-0.15);
  document.getElementById("btn-zoom-in").onclick = () => adjustZoom(0.15);
  document.getElementById("btn-zoom-fit").onclick = fitZoom;
  document.getElementById("btn-zoom-100").onclick = setZoom100;

  // Painel Prancha & Carimbo + Estilo
  document.getElementById("inp-titulo").oninput = (e) => {
    const p = getActivePrancha();
    if (!p) return;
    p.titulo = e.target.value;
    setDirty(true);
    renderSidebar();
  };
  document.getElementById("inp-cliente").oninput = (e) => updateCarimboProp("cliente", e.target.value);
  document.getElementById("inp-ambiente").oninput = (e) => updateCarimboProp("ambiente", e.target.value);
  document.getElementById("inp-obs").oninput = (e) => updateCarimboProp("obs", e.target.value);
  document.getElementById("btn-batch-obs").onclick = aplicarObsEmLote;
  document.getElementById("btn-batch-cli").onclick = aplicarClienteEmTodas;
  document.getElementById("inp-carimbo-font").onchange = (e) => updateCarimboStyle("fontFamily", e.target.value);
  document.getElementById("inp-carimbo-info-pt").oninput = (e) => updateCarimboStyle("infoFontPt", Number(e.target.value));
  document.getElementById("inp-carimbo-obs-pt").oninput = (e) => updateCarimboStyle("obsFontPt", Number(e.target.value));
  document.getElementById("btn-batch-style").onclick = aplicarEstiloCarimboEmTodas;
  document.getElementById("inp-logo-bg").oninput = (e) => updateLogoBg(e.target.value);

  // Inputs de arquivo
  document.getElementById("file-bg").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const p = getActivePrancha();
    if (!p) return;
    const asset = await uploadOrInlineAsset(file);
    pushUndo();
    p.fundo = {
      src: asset.src,
      nome: file.name,
      origW: asset.w,
      origH: asset.h,
      fit: makeFitForAsset(asset)
    };
    renderAll();
    showToast({ msg: "Imagem de fundo trocada e travada na área útil.", type: "ok" });
  });

  document.getElementById("file-overlay").addEventListener("change", async (e) => {
    const files = Array.from(e.target.files);
    e.target.value = "";
    if (!files.length) return;
    const p = getActivePrancha();
    if (!p) return;
    pushUndo();
    p.overlays = p.overlays || [];
    let lastId = null;
    for (const file of files) {
      const asset = await uploadOrInlineAsset(file);
      const scale = Math.min(55 / Math.max(1, asset.w), 40 / Math.max(1, asset.h));
      const wMm = round2(Math.max(12, asset.w * scale));
      const hMm = round2(Math.max(8, asset.h * scale));
      lastId = uid("ov");
      p.overlays.push({
        id: lastId,
        nome: file.name,
        src: asset.src,
        x: round2(148.5 - wMm / 2),
        y: round2(88 - hMm / 2),
        w: wMm,
        h: hMm,
        rotation: 0,
        opacity: 0.92,
        locked: false,
        zOrder: "below_cotas"
      });
    }
    state.selectedItem = { type: "overlay", id: lastId };
    renderAll();
    showToast({ msg: `${files.length} imagem(ns) PNG adicionada(s).`, type: "ok" });
  });

  document.getElementById("file-logo").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const asset = await uploadOrInlineAsset(file);
    pushUndo();
    state.projeto.logo = state.projeto.logo || { bgColor: "#545454" };
    state.projeto.logo.src = asset.src;
    renderStage();
    showToast({ msg: "Logo do carimbo atualizada em todas as pranchas.", type: "ok" });
  });

  document.getElementById("file-json").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      state.projeto = JSON.parse(text);
      state.projectPath = "";
      state.hasProject = true;
      state.activePranchaIdx = 0;
      state.selectedItem = null;
      state.undoStack = [];
      state.redoStack = [];
      resetApresentacaoCache();
      setDirty(false);
      atualizarTituloPagina();
      ensureDocStructures();
      syncOnlyMarkedState();
      ensureActivePranchaIsMarked();
      renderAll();
      if (state.activeTab === "clientes") setActiveTab(state.projeto.pranchas?.length ? "detalhamento" : "apresentacao");
      else if (state.activeTab === "orcamento") renderOrcamento();
      else if (state.activeTab === "contrato") renderContrato();
      else if (state.activeTab === "apresentacao") renderApresentacao();
      showToast({ msg: `Projeto "${state.projeto.cliente || file.name}" carregado.`, type: "ok" });
    } catch (err) {
      showToast({ msg: "Erro ao ler JSON: " + err.message, type: "err" });
    }
  });
}

function wireKeyboardShortcuts() {
  window.addEventListener("keydown", (e) => {
    const ae = document.activeElement;
    const tag = ae?.tagName;
    const editingText = (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(ae?.isContentEditable));
    const mod = e.ctrlKey || e.metaKey;

    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      salvarProjeto();
      return;
    }

    // Atalhos de navegação por setas na aba Apresentação
    if (state.activeTab === "apresentacao" && handleApresentacaoKeydown(e)) return;

    // Nunca interceptar atalhos nativos dentro de campos de texto ou fora da aba Detalhamento
    if (editingText || state.activeTab !== "detalhamento") return;

    if (e.code === "Space") {
      state.spaceHeld = true;
      document.getElementById("stage-viewport").style.cursor = "grab";
    }
    if (e.key === "PageDown") { e.preventDefault(); irParaPrancha(1); return; }
    if (e.key === "PageUp") { e.preventDefault(); irParaPrancha(-1); return; }
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); duplicarSelecionado(); return; }
    if (mod && e.key.toLowerCase() === "c") {
      if (window.getSelection()?.toString()) return;
      if (state.selectedItem) { e.preventDefault(); copiarSelecionado(); }
      return;
    }
    if (mod && e.key.toLowerCase() === "v") {
      if (state.clipboardItem) { e.preventDefault(); colarClipboard(); }
      return;
    }

    if (!mod && !e.altKey) {
      if (e.key.toLowerCase() === "v") setMode("select");
      if (e.key.toLowerCase() === "c") setMode("cota");
      if (e.key.toLowerCase() === "t") setMode("chamada");
    }
    if (e.key === "Escape") {
      setMode("select");
      state.selectedItem = null;
      renderAll();
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      excluirSelecionado();
    }

    // Mover elemento selecionado com setas: 1px por toque, Shift+seta = 10px
    if (state.selectedItem && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      const p = getActivePrancha();
      if (!p) return;
      if (!e.repeat && !state.arrowUndoArmed) {
        pushUndo();
        state.arrowUndoArmed = true;
      }
      const svgEl = document.getElementById("sheet-svg");
      const mmPerPx = 297.0 / Math.max(100, svgEl.getBoundingClientRect().width);
      const step = (e.shiftKey ? 10 : 1) * mmPerPx;
      const dx = e.key === "ArrowRight" ? step : (e.key === "ArrowLeft" ? -step : 0);
      const dy = e.key === "ArrowDown" ? step : (e.key === "ArrowUp" ? -step : 0);
      if (state.selectedItem.type === "cota") {
        const c = (p.cotas || []).find(x => x.id === state.selectedItem.id);
        if (c) {
          c.x1 = round2(c.x1 + dx); c.x2 = round2(c.x2 + dx);
          c.y1 = round2(c.y1 + dy); c.y2 = round2(c.y2 + dy);
          renderStage();
          setDirty(true);
        }
      } else if (state.selectedItem.type === "chamada") {
        const ch = (p.chamadas || []).find(x => x.id === state.selectedItem.id);
        if (ch) {
          ch.boxX = round2(ch.boxX + dx); ch.boxY = round2(ch.boxY + dy);
          ch.targetX = round2(ch.targetX + dx); ch.targetY = round2(ch.targetY + dy);
          renderStage();
          setDirty(true);
        }
      } else if (state.selectedItem.type === "overlay") {
        const ov = (p.overlays || []).find(x => x.id === state.selectedItem.id);
        if (ov && !ov.locked) {
          ov.x = round2(ov.x + dx); ov.y = round2(ov.y + dy);
          renderStage();
          setDirty(true);
        }
      }
    }
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      state.spaceHeld = false;
      document.getElementById("stage-viewport").style.cursor = "default";
    }
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
      state.arrowUndoArmed = false;
    }
  });
}

function wireCloudAuthUI() {
  const screen = document.getElementById("cloud-auth-screen");
  const formWrap = document.getElementById("cloud-auth-form-wrap");
  const pendingWrap = document.getElementById("cloud-auth-pending-wrap");
  const pendingEmail = document.getElementById("auth-pending-email");
  const tabLogin = document.getElementById("auth-tab-login");
  const tabSignup = document.getElementById("auth-tab-signup");
  const nomeWrap = document.getElementById("auth-nome-wrap");
  const submitBtn = document.getElementById("auth-submit-btn");
  const msgEl = document.getElementById("auth-msg");
  const form = document.getElementById("cloud-auth-form");
  const btnLogout = document.getElementById("btn-cloud-logout");

  if (btnLogout) {
    btnLogout.style.display = state.cloudMode ? "" : "none";
    const lbl = document.getElementById("cloud-logout-lbl");
    if (lbl && state.cloudUser?.email) lbl.textContent = "Sair (" + state.cloudUser.email.split("@")[0] + ")";
    btnLogout.onclick = async () => {
      await cloudSignOut();
      window.location.href = "/";
    };
  }
  document.getElementById("auth-pending-logout")?.addEventListener("click", async () => {
    await cloudSignOut();
    window.location.href = "/";
  });

  if (!screen || !form) return;
  let mode = "login";
  const setAuthMode = (m) => {
    mode = m;
    tabLogin?.classList.toggle("active", m === "login");
    tabSignup?.classList.toggle("active", m === "signup");
    if (nomeWrap) nomeWrap.style.display = m === "signup" ? "" : "none";
    if (submitBtn) submitBtn.textContent = m === "signup" ? "Criar Conta" : "Entrar";
    if (msgEl) msgEl.style.display = "none";
  };
  tabLogin?.addEventListener("click", () => setAuthMode("login"));
  tabSignup?.addEventListener("click", () => setAuthMode("signup"));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("auth-email")?.value || "";
    const password = document.getElementById("auth-password")?.value || "";
    const nome = document.getElementById("auth-nome")?.value || "";
    if (msgEl) msgEl.style.display = "none";
    submitBtn.disabled = true;
    try {
      if (mode === "login") {
        await cloudSignIn(email, password);
        window.location.reload();
      } else {
        const res = await cloudSignUp(email, password, nome);
        if (res.needsEmailConfirm) {
          if (msgEl) {
            msgEl.className = "doc-alert ok";
            msgEl.textContent = "Conta criada! Confira seu e-mail para confirmar o cadastro e depois clique em Entrar.";
            msgEl.style.display = "block";
          }
          setAuthMode("login");
        } else {
          const mem = await cloudCheckMembership();
          if (!mem.isMember) {
            if (formWrap) formWrap.style.display = "none";
            if (pendingWrap) pendingWrap.style.display = "flex";
            if (pendingEmail) pendingEmail.textContent = email;
          } else {
            window.location.reload();
          }
        }
      }
    } catch (err) {
      if (msgEl) {
        msgEl.className = "doc-alert err";
        msgEl.textContent = err.message || "Falha na autenticação.";
        msgEl.style.display = "block";
      }
    } finally {
      submitBtn.disabled = false;
    }
  });
}

async function init() {
  applyTheme(state.theme);
  injectStaticIcons();
  initNavShell();
  initSidebarControls();
  initAccordions();
  initTipPopover();
  bindScrubLabels(document);
  wireToolbarAndInputs();
  wireKeyboardShortcuts();
  setupStageInteractions();
  applyZoom();

  const loadRes = await checkServerAndLoad();
  wireCloudAuthUI();

  const authScreen = document.getElementById("cloud-auth-screen");
  const formWrap = document.getElementById("cloud-auth-form-wrap");
  const pendingWrap = document.getElementById("cloud-auth-pending-wrap");
  if (loadRes === "cloud-auth") {
    if (authScreen) authScreen.style.display = "flex";
    if (formWrap) formWrap.style.display = "block";
    if (pendingWrap) pendingWrap.style.display = "none";
    document.title = "Entrar — StudioPlano";
    return;
  }
  if (loadRes === "cloud-pending") {
    if (authScreen) authScreen.style.display = "flex";
    if (formWrap) formWrap.style.display = "none";
    if (pendingWrap) pendingWrap.style.display = "flex";
    const pe = document.getElementById("auth-pending-email");
    if (pe) pe.textContent = state.cloudUser?.email || "";
    document.title = "Aguardando liberação — StudioPlano";
    return;
  }
  if (authScreen) authScreen.style.display = "none";

  await initDocumentos();
  refreshGestaoBadges();

  const urlParams = new URLSearchParams(window.location.search);
  const urlAba = urlParams.get("aba") || "";
  const sessAba = (() => { try { return sessionStorage.getItem("ed_active_tab") || ""; } catch { return ""; } })();
  const savedTab = urlAba || sessAba;

  if (loadRes === "home") {
    state.undoStack = [];
    state.redoStack = [];
    state.activePranchaIdx = -1;
    setDirty(false);
    atualizarTituloPagina();
    updateHeaderAndStatusBar();
    const homeTab = (savedTab === "atividades" || savedTab === "comissoes" || savedTab === "clientes")
      ? savedTab
      : "clientes";
    setActiveTab(homeTab);
    renderClientTabsBar();
    return;
  }

  if (loadRes === "offline" && !state.projeto.pranchas.length) {
    state.hasProject = true;
    state.projeto.pranchas.push({
      id: uid("prancha"),
      titulo: "Ambiente — Nova Prancha",
      ambiente: "Ambiente",
      areaPromob: "",
      tipoVista: "perspectiva",
      selecionada: true,
      fundo: { src: "", nome: "", origW: 0, origH: 0, fit: { ...PRINT_ZONE } },
      carimbo: { cliente: "", ambiente: "Ambiente", obs: "OBS: 100% MDF." },
      overlays: [],
      cotas: [],
      chamadas: []
    });
  }
  state.undoStack = [];
  state.redoStack = [];
  syncOnlyMarkedState();
  ensureActivePranchaIsMarked();
  ensureDocStructures();
  setDirty(false);
  atualizarTituloPagina();
  renderAll();
  fitZoom();
  if (state.activeTab === "clientes") {
    const validProjTabs = new Set(["orcamento", "contrato", "apresentacao", "detalhamento", "atividades", "comissoes", "clientes"]);
    const temProjUrl = urlParams.has("projetoId") || urlParams.has("projeto");
    const destino = (validProjTabs.has(savedTab) && !(temProjUrl && savedTab === "clientes"))
      ? savedTab
      : (state.projeto.pranchas?.length && !state.projeto.apresentacao ? "detalhamento" : "apresentacao");
    registrarGuiaClienteAtual(destino);
    setActiveTab(destino);
    renderClientTabsBar();
  } else {
    registrarGuiaClienteAtual(state.activeTab);
    renderClientTabsBar();
  }
}

init();

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "127.0.0.1" || location.hostname === "localhost")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  });
}
