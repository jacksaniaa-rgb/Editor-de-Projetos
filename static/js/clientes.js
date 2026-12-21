/* Tela Inicial (Meus Clientes), isolamento por guia (?projeto=), Novo Cliente e Importação do Promob */

import { state, emit, setDirty, ensureActivePranchaIsMarked } from "./estado.js";
import { escapeHtml, iconSvg } from "./utils.js";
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
  cloudPreloadSignedUrls
} from "./cloud.js";
import { resetApresentacaoCache } from "./apresentacao.js";
import { ensureDocStructures, setActiveTab } from "./documentos.js";
import { syncOnlyMarkedState } from "./pranchas.js";

function nomeDisplayCliente(proj) {
  return String(proj?.orcamento?.cliente || proj?.cliente || proj?.contrato?.nome || "").trim() || "Cliente";
}

export function atualizarTituloPagina() {
  if (state.hasProject) {
    const cli = nomeDisplayCliente(state.projeto);
    document.title = `${cli} — Editor de Detalhamento`;
  } else {
    document.title = "Meus Clientes — Editor de Detalhamento";
  }
}

export async function abrirClienteNoEditor(projPath, abaInicial = null) {
  if (!projPath) return;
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

    const destino = abaInicial || (
      (state.projeto.pranchas?.length && !state.projeto.apresentacao) ? "detalhamento" : "apresentacao"
    );
    setActiveTab(destino);
    emit("toast", { msg: `Cliente "${nomeDisplayCliente(state.projeto)}" aberto.`, type: "ok" });
  } catch (err) {
    emit("toast", { msg: "Erro ao abrir cliente: " + err.message, type: "err" });
  }
}

