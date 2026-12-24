/* Comunicação com servidor_editor.py (Local), Vercel + Supabase (Nuvem) e fallback offline */

import { state, emit, setDirty, setSaving } from "./estado.js";
import { computeFitRectJS } from "./utils.js";
import {
  cloudInit,
  cloudRestoreSession,
  cloudCheckMembership,
  cloudGetAccessToken,
  cloudGetProjeto,
  cloudSaveProjeto,
  cloudGetConfig,
  cloudSaveConfig,
  cloudProximoPedido,
  cloudUploadFile,
  cloudPreloadSignedUrls,
  cloudResolveStorageUrl,
  cloudListComissoes,
  cloudSaveComissao,
  cloudDeleteComissao,
  cloudListAtividades,
  cloudSaveAtividade,
  cloudDeleteAtividade,
  cloudListProjetosComValores,
  triggerBlobDownload,
  extractFilenameFromHeader
} from "./cloud.js";

export function resolveImgUrl(src, mode = "display") {
  if (!src) return "";
  if (src.startsWith("storage://")) return cloudResolveStorageUrl(src);
  if (src.startsWith("data:") || src.startsWith("blob:") || src.startsWith("http")) return src;
  if (state.serverMode) {
    const pd = state.projeto?.pastaProjeto ? `&projectDir=${encodeURIComponent(state.projeto.pastaProjeto)}` : "";
    return `/api/imagem?src=${encodeURIComponent(src)}&mode=${mode}${pd}`;
  }
  return src;
}

export function resolveThumbUrl(src) {
  if (!src) return "";
  if (src.startsWith("storage://")) return cloudResolveStorageUrl(src);
  if (src.startsWith("data:") || src.startsWith("blob:") || src.startsWith("http")) return src;
  if (state.serverMode) {
    const pd = state.projeto?.pastaProjeto ? `&projectDir=${encodeURIComponent(state.projeto.pastaProjeto)}` : "";
    return `/api/thumb?src=${encodeURIComponent(src)}${pd}`;
  }
  return src;
}

function cloudAuthHeaders(extra = {}) {
  const h = { "Content-Type": "application/json", ...extra };
  const tok = cloudGetAccessToken();
  if (tok) h.Authorization = `Bearer ${tok}`;
  return h;
}

export async function checkServerAndLoad() {
  try {
    const resp = await fetch("/api/status");
    if (!resp.ok) return "offline";
    const st = await resp.json();
    if (!st.ok) return "offline";

    if (st.mode === "cloud") {
      state.cloudMode = true;
      state.serverMode = false;
      cloudInit(st.supabaseUrl, st.supabaseKey);
      const sess = await cloudRestoreSession();
      if (!sess) {
        state.cloudUser = null;
        state.cloudMember = null;
        return "cloud-auth";
      }
      state.cloudUser = sess.user;
      const mem = await cloudCheckMembership();
      state.cloudMember = mem.member;
      if (!mem.isMember) {
        return "cloud-pending";
      }
      const cfgRes = await cloudGetConfig().catch(() => null);
      if (cfgRes?.ok && cfgRes.config) {
        state.config = cfgRes.config;
        await cloudPreloadSignedUrls(state.config);
      }
      const urlProjId = new URLSearchParams(window.location.search).get("projetoId");
      if (urlProjId) {
        const pj = await cloudGetProjeto(urlProjId).catch(() => null);
        if (pj?.ok && pj.projeto) {
          await cloudPreloadSignedUrls(pj.projeto, state.config);
          state.projeto = pj.projeto;
          state.cloudProjectId = pj.id;
          state.projectPath = pj.id;
          state.hasProject = true;
          setDirty(false);
          return "project";
        }
      }
      state.hasProject = false;
      state.cloudProjectId = "";
      state.projectPath = "";
      return "home";
    }

    state.cloudMode = false;
    state.serverMode = true;
    const urlProj = new URLSearchParams(window.location.search).get("projeto");
    if (urlProj) {
      const pr = await fetch(`/api/projeto?path=${encodeURIComponent(urlProj)}`);
      const pj = await pr.json();
      if (pj.ok && pj.projeto) {
        state.projeto = pj.projeto;
        state.projectPath = pj.path || urlProj;
        if (!state.projeto.pastaProjeto && state.projectPath) {
          state.projeto.pastaProjeto = state.projectPath.replace(/[\\/][^\\/]+$/, "");
        }
        state.hasProject = true;
        setDirty(false);
        return "project";
      }
    }
    state.hasProject = false;
    state.projectPath = "";
    return "home";
  } catch {
    state.serverMode = false;
    state.cloudMode = false;
    return "offline";
  }
}

