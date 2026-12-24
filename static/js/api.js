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

// =============================================================================
// Processamento de Logo no Cliente (Modo Nuvem — recorte + fundo transparente)
// =============================================================================
const _processedLogoCache = new Map();
const _processedLogoMeta = new Map();
const _processedLogoPending = new Map();

function _resolveEffectiveLogoSrc(src) {
  const emp = state.config?.empresa || {};
  const logoAp = String(emp.logoApresentacao || "").trim();
  const logoPad = String(emp.logoPadrao || "").trim();
  const projLogo = String(state.projeto?.logo?.src || "").trim();
  const raw = String(src || "").trim();

  if (logoAp && (!raw || raw === logoPad || raw === projLogo || (!/^(storage:\/\/|data:|blob:|https?:)/i.test(raw) && state.cloudMode))) {
    return logoAp;
  }
  if (state.cloudMode && raw && !/^(storage:\/\/|data:|blob:|https?:)/i.test(raw)) {
    return logoAp || logoPad || "";
  }
  return raw || logoAp || logoPad || projLogo || "";
}

export function getProcessedLogoMeta(src) {
  const eff = _resolveEffectiveLogoSrc(src);
  const baseUrl = resolveImgUrl(eff, "display");
  if (!baseUrl) return null;
  return _processedLogoMeta.get(baseUrl) || null;
}

async function _loadImageFromUrlForCanvas(url) {
  let objUrl = "";
  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const blob = await resp.blob();
    objUrl = URL.createObjectURL(blob);
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = objUrl;
    });
    return { img, cleanup: () => URL.revokeObjectURL(objUrl) };
  } catch {
    if (objUrl) URL.revokeObjectURL(objUrl);
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = url;
    });
    return { img, cleanup: () => {} };
  }
}