export function fecharProjetoParaHome() {
  const ir = () => {
    state.hasProject = false;
    state.projectPath = "";
    state.cloudProjectId = "";
    state.projeto = {
      schemaVersion: "1.0",
      app: "Editor de Detalhamento",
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

export async function renderClientesHome() {
  const root = document.getElementById("view-clientes");
  if (!root) return;

  root.innerHTML = `
    <div class="doc-page-container">
      <section class="page-hero">
        <div class="hero-copy">
          <div class="hero-eyebrow">INÍCIO • GESTÃO DE CLIENTES</div>
          <h1 class="hero-title">Meus Clientes</h1>
          <p class="hero-sub">Abra um projeto existente ou comece um novo cliente direto pela Apresentação e Orçamento — você só precisa do arquivo do Promob no final, para o Detalhamento.</p>
        </div>
        <div class="hero-actions">
          <button type="button" class="btn-outline btn-sm" id="cli-btn-abrir-json">${iconSvg("folderOpen")}<span>Abrir arquivo (.json)</span></button>
          <button type="button" class="btn-primary" id="cli-btn-novo">${iconSvg("folderPlus")}<span>+ Novo Cliente</span></button>
        </div>
      </section>

      <div class="doc-card">
        <div class="doc-card-head">
          <span>Projetos Recentes</span>
          <span class="badge-chip" id="cli-hint-tabs">Dica: use "Nova guia" para trabalhar em vários clientes ao mesmo tempo</span>
        </div>
        <div id="cli-list-wrap" class="clientes-grid">
          <div class="empty-state"><span>Carregando projetos recentes...</span></div>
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
    const lista = state.cloudMode
      ? await cloudListProjetos()
      : ((await listarProjetosRecentesAPI()).ok ? (await listarProjetosRecentesAPI()).projetos || [] : []);
    if (!wrap) return;
    if (!lista.length) {
      wrap.innerHTML = `
        <div class="empty-state" style="grid-column:1 / -1;">
          ${iconSvg("users")}
          <span>Nenhum cliente cadastrado ainda. Clique em <b>+ Novo Cliente</b> para começar pela Apresentação e Orçamento.</span>
        </div>`;
      return;
    }

    wrap.innerHTML = lista.map((p, idx) => {
      const urlNovaGuia = state.cloudMode
        ? `/?projetoId=${encodeURIComponent(p.id || p.path)}`
        : `/?projeto=${encodeURIComponent(p.path)}`;
      const statusBadge = p.existe
        ? `<span class="pill-tag pill-ok">${state.cloudMode ? "Nuvem" : "Pronto"}</span>`
        : `<span class="pill-tag pill-warn">Pasta não encontrada</span>`;
      return `
        <article class="cliente-card" data-idx="${idx}">
          <div class="cliente-card-top">
            <div class="cliente-icon">${iconSvg("users")}</div>
            <div class="cliente-card-info">
              <div class="cliente-card-title">${escapeHtml(p.cliente || "Cliente")}</div>
              <div class="cliente-card-path" title="${escapeHtml(p.pastaProjeto || p.path)}">${escapeHtml(p.atualizadoEm || p.pastaProjeto || p.path)}</div>
            </div>
            ${statusBadge}
          </div>
          <div class="cliente-card-meta">
            <span class="pill-tag">${Number(p.slidesCount || 0)} slides</span>
            <span class="pill-tag">${Number(p.orcamentoCount || 0)} itens no orçamento</span>
            <span class="pill-tag">${Number(p.pranchasCount || 0)} pranchas</span>
          </div>
          <div class="cliente-card-actions">
            <button type="button" class="btn-primary btn-sm cli-open-btn" data-path="${escapeHtml(p.id || p.path)}" ${p.existe ? "" : "disabled"}>Abrir aqui</button>
            <a href="${escapeHtml(urlNovaGuia)}" target="_blank" rel="noopener" class="btn-outline btn-sm cli-tab-btn" style="text-decoration:none;">${iconSvg("externalLink")}<span>Nova guia</span></a>
            <button type="button" class="btn-outline btn-xs cli-rm-btn" data-path="${escapeHtml(p.id || p.path)}" data-nome="${escapeHtml(p.cliente || "Cliente")}" title="${state.cloudMode ? "Excluir projeto da nuvem" : "Remover da lista de recentes (não apaga arquivos)"}">${iconSvg(state.cloudMode ? "trash" : "x")}</button>
          </div>
        </article>`;
    }).join("");

    wrap.querySelectorAll(".cli-open-btn").forEach(btn => {
      btn.addEventListener("click", () => abrirClienteNoEditor(btn.dataset.path));
    });
    wrap.querySelectorAll(".cli-rm-btn").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (state.cloudMode) {
          emit("confirm", {
            title: "Excluir cliente da nuvem?",
            msg: `Tem certeza que deseja excluir "${btn.dataset.nome || "este cliente"}"? Essa ação remove o projeto do banco de dados da loja.`,
            okLabel: "Excluir",
            onOk: async () => {
              await cloudDeleteProjeto(btn.dataset.path);
              emit("toast", { msg: "Cliente excluído.", type: "ok" });
              renderClientesHome();
            }
          });
          return;
        }
        await removerProjetoRecenteAPI(btn.dataset.path);
        renderClientesHome();
      });
    });
  } catch (err) {
    if (wrap) wrap.innerHTML = `<div class="doc-alert err">Erro ao carregar clientes: ${escapeHtml(err.message)}</div>`;
  }
}

export function abrirModalNovoCliente() {
  const modal = document.getElementById("modal-novo-cliente");
  if (!modal) return;
  const inpCli = document.getElementById("nc-cliente");
  const inpPasta = document.getElementById("nc-pasta");
  const pastaWrap = document.getElementById("nc-pasta-wrap");
  if (inpCli) inpCli.value = "";
  if (inpPasta) inpPasta.value = "";
  if (pastaWrap) pastaWrap.style.display = state.cloudMode ? "none" : "";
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
        ? await cloudCreateProjeto(cliente)
        : await criarNovoProjetoAPI(cliente, pasta);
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

  const chkOrc = document.getElementById("ip-usar-orc");
  const btnRun = document.getElementById("ip-btn-run");
  if (chkOrc) chkOrc.checked = true;
  document.getElementById("ip-btn-cancel").onclick = () => modal.classList.remove("open");
  modal.classList.add("open");

  if (state.cloudMode) {
    const inpSavFile = document.getElementById("ip-sav-file");
    const inpPrintsFiles = document.getElementById("ip-prints-files");
    if (inpSavFile) inpSavFile.value = "";
    if (inpPrintsFiles) inpPrintsFiles.value = "";
    btnRun.onclick = async () => {
      const savFile = inpSavFile?.files?.[0];
      if (!savFile) {
        emit("toast", { msg: "Selecione o arquivo .sav ou .promob.", type: "warn" });
        return;
      }
      btnRun.disabled = true;
      const oldTxt = btnRun.textContent;
      btnRun.textContent = "Enviando e processando...";
      try {
        const savB64 = await new Promise((res, rej) => {
          const rd = new FileReader();
          rd.onload = () => res(String(rd.result || ""));
          rd.onerror = rej;
          rd.readAsDataURL(savFile);
        });
        const printFiles = Array.from(inpPrintsFiles?.files || []);
        const uploadedPrints = [];
        for (const f of printFiles) {
          const asset = await uploadOrInlineAsset(f);
          uploadedPrints.push({ nome: f.name, src: asset.src, w: asset.w, h: asset.h });
        }
        const res = await importarPromobUploadAPI({
          savName: savFile.name,
          savBase64: savB64,
          prints: uploadedPrints,
          cliente: state.projeto.orcamento?.cliente || state.projeto.cliente || "",
          orcamentoItens: chkOrc?.checked ? (state.projeto.orcamento?.itens || []) : null
        });
        if (!res.ok) {
          emit("toast", { msg: res.error || "Falha ao processar arquivo Promob.", type: "err" });
          return;
        }
        state.projeto.pranchas = res.pranchas || [];
        await cloudPreloadSignedUrls(state.projeto, state.config);
        state.activePranchaIdx = 0;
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
        emit("toast", {
          msg: `${state.projeto.pranchas.length} prancha(s) gerada(s) do Promob! Apresentação, Orçamento e Contrato preservados.`,
          type: "ok"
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

  const selSav = document.getElementById("ip-sav-sel");
  const inpSav = document.getElementById("ip-sav-path");
  const selPrints = document.getElementById("ip-prints-sel");
  const inpPrints = document.getElementById("ip-prints-dir");

  if (inpSav) inpSav.value = state.projeto.fontes?.sav || "";
  if (inpPrints) inpPrints.value = state.projeto.fontes?.pastaPrints || "";
  if (selSav) { selSav.innerHTML = ""; selSav.style.display = "none"; }
  if (selPrints) { selPrints.innerHTML = ""; selPrints.style.display = "none"; }

  try {
    const scan = await listarRendersProjetoAPI();
    if (scan.ok) {
      const savs = scan.arquivosPromob || [];
      if (savs.length && selSav) {
        selSav.style.display = "";
        selSav.innerHTML = `<option value="">-- Selecionar arquivo encontrado na pasta (${savs.length}) --</option>` +
          savs.map(a => `<option value="${escapeHtml(a.absPath)}">${escapeHtml(a.relPath)}</option>`).join("");
        selSav.onchange = () => { if (selSav.value && inpSav) inpSav.value = selSav.value; };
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
      "Selecionar arquivo do Promob (.sav ou .promob)",
      [["Arquivos Promob", "*.sav *.promob"], ["Todos os arquivos", "*.*"]]
    );
    if (res.ok && res.path && inpSav) inpSav.value = res.path;
  };
  document.getElementById("ip-btn-prints-browse").onclick = async () => {
    const res = await escolherPastaAPI(state.projeto.pastaProjeto || "", "Selecionar pasta de prints técnicos");
    if (res.ok && res.path && inpPrints) inpPrints.value = res.path;
  };
  document.getElementById("ip-btn-cancel").onclick = () => modal.classList.remove("open");

  btnRun.onclick = async () => {
    btnRun.disabled = true;
    const oldTxt = btnRun.textContent;
    btnRun.textContent = "Lendo Promob e cotando...";
    try {
      const res = await importarPromobAPI({
        projectPath: state.projectPath || "",
        pastaProjeto: state.projeto.pastaProjeto || "",
        savPath: (inpSav?.value || "").trim(),
        printsDir: (inpPrints?.value || "").trim(),
        usarObsOrcamento: Boolean(chkOrc?.checked),
        projetoAtual: state.projeto
      });
      if (!res.ok || !res.projeto) {
        emit("toast", { msg: res.error || "Falha ao importar do Promob.", type: "err" });
        return;
      }
      state.projeto = res.projeto;
      if (res.path) state.projectPath = res.path;
      state.activePranchaIdx = 0;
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
      const qtd = res.resumo?.pranchasGeradas ?? (state.projeto.pranchas || []).length;
      emit("toast", {
        msg: `${qtd} prancha(s) gerada(s) do Promob. Apresentação, Orçamento e Contrato preservados!`,
        type: "ok"
      });
    } catch (err) {
      emit("toast", { msg: "Erro ao importar do Promob: " + err.message, type: "err" });
    } finally {
      btnRun.disabled = false;
      btnRun.textContent = oldTxt;
    }
  };
}