export function readFileAsDataUrl(file) {
  return new Promise((res, rej) => {
    const rd = new FileReader();
    rd.onload = () => res(rd.result);
    rd.onerror = rej;
    rd.readAsDataURL(file);
  });
}

export function getImageDims(dataUrl) {
  return new Promise((res) => {
    const im = new Image();
    im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight });
    im.src = dataUrl;
  });
}

export async function uploadOrInlineAsset(file) {
  if (state.cloudMode) {
    const dataUrl = await readFileAsDataUrl(file);
    const dims = await getImageDims(dataUrl);
    try {
      const ref = await cloudUploadFile(state.cloudProjectId || "geral", file);
      return { src: ref, w: dims.w, h: dims.h };
    } catch (err) {
      emit("toast", { msg: "Falha no upload para a nuvem: " + err.message, type: "err" });
      return { src: dataUrl, w: dims.w, h: dims.h };
    }
  }
  const dataUrl = await readFileAsDataUrl(file);
  if (state.serverMode) {
    const resp = await fetch("/api/upload-asset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: file.name,
        dataUrl,
        projectDir: state.projeto?.pastaProjeto || ""
      })
    });
    const j = await resp.json();
    if (j.ok) return { src: j.src, w: j.w, h: j.h };
  }
  const dims = await getImageDims(dataUrl);
  return { src: dataUrl, w: dims.w, h: dims.h };
}

export function makeFitForAsset(asset) {
  return computeFitRectJS(asset.w, asset.h);
}

export async function salvarProjeto() {
  if (!state.hasProject && (state.serverMode || state.cloudMode)) {
    emit("toast", { msg: "Abra ou crie um cliente antes de salvar.", type: "warn" });
    return;
  }
  if (state.cloudMode) {
    setSaving(true);
    try {
      await cloudSaveProjeto(state.cloudProjectId, state.projeto);
      setSaving(false);
      setDirty(false);
      emit("toast", { msg: "Projeto salvo na nuvem.", type: "ok" });
    } catch (err) {
      setSaving(false);
      emit("toast", { msg: "Erro ao salvar na nuvem: " + err.message, type: "err" });
    }
    return;
  }
  if (state.serverMode) {
    setSaving(true);
    try {
      const resp = await fetch("/api/salvar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projeto: state.projeto,
          projectPath: state.projectPath || ""
        })
      });
      const j = await resp.json();
      setSaving(false);
      if (j.ok) {
        if (j.path) state.projectPath = j.path;
        setDirty(false);
        emit("toast", { msg: "Projeto salvo em " + j.path, type: "ok" });
        return;
      }
      emit("toast", { msg: "Erro ao salvar: " + (j.error || "desconhecido"), type: "err" });
      return;
    } catch (err) {
      setSaving(false);
      emit("toast", { msg: "Falha de comunicação ao salvar: " + err.message, type: "err" });
      return;
    }
  }

  const blob = new Blob([JSON.stringify(state.projeto, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "projeto.json";
  a.click();
  URL.revokeObjectURL(url);
  setDirty(false);
  emit("toast", { msg: "projeto.json baixado (modo offline).", type: "ok" });
}

export async function abrirCaminhoNoSistema(path = "") {
  if (!state.serverMode) {
    emit("toast", { msg: "Disponível apenas com o servidor local ativo.", type: "warn" });
    return;
  }
  try {
    const resp = await fetch("/api/abrir-pasta", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: path || "",
        projectDir: state.projeto?.pastaProjeto || ""
      })
    });
    const j = await resp.json();
    if (!j.ok) emit("toast", { msg: j.error || "Não foi possível abrir o local.", type: "err" });
  } catch (err) {
    emit("toast", { msg: "Erro ao abrir: " + err.message, type: "err" });
  }
}