function _processLogoCanvasData(img, mode) {
  const w0 = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) return { dataUrl: "", isStacked: false };

  const c = document.createElement("canvas");
  c.width = w0;
  c.height = h0;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const imgData = ctx.getImageData(0, 0, w0, h0);
  const data = imgData.data;

  const sampleX = w0 > 4 ? 2 : 0;
  const sampleY = h0 > 4 ? 2 : 0;
  const si = (sampleY * w0 + sampleX) * 4;
  const c0r = data[si], c0g = data[si + 1], c0b = data[si + 2], c0a = data[si + 3];
  const isDarkGreyBg = (
    c0a > 200 &&
    Math.abs(c0r - c0g) <= 10 &&
    Math.abs(c0g - c0b) <= 10 &&
    c0r >= 62 && c0r <= 105
  );
  const isStacked = isDarkGreyBg && (w0 > h0 * 1.6);

  let cropX0 = 0, cropY0 = 0, cropX1 = w0, cropY1 = h0;

  if (isDarkGreyBg) {
    const bg = c0r;
    if (mode === "logo_emblema" && w0 > h0 * 1.6) {
      let minTopX = w0, maxTopX = 0;
      const topLimitY = Math.floor(h0 * 0.50);
      for (let y = 4; y < topLimitY; y++) {
        for (let x = 4; x < w0 - 4; x++) {
          const idx = (y * w0 + x) * 4;
          const dist = Math.max(Math.abs(data[idx] - bg), Math.abs(data[idx + 1] - bg), Math.abs(data[idx + 2] - bg));
          if (dist > 16) {
            if (x < minTopX) minTopX = x;
            if (x > maxTopX) maxTopX = x;
          }
        }
      }
      const xLo = minTopX <= maxTopX ? Math.max(4, minTopX - 10) : 4;
      const xHi = minTopX <= maxTopX ? Math.min(w0 - 4, maxTopX + 10) : w0 - 4;

      let yCut = Math.floor(h0 * 0.67);
      let seenFg = false;
      const yScanStart = Math.floor(h0 * 0.45);
      const yScanEnd = Math.floor(h0 * 0.72);
      for (let yy = yScanStart; yy < yScanEnd; yy++) {
        let hasFg = false;
        for (let xx = xLo; xx < xHi; xx += 2) {
          const idx = (yy * w0 + xx) * 4;
          const dist = Math.max(Math.abs(data[idx] - bg), Math.abs(data[idx + 1] - bg), Math.abs(data[idx + 2] - bg));
          if (dist > 16) { hasFg = true; break; }
        }
        if (hasFg) seenFg = true;
        else if (seenFg) { yCut = yy; break; }
      }

      let xsMin = w0, xsMax = 0, ysMin = h0, ysMax = 0;
      for (let y = 4; y < yCut; y++) {
        for (let x = xLo; x < xHi; x++) {
          const idx = (y * w0 + x) * 4;
          const dist = Math.max(Math.abs(data[idx] - bg), Math.abs(data[idx + 1] - bg), Math.abs(data[idx + 2] - bg));
          if (dist > 16) {
            if (x < xsMin) xsMin = x;
            if (x > xsMax) xsMax = x;
            if (y < ysMin) ysMin = y;
            if (y > ysMax) ysMax = y;
          }
        }
      }
      if (xsMin <= xsMax && ysMin <= ysMax) {
        const pad = 6;
        cropX0 = Math.max(0, xsMin - pad);
        cropY0 = Math.max(0, ysMin - pad);
        cropX1 = Math.min(w0, xsMax + pad);
        cropY1 = Math.min(yCut, ysMax + pad);
      }
    }

    // Desmescla suave do fundo cinza na área de interesse
    for (let y = cropY0; y < cropY1; y++) {
      for (let x = cropX0; x < cropX1; x++) {
        const idx = (y * w0 + x) * 4;
        const a = data[idx + 3];
        if (a === 0) continue;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2];
        const dist = Math.max(Math.abs(r - bg), Math.abs(g - bg), Math.abs(b - bg));
        if (dist <= 10) {
          data[idx + 3] = 0;
        } else {
          const af = Math.min(1.0, (dist - 10.0) / 48.0);
          data[idx] = Math.max(0, Math.min(255, Math.round((r - (1.0 - af) * bg) / af)));
          data[idx + 1] = Math.max(0, Math.min(255, Math.round((g - (1.0 - af) * bg) / af)));
          data[idx + 2] = Math.max(0, Math.min(255, Math.round((b - (1.0 - af) * bg) / af)));
          data[idx + 3] = Math.round(af * 255);
        }
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  // Tight-crop final pelo bounding box de alpha > 12 dentro de [cropX0..cropX1, cropY0..cropY1]
  let bx0 = cropX1, by0 = cropY1, bx1 = cropX0, by1 = cropY0;
  for (let y = cropY0; y < cropY1; y++) {
    for (let x = cropX0; x < cropX1; x++) {
      const idx = (y * w0 + x) * 4;
      if (data[idx + 3] > 12) {
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
      }
    }
  }
  if (bx0 <= bx1 && by0 <= by1) {
    const pad = 4;
    cropX0 = Math.max(0, bx0 - pad);
    cropY0 = Math.max(0, by0 - pad);
    cropX1 = Math.min(w0, bx1 + pad + 1);
    cropY1 = Math.min(h0, by1 + pad + 1);
  }

  const outW = Math.max(1, cropX1 - cropX0);
  const outH = Math.max(1, cropY1 - cropY0);
  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  out.getContext("2d").drawImage(c, cropX0, cropY0, outW, outH, 0, 0, outW, outH);
  return { dataUrl: out.toDataURL("image/png"), isStacked };
}

export function resolveLogoProcessedUrl(src, mode = "logo_emblema", onReady = null) {
  const effectiveSrc = _resolveEffectiveLogoSrc(src);
  if (!effectiveSrc) return "";
  if (state.serverMode && !effectiveSrc.startsWith("storage://")) {
    const pd = state.projeto?.pastaProjeto ? `&projectDir=${encodeURIComponent(state.projeto.pastaProjeto)}` : "";
    return `/api/imagem?src=${encodeURIComponent(effectiveSrc)}&mode=${mode}${pd}`;
  }
  const baseUrl = resolveImgUrl(effectiveSrc, "display");
  if (!baseUrl) return "";
  const cacheKey = `${baseUrl}::${mode}`;
  if (_processedLogoCache.has(cacheKey)) {
    return _processedLogoCache.get(cacheKey);
  }

  let entry = _processedLogoPending.get(cacheKey);
  if (entry) {
    if (typeof onReady === "function") entry.callbacks.add(onReady);
    return "";
  }
  const callbacks = new Set();
  if (typeof onReady === "function") callbacks.add(onReady);
  entry = { callbacks };
  _processedLogoPending.set(cacheKey, entry);

  _loadImageFromUrlForCanvas(baseUrl)
    .then(({ img, cleanup }) => {
      try {
        const res = _processLogoCanvasData(img, mode);
        _processedLogoMeta.set(baseUrl, { isStacked: res.isStacked });
        _processedLogoCache.set(cacheKey, res.dataUrl || baseUrl);
      } finally {
        cleanup();
      }
      _processedLogoPending.delete(cacheKey);
      entry.callbacks.forEach((cb) => {
        try { cb(); } catch { /* ignore */ }
      });
    })
    .catch(() => {
      _processedLogoCache.set(cacheKey, baseUrl);
      _processedLogoPending.delete(cacheKey);
      entry.callbacks.forEach((cb) => {
        try { cb(); } catch { /* ignore */ }
      });
    });

  return "";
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

async function compressImageForCloud(file, maxSide = 2400, maxBytes = 2500000) {
  try {
    const dataUrl = await readFileAsDataUrl(file);
    const dims = await getImageDims(dataUrl);
    const mime = String(file.type || "").toLowerCase();
    const isRaster = /image\/(jpeg|jpg|png|webp)/.test(mime) || /\.(jpe?g|png|webp)$/i.test(file.name || "");
    const tooLarge = (file.size || 0) > maxBytes || Math.max(dims.w || 0, dims.h || 0) > maxSide;
    if (!isRaster || !tooLarge || !dims.w || !dims.h) {
      return { file, w: dims.w, h: dims.h };
    }
    const scale = Math.min(1, maxSide / Math.max(dims.w, dims.h));
    const tw = Math.max(1, Math.round(dims.w * scale));
    const th = Math.max(1, Math.round(dims.h * scale));
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = dataUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, tw, th);
    ctx.drawImage(img, 0, 0, tw, th);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.90));
    if (!blob || blob.size >= (file.size || Infinity)) {
      return { file, w: dims.w, h: dims.h };
    }
    const baseName = String(file.name || "imagem").replace(/\.[^.]+$/, "");
    const newFile = new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
    return { file: newFile, w: tw, h: th };
  } catch {
    return { file, w: 0, h: 0 };
  }
}

