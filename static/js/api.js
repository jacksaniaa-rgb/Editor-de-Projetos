/* Comunicação com servidor_editor.py e fallback offline */

import { state, emit, setDirty, setSaving } from "./estado.js";
import { computeFitRectJS } from "./utils.js";

export function resolveImgUrl(src, mode = "display") {
  if (!src) return "";
  if (src.startsWith("data:") || src.startsWith("blob:") || src.startsWith("http")) return src;
  if (state.serverMode) {
    return `/api/imagem?src=${encodeURIComponent(src)}&mode=${mode}`;
  }
  return src;
}

export function resolveThumbUrl(src) {
  if (!src) return "";
  if (src.startsWith("data:") || src.startsWith("blob:") || src.startsWith("http")) return src;
  if (state.serverMode) {
    return `/api/thumb?src=${encodeURIComponent(src)}`;
  }
  return src;
}

export async function checkServerAndLoad() {
  try {
    const resp = await fetch("/api/status");
    if (!resp.ok) return false;
    const st = await resp.json();
    if (!st.ok) return false;
    state.serverMode = true;
    if (st.projetoAtual) {
      const pr = await fetch("/api/projeto");
      const pj = await pr.json();
      if (pj.ok && pj.projeto) {
        state.projeto = pj.projeto;
        setDirty(false);
        return true;
      }
    }
    return true;
  } catch {
    state.serverMode = false;
    return false;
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
  const dataUrl = await readFileAsDataUrl(file);
  if (state.serverMode) {
    const resp = await fetch("/api/upload-asset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, dataUrl })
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
  if (state.serverMode) {
    setSaving(true);
    try {
      const resp = await fetch("/api/salvar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projeto: state.projeto })
      });
      const j = await resp.json();
      setSaving(false);
      if (j.ok) {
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
      body: JSON.stringify(path ? { path } : {})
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
  if (!state.serverMode) return;
  clearTimeout(silentSaveTimer);
  silentSaveTimer = setTimeout(async () => {
    try {
      setSaving(true);
      const resp = await fetch("/api/salvar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projeto: state.projeto })
      });
      const j = await resp.json();
      setSaving(false);
      if (j.ok) {
        setDirty(false);
      }
    } catch {
      setSaving(false);
    }
  }, 40);
}

export async function exportarPdfComProgresso(buildOfflinePrintCb) {
  const selecionadas = (state.projeto.pranchas || []).filter(p => p.selecionada !== false);
  if (!selecionadas.length) {
    emit("toast", { msg: "Marque pelo menos 1 prancha para exportar o PDF.", type: "warn" });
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
  const resp = await fetch("/api/config");
  return resp.json();
}

export async function salvarConfigAPI(config) {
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
  const resp = await fetch("/api/proximo-pedido", { method: "POST" });
  return resp.json();
}

export async function gerarOrcamentoAPI(projeto, formato) {
  const resp = await fetch("/api/gerar-orcamento", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projeto, formato })
  });
  return resp.json();
}

export async function gerarContratoAPI(projeto, formato) {
  const resp = await fetch("/api/gerar-contrato", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projeto, formato })
  });
  return resp.json();
}