export async function abrirPastaProjeto() {
  return abrirCaminhoNoSistema("");
}

let silentSaveTimer = null;
export function salvarProjetoSilencioso() {
  if ((!state.serverMode && !state.cloudMode) || !state.hasProject) return;
  clearTimeout(silentSaveTimer);
  const delay = state.cloudMode ? 650 : 40;
  silentSaveTimer = setTimeout(async () => {
    try {
      setSaving(true);
      if (state.cloudMode) {
        await cloudSaveProjeto(state.cloudProjectId, state.projeto);
        setSaving(false);
        setDirty(false);
        return;
      }
      const resp = await fetch("/api/salvar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projeto: state.projeto,
          projectPath: state.projectPath || ""
        })
      });
      const j = await resp.json();
      setSaving(false);
      if (j.ok) {
        if (j.path) state.projectPath = j.path;
        setDirty(false);
      }
    } catch {
      setSaving(false);
    }
  }, delay);
}

export async function exportarPdfComProgresso(buildOfflinePrintCb) {
  const selecionadas = (state.projeto.pranchas || []).filter(p => p.selecionada !== false);
  if (!selecionadas.length) {
    emit("toast", { msg: "Marque pelo menos 1 prancha para exportar o PDF.", type: "warn" });
    return;
  }

  if (state.cloudMode) {
    emit("pdfProgress", { state: "start", done: 0, total: selecionadas.length });
    try {
      const resp = await fetch("/api/exportar-pdf", {
        method: "POST",
        headers: cloudAuthHeaders(),
        body: JSON.stringify({
          projeto: state.projeto,
          idsSelecionadas: selecionadas.map(p => p.id)
        })
      });
      if (!resp.ok) {
        const ej = await resp.json().catch(() => ({}));
        emit("pdfProgress", { state: "error", msg: ej.error || "Erro ao gerar PDF na nuvem." });
        return;
      }
      const blob = await resp.blob();
      const filename = extractFilenameFromHeader(resp, `${state.projeto.cliente || "Detalhamento"}.pdf`);
      triggerBlobDownload(blob, filename);
      emit("pdfProgress", { state: "ready", done: selecionadas.length, total: selecionadas.length, filename, driveOk: false });
      emit("toast", { msg: `PDF baixado (${selecionadas.length} prancha(s)).`, type: "ok" });
    } catch (err) {
      emit("pdfProgress", { state: "error", msg: err.message });
    }
    return;
  }

  if (!state.serverMode) {
    buildOfflinePrintCb(selecionadas);
    window.print();
    return;
  }

  emit("pdfProgress", { state: "start", done: 0, total: selecionadas.length });

  try {
    const startResp = await fetch("/api/exportar-pdf-job", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projeto: state.projeto,
        idsSelecionadas: selecionadas.map(p => p.id)
      })
    });
    const job = await startResp.json();
    if (!job.ok) {
      emit("pdfProgress", { state: "error", msg: job.error || "Erro ao iniciar exportação." });
      return;
    }

    const jobId = job.jobId;
    while (true) {
      await new Promise(r => setTimeout(r, 180));
      const stResp = await fetch(`/api/exportar-pdf-status?job=${encodeURIComponent(jobId)}`);
      const st = await stResp.json();
      if (!st.ok) {
        emit("pdfProgress", { state: "error", msg: st.error || "Falha ao acompanhar progresso." });
        return;
      }
      if (st.status === "running") {
        emit("pdfProgress", { state: "running", done: st.done, total: st.total });
      } else if (st.status === "ready") {
        const dlUrl = `/api/exportar-pdf-download?job=${encodeURIComponent(jobId)}`;
        const a = document.createElement("a");
        a.href = dlUrl;
        a.download = st.filename || "Detalhamento.pdf";
        a.click();
        emit("pdfProgress", {
          state: "ready",
          done: st.total,
          total: st.total,
          filename: st.filename,
          savedPath: st.savedPath,
          driveOk: Boolean(st.driveOk),
          drivePath: st.drivePath || "",
          driveErro: st.driveErro || "",
          downloadUrl: dlUrl
        });
        emit("toast", {
          msg: st.driveOk
            ? `PDF salvo na pasta do projeto e no Drive (${st.total} prancha(s)).`
            : `PDF exportado localmente (${st.total} prancha(s)).`,
          type: st.driveOk ? "ok" : "warn"
        });
        return;
      } else {
        emit("pdfProgress", { state: "error", msg: st.error || "Erro durante a geração do PDF." });
        return;
      }
    }
  } catch (err) {
    emit("pdfProgress", { state: "error", msg: err.message });
  }
}