export async function uploadOrInlineAsset(file) {
  if (state.cloudMode) {
    const opt = await compressImageForCloud(file);
    const ref = await cloudUploadFile(state.cloudProjectId || "geral", opt.file);
    return { src: ref, w: opt.w, h: opt.h };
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

// =============================================================================
// Modal de Prévia Real do PDF (antes de salvar / baixar)
// =============================================================================

let _pdfPreviewState = {
  blob: null,
  blobUrl: "",
  filename: "documento.pdf",
  openedNewTab: false,
  bound: false,
  recentTabUrls: []
};

function _cleanupPdfUrlLater(url, keepForTab) {
  if (!url) return;
  if (keepForTab) {
    _pdfPreviewState.recentTabUrls.push(url);
    while (_pdfPreviewState.recentTabUrls.length > 3) {
      const old = _pdfPreviewState.recentTabUrls.shift();
      try { URL.revokeObjectURL(old); } catch { /* ignore */ }
    }
    return;
  }
  try { URL.revokeObjectURL(url); } catch { /* ignore */ }
}

export function closePdfPreviewModal() {
  const backdrop = document.getElementById("modal-pdf-preview");
  const iframe = document.getElementById("pdfpv-iframe");
  if (backdrop) backdrop.classList.remove("open");
  if (iframe) iframe.src = "about:blank";
  if (_pdfPreviewState.blobUrl) {
    _cleanupPdfUrlLater(_pdfPreviewState.blobUrl, _pdfPreviewState.openedNewTab);
    _pdfPreviewState.blobUrl = "";
  }
  _pdfPreviewState.blob = null;
  _pdfPreviewState.openedNewTab = false;
}

function _ensurePdfPreviewBindings() {
  if (_pdfPreviewState.bound) return;
  _pdfPreviewState.bound = true;

  const backdrop = document.getElementById("modal-pdf-preview");
  const iframe = document.getElementById("pdfpv-iframe");

  document.getElementById("btn-pdfpv-close")?.addEventListener("click", closePdfPreviewModal);
  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop) closePdfPreviewModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && backdrop?.classList.contains("open")) {
      closePdfPreviewModal();
    }
  });
  document.getElementById("btn-pdfpv-download")?.addEventListener("click", () => {
    if (!_pdfPreviewState.blob) return;
    triggerBlobDownload(_pdfPreviewState.blob, _pdfPreviewState.filename || "documento.pdf");
    emit("toast", { msg: `${_pdfPreviewState.filename || "PDF"} baixado.`, type: "ok" });
  });
  document.getElementById("btn-pdfpv-newtab")?.addEventListener("click", () => {
    if (!_pdfPreviewState.blobUrl) return;
    _pdfPreviewState.openedNewTab = true;
    window.open(_pdfPreviewState.blobUrl, "_blank");
  });
  document.getElementById("btn-pdfpv-print")?.addEventListener("click", () => {
    if (!_pdfPreviewState.blobUrl) return;
    try {
      const cw = iframe?.contentWindow;
      if (cw) {
        cw.focus();
        cw.print();
        return;
      }
    } catch { /* fallback */ }
    _pdfPreviewState.openedNewTab = true;
    window.open(_pdfPreviewState.blobUrl, "_blank");
  });
  window.addEventListener("beforeunload", () => {
    if (_pdfPreviewState.blobUrl) {
      try { URL.revokeObjectURL(_pdfPreviewState.blobUrl); } catch { /* ignore */ }
    }
    _pdfPreviewState.recentTabUrls.forEach(u => {
      try { URL.revokeObjectURL(u); } catch { /* ignore */ }
    });
  });
}