export async function carregarConfigAPI() {
  if (state.cloudMode) return cloudGetConfig();
  const resp = await fetch("/api/config");
  return resp.json();
}

export async function salvarConfigAPI(config) {
  if (state.cloudMode) return cloudSaveConfig(config);
  const resp = await fetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ config })
  });
  return resp.json();
}

export async function criarPastaDriveAPI(pastaBase) {
  const resp = await fetch("/api/criar-pasta-drive", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pastaBase })
  });
  return resp.json();
}

export async function proximoPedidoAPI() {
  if (state.cloudMode) return cloudProximoPedido();
  const resp = await fetch("/api/proximo-pedido", { method: "POST" });
  return resp.json();
}

export async function gerarOrcamentoAPI(projeto, formato) {
  if (state.cloudMode) {
    const resp = await fetch("/api/gerar-orcamento", {
      method: "POST",
      headers: cloudAuthHeaders(),
      body: JSON.stringify({ projeto, config: state.config, formato })
    });
    if (!resp.ok) {
      const ej = await resp.json().catch(() => ({}));
      return { ok: false, error: ej.error || "Falha ao gerar orçamento." };
    }
    const blob = await resp.blob();
    const fn = extractFilenameFromHeader(resp, `Orcamento.${formato}`);
    triggerBlobDownload(blob, fn);
    return { ok: true, cloudDownload: true, filename: fn };
  }
  const resp = await fetch("/api/gerar-orcamento", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projeto, formato })
  });
  return resp.json();
}

export async function gerarContratoAPI(projeto, formato) {
  if (state.cloudMode) {
    const resp = await fetch("/api/gerar-contrato", {
      method: "POST",
      headers: cloudAuthHeaders(),
      body: JSON.stringify({ projeto, config: state.config, formato })
    });
    if (!resp.ok) {
      const ej = await resp.json().catch(() => ({}));
      return { ok: false, error: ej.error || "Falha ao gerar contrato." };
    }
    const blob = await resp.blob();
    const fn = extractFilenameFromHeader(resp, `Contrato.${formato}`);
    triggerBlobDownload(blob, fn);
    return { ok: true, cloudDownload: true, filename: fn };
  }
  const resp = await fetch("/api/gerar-contrato", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projeto, formato })
  });
  return resp.json();
}

export async function listarRendersProjetoAPI() {
  if (state.cloudMode) return { ok: true, pastas: [], arquivosPromob: [] };
  const pd = state.projeto?.pastaProjeto ? `?projectDir=${encodeURIComponent(state.projeto.pastaProjeto)}` : "";
  const resp = await fetch(`/api/renders-projeto${pd}`);
  return resp.json();
}

export async function gerarApresentacaoAPI(projeto, formato) {
  if (state.cloudMode) {
    const resp = await fetch("/api/exportar-apresentacao", {
      method: "POST",
      headers: cloudAuthHeaders(),
      body: JSON.stringify({ projeto, config: state.config, formato })
    });
    if (!resp.ok) {
      const ej = await resp.json().catch(() => ({}));
      return { ok: false, error: ej.error || "Falha ao gerar apresentação." };
    }
    const blob = await resp.blob();
    const fn = extractFilenameFromHeader(resp, `Apresentacao.${formato}`);
    triggerBlobDownload(blob, fn);
    return { ok: true, cloudDownload: true, filename: fn };
  }
  const resp = await fetch("/api/gerar-apresentacao", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projeto, formato })
  });
  return resp.json();
}

export async function listarProjetosRecentesAPI() {
  const resp = await fetch("/api/projetos-recentes");
  return resp.json();
}

export async function abrirProjetoPorCaminhoAPI(path) {
  const resp = await fetch(`/api/projeto?path=${encodeURIComponent(path)}`);
  return resp.json();
}

export async function criarNovoProjetoAPI(cliente, pastaProjeto) {
  const resp = await fetch("/api/novo-projeto", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cliente, pastaProjeto })
  });
  return resp.json();
}

export async function removerProjetoRecenteAPI(path) {
  const resp = await fetch("/api/remover-recente", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path })
  });
  return resp.json();
}

export async function escolherPastaAPI(initialDir = "", title = "Selecionar pasta") {
  const resp = await fetch("/api/escolher-pasta", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initialDir, title })
  });
  return resp.json();
}

export async function escolherArquivoAPI(initialDir = "", title = "Selecionar arquivo", filetypes = null, multiple = false) {
  const resp = await fetch("/api/escolher-arquivo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initialDir, title, filetypes, multiple: Boolean(multiple) })
  });
  return resp.json();
}

export async function importarPromobAPI(payload) {
  const resp = await fetch("/api/importar-promob", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return resp.json();
}

export async function importarPromobUploadAPI(payload) {
  const resp = await fetch("/api/importar-promob-upload", {
    method: "POST",
    headers: cloudAuthHeaders(),
    body: JSON.stringify(payload)
  });
  return resp.json();
}

export async function gerarOrcamentoIaAPI(projeto) {
  const resp = await fetch("/api/orcamento-ia", {
    method: "POST",
    headers: state.cloudMode ? cloudAuthHeaders() : { "Content-Type": "application/json" },
    body: JSON.stringify({
      projeto,
      config: state.cloudMode ? state.config : undefined,
      projectDir: projeto?.pastaProjeto || ""
    })
  });
  return resp.json();
}

export async function testarIaAPI(apiKey, modelo) {
  const resp = await fetch("/api/testar-ia", {
    method: "POST",
    headers: state.cloudMode ? cloudAuthHeaders() : { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey, modelo })
  });
  return resp.json();
}

export async function importarOrcamentoArquivoAPI(file) {
  const dataUrl = await readFileAsDataUrl(file);
  const resp = await fetch("/api/importar-orcamento-arquivo", {
    method: "POST",
    headers: state.cloudMode ? cloudAuthHeaders() : { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: file.name,
      dataBase64: dataUrl
    })
  });
  return resp.json();
}

// =============================================================================
// Gestão: Comissões & Atividades (Nuvem / Local / Fallback offline)
// =============================================================================

const LS_COMISSOES = "ed_comissoes_offline";
const LS_ATIVIDADES = "ed_atividades_offline";

function readLS(key) {
  try {
    const raw = localStorage.getItem(key);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeLS(key, arr) {
  try { localStorage.setItem(key, JSON.stringify(arr)); } catch { /* ignore */ }
}

export async function listarComissoesAPI() {
  if (state.cloudMode) return cloudListComissoes();
  if (state.serverMode) {
    const resp = await fetch("/api/comissoes");
    const j = await resp.json();
    if (!j.ok) throw new Error(j.error || "Erro ao carregar comissões.");
    return j.items || [];
  }
  return readLS(LS_COMISSOES);
}

export async function salvarComissaoAPI(item) {
  if (state.cloudMode) return cloudSaveComissao(item);
  if (state.serverMode) {
    const resp = await fetch("/api/comissoes/salvar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item })
    });
    const j = await resp.json();
    if (!j.ok) throw new Error(j.error || "Erro ao salvar comissão.");
    return j.item;
  }
  const items = readLS(LS_COMISSOES);
  const id = item.id || `com_${Date.now().toString(36)}`;
  const reg = { ...item, id, valor_comissao: Math.round(Number(item.valor_pedido || 0) * Number(item.percentual || 0)) / 100 };
  const idx = items.findIndex(x => x.id === id);
  if (idx >= 0) items[idx] = reg;
  else items.unshift(reg);
  writeLS(LS_COMISSOES, items);
  return reg;
}

export async function excluirComissaoAPI(id) {
  if (state.cloudMode) return cloudDeleteComissao(id);
  if (state.serverMode) {
    const resp = await fetch("/api/comissoes/excluir", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id })
    });
    const j = await resp.json();
    if (!j.ok) throw new Error(j.error || "Erro ao excluir comissão.");
    return j;
  }
  writeLS(LS_COMISSOES, readLS(LS_COMISSOES).filter(x => x.id !== id));
  return { ok: true };
}