export async function openPdfPreviewModal({ blob = null, url = "", filename = "documento.pdf", title = "Prévia do PDF", localInfo = null } = {}) {
  _ensurePdfPreviewBindings();
  const backdrop = document.getElementById("modal-pdf-preview");
  const titleEl = document.getElementById("pdfpv-title");
  const fnEl = document.getElementById("pdfpv-filename");
  const iframe = document.getElementById("pdfpv-iframe");
  const localBar = document.getElementById("pdfpv-local-bar");
  if (!backdrop || !iframe) return;

  let pdfBlob = null;
  if (blob) {
    pdfBlob = blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" });
  } else if (url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("Não foi possível carregar a prévia do PDF.");
    const raw = await resp.blob();
    pdfBlob = raw.type === "application/pdf" ? raw : new Blob([raw], { type: "application/pdf" });
  }
  if (!pdfBlob) return;

  if (_pdfPreviewState.blobUrl) {
    _cleanupPdfUrlLater(_pdfPreviewState.blobUrl, _pdfPreviewState.openedNewTab);
  }
  const blobUrl = URL.createObjectURL(pdfBlob);
  _pdfPreviewState.blob = pdfBlob;
  _pdfPreviewState.blobUrl = blobUrl;
  _pdfPreviewState.filename = filename || "documento.pdf";
  _pdfPreviewState.openedNewTab = false;

  if (titleEl) titleEl.textContent = title || "Prévia do PDF";
  if (fnEl) fnEl.textContent = _pdfPreviewState.filename;

  if (localBar) {
    if (localInfo && (localInfo.localPath || localInfo.drivePath)) {
      localBar.innerHTML = "";
      const txtSpan = document.createElement("span");
      const msgParts = [];
      if (localInfo.localPath) msgParts.push(`Salvo em: ${localInfo.localPath}`);
      if (localInfo.driveOk && localInfo.drivePath) msgParts.push(`Drive: ${localInfo.drivePath}`);
      txtSpan.textContent = msgParts.join(" · ");
      localBar.appendChild(txtSpan);
      if (localInfo.localPath) {
        const btnDir = document.createElement("button");
        btnDir.type = "button";
        btnDir.className = "btn-outline btn-xs";
        btnDir.textContent = "Abrir pasta";
        btnDir.onclick = () => {
          const dir = localInfo.localPath.replace(/[\\/][^\\/]+$/, "");
          abrirCaminhoNoSistema(dir);
        };
        localBar.appendChild(btnDir);
      }
      localBar.style.display = "flex";
    } else {
      localBar.style.display = "none";
      localBar.innerHTML = "";
    }
  }

  iframe.src = `${blobUrl}#toolbar=1&navpanes=0&view=FitH`;
  backdrop.classList.add("open");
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
          config: state.config,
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
      emit("pdfProgress", { state: "close" });
      await openPdfPreviewModal({ blob, filename, title: "Prévia — Detalhamento" });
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
        emit("pdfProgress", { state: "close" });
        await openPdfPreviewModal({
          url: dlUrl,
          filename: st.filename || "Detalhamento.pdf",
          title: "Prévia — Detalhamento",
          localInfo: {
            localPath: st.savedPath || "",
            driveOk: Boolean(st.driveOk),
            drivePath: st.drivePath || ""
          }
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
    const fallbackName = formato === "custos_pdf" ? "Custos_Interno.pdf" : `Orcamento.${formato}`;
    const fn = extractFilenameFromHeader(resp, fallbackName);
    if (formato === "pdf" || formato === "custos_pdf") {
      return { ok: true, cloudPreview: true, blob, filename: fn };
    }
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
    if (formato === "pdf") {
      return { ok: true, cloudPreview: true, blob, filename: fn };
    }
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
    if (formato === "pdf") {
      return { ok: true, cloudPreview: true, blob, filename: fn };
    }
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

export async function criarNovoProjetoAPI(cliente, pastaProjeto, empresa = "") {
  const resp = await fetch("/api/novo-projeto", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cliente, pastaProjeto, empresa: String(empresa || "").trim() })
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