export async function listarAtividadesAPI() {
  if (state.cloudMode) return cloudListAtividades();
  if (state.serverMode) {
    const resp = await fetch("/api/atividades");
    const j = await resp.json();
    if (!j.ok) throw new Error(j.error || "Erro ao carregar atividades.");
    return j.items || [];
  }
  return readLS(LS_ATIVIDADES);
}

export async function salvarAtividadeAPI(item) {
  if (state.cloudMode) return cloudSaveAtividade(item);
  if (state.serverMode) {
    const resp = await fetch("/api/atividades/salvar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item })
    });
    const j = await resp.json();
    if (!j.ok) throw new Error(j.error || "Erro ao salvar atividade.");
    return j.item;
  }
  const items = readLS(LS_ATIVIDADES);
  const id = item.id || `ativ_${Date.now().toString(36)}`;
  const reg = { ...item, id };
  const idx = items.findIndex(x => x.id === id);
  if (idx >= 0) items[idx] = reg;
  else items.unshift(reg);
  writeLS(LS_ATIVIDADES, items);
  return reg;
}

export async function excluirAtividadeAPI(id) {
  if (state.cloudMode) return cloudDeleteAtividade(id);
  if (state.serverMode) {
    const resp = await fetch("/api/atividades/excluir", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id })
    });
    const j = await resp.json();
    if (!j.ok) throw new Error(j.error || "Erro ao excluir atividade.");
    return j;
  }
  writeLS(LS_ATIVIDADES, readLS(LS_ATIVIDADES).filter(x => x.id !== id));
  return { ok: true };
}

export async function listarProjetosComValoresAPI() {
  if (state.cloudMode) return cloudListProjetosComValores();
  if (state.serverMode) {
    const rec = await listarProjetosRecentesAPI();
    const list = (rec && rec.ok && Array.isArray(rec.projetos)) ? rec.projetos : [];
    const out = [];
    for (const p of list) {
      if (!p.existe) continue;
      try {
        const det = await abrirProjetoPorCaminhoAPI(p.path);
        if (det && det.ok && det.projeto) {
          const d = det.projeto;
          const orc = d.orcamento || {};
          const con = d.contrato || {};
          const somaOrc = (orc.itens || []).reduce((acc, it) => acc + (Number(it.valor) || 0), 0);
          const valFinal = Number(con.valorFinal || 0) || somaOrc;
          out.push({
            id: p.path,
            projetoId: d.id || null,
            cliente: String(con.nome || orc.cliente || d.cliente || p.cliente || "Cliente").trim(),
            valorPedido: Math.round(valFinal * 100) / 100,
            valorOrcamento: Math.round(somaOrc * 100) / 100,
            dataFechamento: con.dataFechamento || orc.data || "",
            atualizadoEm: p.atualizadoEm || ""
          });
        }
      } catch { /* ignore unreadable project */ }
    }
    return out;
  }
  if (state.hasProject && state.projeto) {
    const d = state.projeto;
    const orc = d.orcamento || {};
    const con = d.contrato || {};
    const somaOrc = (orc.itens || []).reduce((acc, it) => acc + (Number(it.valor) || 0), 0);
    const valFinal = Number(con.valorFinal || 0) || somaOrc;
    return [{
      id: d.id || "",
      projetoId: null,
      cliente: String(con.nome || orc.cliente || d.cliente || "Cliente").trim(),
      valorPedido: Math.round(valFinal * 100) / 100,
      valorOrcamento: Math.round(somaOrc * 100) / 100,
      dataFechamento: con.dataFechamento || orc.data || "",
      atualizadoEm: ""
    }];
  }
  return [];
}
