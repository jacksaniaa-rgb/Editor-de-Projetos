/* Módulo Apresentação 16:9 (1920x1080) — Blocos Editáveis + PDF Vetorial & PowerPoint (.pptx) */

import { state, emit, setDirty } from "./estado.js";
import { FONT_CHOICES, SVG_NS, elSvg, escapeHtml, iconSvg, uid } from "./utils.js";
import {
  gerarApresentacaoAPI,
  listarRendersProjetoAPI,
  openPdfPreviewModal,
  resolveImgUrl,
  resolveLogoProcessedUrl,
  resolveThumbUrl,
  salvarProjetoSilencioso,
  uploadOrInlineAsset
} from "./api.js";
import { mostrarResultadoDocumentoModal } from "./documentos.js";
import { cloudPreloadSignedUrls } from "./cloud.js";

function isLocalPendingSrc(src) {
  const s = String(src || "").trim();
  return Boolean(s) && !/^(storage:\/\/|data:|blob:|https?:)/i.test(s);
}

function baseFileName(src) {
  return String(src || "").split(/[\\/]/).pop().trim().toLowerCase();
}

function countPendingCloudImagesAp() {
  const pending = new Set();
  const pags = state.projeto?.apresentacao?.paginas || [];
  for (const pg of pags) {
    for (const b of (pg.blocos || [])) {
      if (b.tipo === "imagem" && isLocalPendingSrc(b.src)) {
        pending.add(baseFileName(b.src));
      }
    }
  }
  return pending.size;
}

const AP_W = 1920;
const AP_H = 1080;
const CANVA_DF_BG_URL = "/static/fundo_canva_df.jpg";
const CANVA_DF_DEFAULT_BGS = new Set(["#545454", "#4f4f4f", "#676765", "#686868", "#666666"]);

function _normWm(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function deveUsarFundoCanvaDf(slide, tema) {
  if (!slide?.marcaDagua || tema?.marcaDaguaAtiva === false) return false;
  const txt = _normWm(tema?.marcaDaguaTexto || getApConfig().marcaDaguaTexto);
  if (txt && txt !== "df moveis planejados" && txt !== "df moveis") return false;
  const bg = String(slide.fundoCor || tema?.corFundo || "#545454").trim().toLowerCase();
  return CANVA_DF_DEFAULT_BGS.has(bg);
}

let activeSlideIdx = 0;
let selectedBlockId = null;
let apDrag = null;
let rendersPastasCache = null;
const _brokenImgSrcs = new Set();
let _apImporting = false;

export function resetApresentacaoCache() {
  rendersPastasCache = null;
  activeSlideIdx = 0;
  selectedBlockId = null;
  apDrag = null;
  _brokenImgSrcs.clear();
  _apImporting = false;
}

function getMainImageBlock(pg) {
  const blocos = pg?.blocos || [];
  return blocos.find(b => b.tipo === "imagem" && b.papel === "render_principal")
    || blocos.find(b => b.tipo === "imagem")
    || null;
}

function slideTemErroOuVazio(pg) {
  if (!pg || pg.modelo !== "ambiente") return false;
  const imgBl = getMainImageBlock(pg);
  if (!imgBl || !imgBl.src) return true;
  const src = String(imgBl.src).trim();
  if (state.cloudMode && isLocalPendingSrc(src)) return true;
  if (_brokenImgSrcs.has(src)) return true;
  if (src.startsWith("storage://") && !resolveThumbUrl(src)) return true;
  return false;
}

function countBrokenSlidesAp() {
  const pags = state.projeto?.apresentacao?.paginas || [];
  return pags.filter(p => slideTemErroOuVazio(p)).length;
}

function countUncheckedSlidesAp() {
  const pags = state.projeto?.apresentacao?.paginas || [];
  return pags.filter(p => p.incluirNoPdf === false).length;
}

function setUploadProgress(visible, text = "", pct = 0) {
  const box = document.getElementById("ap-upload-progress");
  if (!box) return;
  if (!visible) {
    box.style.display = "none";
    box.innerHTML = "";
    return;
  }
  const safePct = Math.max(0, Math.min(100, Math.round(pct)));
  box.style.display = "flex";
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;gap:6px;">
      <span>${escapeHtml(text)}</span>
      <span>${safePct}%</span>
    </div>
    <div class="ap-upload-bar-track"><div class="ap-upload-bar-fill" style="width:${safePct}%;"></div></div>`;
}

function perguntarModoImportacaoImagens(qtdArquivos, qtdAtuais, qtdErros) {
  if (qtdAtuais <= 0) return Promise.resolve("substituir");
  document.getElementById("modal-ap-import-mode")?.remove();

  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.id = "modal-ap-import-mode";
    backdrop.className = "modal-backdrop open";
    const errTxt = qtdErros > 0 ? ` (<b>${qtdErros} com erro</b>)` : "";
    backdrop.innerHTML = `
      <div class="modal-card" style="max-width:460px;">
        <div class="modal-head">
          <h3>Importar ${qtdArquivos} imagem(ns)</h3>
          <button type="button" class="btn-icon-plain" id="ap-imp-x" aria-label="Fechar">${iconSvg("x")}</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;gap:10px;">
          <p style="margin:0;font-size:13.5px;line-height:1.5;color:var(--text);">
            Você já tem <b>${qtdAtuais} slide(s) de ambiente</b>${errTxt} nesta apresentação. O que deseja fazer?
          </p>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:4px;">
            <button type="button" class="btn-primary" id="ap-imp-replace" style="justify-content:center;">Substituir os slides atuais</button>
            <span style="font-size:11.5px;color:var(--text-muted);text-align:center;">Remove os slides de ambiente antigos (incluindo os com erro) e mantém Capa e Encerramento.</span>
            <button type="button" class="btn-outline" id="ap-imp-append" style="justify-content:center;margin-top:4px;">Adicionar ao final</button>
            <span style="font-size:11.5px;color:var(--text-muted);text-align:center;">Mantém os slides que já existem e coloca as novas fotos antes do Encerramento.</span>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn-outline btn-sm" id="ap-imp-cancel">Cancelar</button>
        </div>
      </div>`;
    document.body.appendChild(backdrop);

    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      window.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); finish(null); }
    };
    window.addEventListener("keydown", onKey, true);
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) finish(null); });
    backdrop.querySelector("#ap-imp-x")?.addEventListener("click", () => finish(null));
    backdrop.querySelector("#ap-imp-cancel")?.addEventListener("click", () => finish(null));
    backdrop.querySelector("#ap-imp-replace")?.addEventListener("click", () => finish("substituir"));
    backdrop.querySelector("#ap-imp-append")?.addEventListener("click", () => finish("adicionar"));
  });
}

async function executarImportacaoArquivosAp(files, modo) {
  if (_apImporting || !files?.length) return;
  _apImporting = true;
  const btnImport = document.getElementById("ap-import-imgs");
  const btnSync = document.getElementById("ap-btn-sync-cloud-imgs");
  if (btnImport) btnImport.disabled = true;
  if (btnSync) btnSync.disabled = true;

  try {
    ensureApresentacaoStructure();
    const ap = state.projeto.apresentacao;
    const total = files.length;
    let concluido = 0;
    const results = new Array(total).fill(null);
    const falhas = [];
    setUploadProgress(true, `Preparando ${total} foto(s)...`, 0);

    const CONCURRENCY = 3;
    for (let start = 0; start < total; start += CONCURRENCY) {
      const batch = [];
      for (let i = start; i < Math.min(total, start + CONCURRENCY); i++) {
        batch.push((async (idx) => {
          const f = files[idx];
          try {
            const asset = await uploadOrInlineAsset(f);
            if (asset?.src) {
              results[idx] = { file: f, asset };
            } else {
              falhas.push(f.name);
            }
          } catch {
            falhas.push(f.name);
          } finally {
            concluido += 1;
            setUploadProgress(true, `Enviando ${concluido} de ${total}...`, (concluido / total) * 100);
          }
        })(i));
      }
      await Promise.all(batch);
    }

    const okList = results.filter(Boolean);
    if (!okList.length) {
      emit("toast", { msg: "Nenhuma foto conseguiu ser enviada. Confira sua internet e tente novamente.", type: "err" });
      return;
    }

    const novosSlides = okList.map(({ file, asset }) => {
      const rot = limparRotuloArquivo(file.name);
      return criarSlideAmbiente(rot, asset.src, file.name.replace(/\.[^.]+$/, ""));
    });

    if (state.cloudMode) {
      await cloudPreloadSignedUrls(state.projeto, { novos: okList.map(x => x.asset.src) });
    }

    let firstNewIdx = 0;
    if (modo === "substituir") {
      const capas = ap.paginas.filter(p => p.modelo === "capa");
      const encs = ap.paginas.filter(p => p.modelo === "encerramento");
      const heroPick = okList.find(x => /sala/i.test(x.file.name)) || okList[0];
      if (!capas.length) {
        capas.push(criarSlideCapa(heroPick?.asset?.src || ""));
      } else if (heroPick?.asset?.src) {
        capas.forEach(c => {
          const hb = (c.blocos || []).find(b => b.tipo === "imagem" && b.papel === "hero_fundo");
          if (hb) hb.src = heroPick.asset.src;
        });
      }
      if (!encs.length) encs.push(criarSlideEncerramento());
      ap.paginas = [...capas, ...novosSlides, ...encs];
      firstNewIdx = capas.length;
      _brokenImgSrcs.clear();
    } else {
      const encIdx = ap.paginas.findIndex(p => p.modelo === "encerramento");
      const insPos = encIdx >= 0 ? encIdx : ap.paginas.length;
      ap.paginas.splice(insPos, 0, ...novosSlides);
      firstNewIdx = insPos;
    }

    selectedBlockId = null;
    activeSlideIdx = firstNewIdx;
    touchAp();
    renderApresentacao();
    selecionarSlideApresentacao(firstNewIdx, { scrollThumb: true });

    const verbo = modo === "substituir" ? "substituída(s)" : "adicionada(s)";
    if (falhas.length) {
      emit("toast", {
        msg: `${okList.length} foto(s) ${verbo}. ${falhas.length} não enviou: ${falhas.slice(0, 3).join(", ")}${falhas.length > 3 ? "..." : ""}`,
        type: "warn"
      });
    } else {
      emit("toast", {
        msg: `${okList.length} imagem(ns) ${verbo} com sucesso!`,
        type: "ok"
      });
    }
  } finally {
    setUploadProgress(false);
    if (btnImport) btnImport.disabled = false;
    if (btnSync) btnSync.disabled = false;
    _apImporting = false;
  }
}

function renderBulkCleanupBar() {
  const bar = document.getElementById("ap-bulk-bar");
  if (!bar) return;
  const paginas = state.projeto.apresentacao?.paginas || [];
  const errCount = countBrokenSlidesAp();
  const uncheckedCount = countUncheckedSlidesAp();
  const ambCount = paginas.filter(p => p.modelo === "ambiente").length;

  const btns = [];
  if (errCount > 0) {
    btns.push(`<button type="button" class="btn-danger-outline btn-xs" id="ap-del-broken" title="Remove todos os slides com foto faltando ou com erro">${iconSvg("trash")}<span>Apagar com erro (${errCount})</span></button>`);
  }
  if (uncheckedCount > 0) {
    btns.push(`<button type="button" class="btn-outline btn-xs" id="ap-del-unchecked" title="Remove todos os slides que estão desmarcados">Apagar desmarcados (${uncheckedCount})</button>`);
  }
  if (ambCount > 0 && errCount === 0) {
    btns.push(`<button type="button" class="btn-outline btn-xs" id="ap-del-all-amb" title="Apaga todos os slides de ambiente (mantém Capa e Encerramento)">Limpar ambientes (${ambCount})</button>`);
  }

  if (!btns.length) {
    bar.style.display = "none";
    bar.innerHTML = "";
    return;
  }
  bar.style.display = "flex";
  bar.innerHTML = btns.join("");

  const applyDelete = (predicate, toastMsg) => {
    const kept = paginas.filter(p => !predicate(p));
    if (!kept.length) {
      emit("toast", { msg: "A apresentação precisa manter pelo menos 1 slide.", type: "warn" });
      return;
    }
    const removed = paginas.length - kept.length;
    state.projeto.apresentacao.paginas = kept;
    if (activeSlideIdx >= kept.length) activeSlideIdx = Math.max(0, kept.length - 1);
    selectedBlockId = null;
    touchAp();
    renderApresentacao();
    emit("toast", { msg: toastMsg(removed), type: "ok" });
  };

  bar.querySelector("#ap-del-broken")?.addEventListener("click", () => {
    const curErr = countBrokenSlidesAp();
    if (!curErr) return;
    emit("confirm", {
      title: "Apagar slides com erro?",
      msg: `Deseja remover de uma vez os ${curErr} slide(s) com foto quebrada ou faltando?`,
      okLabel: "Apagar",
      onOk: () => applyDelete(p => slideTemErroOuVazio(p), n => `${n} slide(s) com erro apagado(s)!`)
    });
  });

  bar.querySelector("#ap-del-unchecked")?.addEventListener("click", () => {
    const curUn = countUncheckedSlidesAp();
    if (!curUn) return;
    emit("confirm", {
      title: "Apagar slides desmarcados?",
      msg: `Deseja remover os ${curUn} slide(s) que estão desmarcados?`,
      okLabel: "Apagar",
      onOk: () => applyDelete(p => p.incluirNoPdf === false, n => `${n} slide(s) desmarcado(s) apagado(s)!`)
    });
  });

  bar.querySelector("#ap-del-all-amb")?.addEventListener("click", () => {
    const curAmb = (state.projeto.apresentacao?.paginas || []).filter(p => p.modelo === "ambiente").length;
    if (!curAmb) return;
    emit("confirm", {
      title: "Limpar slides de ambiente?",
      msg: `Deseja remover os ${curAmb} slide(s) de ambiente? A Capa e o Encerramento serão mantidos.`,
      okLabel: "Limpar",
      onOk: () => applyDelete(p => p.modelo === "ambiente", n => `${n} slide(s) de ambiente removido(s)!`)
    });
  });
}

function selecionarSlideApresentacao(idx, { scrollThumb = true } = {}) {
  const paginas = state.projeto.apresentacao?.paginas || [];
  if (!paginas.length) return;
  const next = Math.max(0, Math.min(paginas.length - 1, Number(idx) || 0));
  if (next === activeSlideIdx && selectedBlockId === null) {
    if (scrollThumb) {
      document.querySelector("#ap-slides-list .ap-slide-card.active")?.scrollIntoView({ block: "nearest" });
    }
    return;
  }
  activeSlideIdx = next;
  selectedBlockId = null;
  renderSlidesList();
  renderStageAp();
  renderBlockProps();
  syncSlideToolbarInputs();
  if (scrollThumb) {
    document.querySelector("#ap-slides-list .ap-slide-card.active")?.scrollIntoView({ block: "nearest" });
  }
}

export function navegarSlideApresentacao(delta) {
  selecionarSlideApresentacao(activeSlideIdx + delta, { scrollThumb: true });
}

export function handleApresentacaoKeydown(e) {
  if (state.activeTab !== "apresentacao" || !state.hasProject) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (document.getElementById("ap-fs-overlay")) return false;
  if (document.querySelector(".modal-backdrop.open")) return false;
  const inlineEd = document.getElementById("inline-editor");
  if (inlineEd && inlineEd.style.display === "block") return false;

  const ae = document.activeElement;
  if (ae) {
    const tag = ae.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT" || Boolean(ae.isContentEditable)) return false;
    if (tag === "INPUT") {
      const tp = String(ae.type || "text").toLowerCase();
      if (!["checkbox", "radio", "button", "submit"].includes(tp)) return false;
    }
  }

  if (e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "PageDown") {
    e.preventDefault();
    navegarSlideApresentacao(1);
    return true;
  }
  if (e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "PageUp") {
    e.preventDefault();
    navegarSlideApresentacao(-1);
    return true;
  }
  if (e.key === "Home") {
    e.preventDefault();
    selecionarSlideApresentacao(0);
    return true;
  }
  if (e.key === "End") {
    e.preventDefault();
    selecionarSlideApresentacao((state.projeto.apresentacao?.paginas?.length || 1) - 1);
    return true;
  }
  return false;
}

function touchAp() {
  setDirty(true);
  salvarProjetoSilencioso();
}

function getApConfig() {
  const pad = state.config?.apresentacaoPadrao || {};
  const emp = state.config?.empresa || {};
  return {
    corFundo: pad.corFundo || "#545454",
    corCapaFundo: pad.corCapaFundo || "#4F4F4F",
    corDestaque: pad.corDestaque || "#DEBF3C",
    corTextoFaixa: pad.corTextoFaixa || "#EDE8E3",
    corEncerramentoFundo: pad.corEncerramentoFundo || "#FFFFFF",
    corEncerramentoTexto: pad.corEncerramentoTexto || "#72513A",
    tituloCapa: pad.tituloCapa || emp.nomeFantasia || "SUA MARCENARIA",
    subtituloCapa: pad.subtituloCapa || "MÓVEIS PLANEJADOS",
    agradecimento: pad.agradecimento || "OBRIGADA",
    marcaDaguaTexto: pad.marcaDaguaTexto || emp.nomeFantasia || "DF Móveis Planejados",
    marcaDaguaOpacidade: Number(pad.marcaDaguaOpacidade ?? 0.14),
    instagram: emp.instagram || "",
    telefone: emp.telefone || "",
    logoSrc: emp.logoApresentacao || (state.projeto.logo && state.projeto.logo.src) || emp.logoPadrao || (state.cloudMode ? "" : "logo_empresa.png")
  };
}

function limparRotuloArquivo(nomeArquivo, pastaNome = "") {
  const s = String(nomeArquivo || "").toLowerCase();
  const testarTexto = (txt) => {
    if (/planta/.test(txt)) return "APARTAMENTO";
    if (/lavabo/.test(txt)) return "LAVABO";
    if (/lavanderia/.test(txt)) return "LAVANDERIA";
    if (/rouparia|circula/.test(txt)) return "CIRCULAÇÃO";
    if (/gourmet/.test(txt)) return "GOURMET";
    if (/cozinha/.test(txt)) return "COZINHA";
    if (/sala/.test(txt) || /buffet/.test(txt)) return "SALA";
    if (/suite\s*1.*wc|wc.*suite\s*1/.test(txt)) return "WC SUITE 1";
    if (/suite\s*1/.test(txt)) return "SUITE 1";
    if (/suite\s*2.*wc|wc.*suite\s*2/.test(txt)) return "WC SUITE 2";
    if (/suite\s*2/.test(txt)) return "SUITE 2";
    if (/suite\s*master.*wc|wc.*master|suite\s*casal/.test(txt)) return "SUITE MASTER";
    if (/suite\s*master|closet/.test(txt)) return "SUITE MASTER";
    return "";
  };
  const porArquivo = testarTexto(s);
  if (porArquivo) return porArquivo;

  const base = nomeArquivo.replace(/\.[^.]+$/, "").replace(/^\d+[-_\s]*/, "").replace(/[-_\s]*\d+$/, "").trim();
  const ehGenerico = !base || /^(?:img|image|imagem|foto|photo|render|cena|view|print|ia)[-_.\s]*$/i.test(base);
  if (ehGenerico && pastaNome) {
    const leaf = String(pastaNome).split("/").filter(Boolean).pop() || "";
    const leafLow = leaf.toLowerCase();
    const porPasta = testarTexto(leafLow);
    if (porPasta) return porPasta;
    const limpoPasta = leaf.replace(/^\d+[-_\s]*/, "").replace(/[-_]+/g, " ").trim();
    if (limpoPasta && !/pasta raiz|imagens?\s*ia|prints?/i.test(limpoPasta)) {
      return limpoPasta.toUpperCase();
    }
  }
  return (base || "AMBIENTE").toUpperCase();
}

function limparRotuloAmbientePrancha(amb) {
  let s = String(amb || "AMBIENTE").trim();
  if (/planta\s*geral/i.test(s)) return "APARTAMENTO";
  s = s.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  if (/rouparia/i.test(s)) return "CIRCULAÇÃO";
  if (/su[ií]te\s*casal/i.test(s)) return "SUITE MASTER";
  return s.toUpperCase();
}

export function criarSlideCapa(heroSrc = "") {
  const cfg = getApConfig();
  const tema = state.projeto.apresentacao?.tema || cfg;
  const blocos = [];
  if (heroSrc) {
    blocos.push({
      id: uid("bl"), tipo: "imagem", papel: "hero_fundo",
      src: heroSrc, x: 0, y: 0, w: AP_W, h: AP_H,
      opacidade: 0.08, ajuste: "cover", travado: false
    });
  }
  blocos.push(
    { id: uid("bl"), tipo: "decoracao_linhas_diagonais", x: 1180, y: 330, w: 740, h: 665, cor: tema.corDestaque || "#DEBF3C", espessura: 2, espacamento: 40 },
    { id: uid("bl"), tipo: "forma_retangulo", x: 0, y: 995, w: AP_W, h: 85, cor: tema.corDestaque || "#DEBF3C" },
    { id: uid("bl"), tipo: "logo_empresa", variante: "emblema", x: 40, y: 585, w: 365, h: 365, src: cfg.logoSrc },
    { id: uid("bl"), tipo: "texto", texto: cfg.tituloCapa, x: 430, y: 716, w: 960, h: 50, fonte: "Arial", tamanhoPx: 30, peso: 400, espacamentoEm: 0.07, caixaAlta: true, alinhamento: "left", cor: "#FFFFFF" },
    { id: uid("bl"), tipo: "texto", texto: cfg.subtituloCapa, x: 430, y: 774, w: 1120, h: 82, fonte: "Arial", tamanhoPx: 60, peso: 400, espacamentoEm: 0.10, caixaAlta: true, alinhamento: "left", cor: tema.corDestaque || "#DEBF3C" }
  );
  return {
    id: uid("ap_pag"),
    modelo: "capa",
    titulo: "Capa",
    incluirNoPdf: true,
    fundoCor: cfg.corCapaFundo || "#4F4F4F",
    marcaDagua: false,
    blocos
  };
}

export function criarSlideAmbiente(rotulo = "AMBIENTE", imgSrc = "", tituloSlide = "") {
  const cfg = getApConfig();
  const tema = state.projeto.apresentacao?.tema || cfg;
  const labelUp = String(rotulo || "AMBIENTE").trim().toUpperCase();
  const blocos = [
    {
      id: uid("bl"), tipo: "imagem", papel: "render_principal",
      src: imgSrc || "", x: 167, y: 108, w: 1586, h: 864,
      opacidade: 1.0, ajuste: "contain", travado: false
    },
    {
      id: uid("bl"), tipo: "faixa_titulo",
      texto: labelUp, x: 1188, y: 949, w: 732, h: 63,
      corFundo: tema.corDestaque || "#DEBF3C",
      corTexto: tema.corTextoFaixa || "#EDE8E3",
      fonte: "Arial", tamanhoPx: 42, peso: 700, espacamentoEm: 0.06,
      caixaAlta: true, alinhamento: "left", paddingLeft: 20
    }
  ];
  return {
    id: uid("ap_pag"),
    modelo: "ambiente",
    titulo: tituloSlide || labelUp,
    incluirNoPdf: true,
    fundoCor: tema.corFundo || "#545454",
    marcaDagua: true,
    blocos
  };
}

export function criarSlideEncerramento() {
  const cfg = getApConfig();
  const tema = state.projeto.apresentacao?.tema || cfg;
  const blocos = [
    { id: uid("bl"), tipo: "logo_empresa", variante: "emblema", x: 742, y: 142, w: 435, h: 386, src: cfg.logoSrc },
    { id: uid("bl"), tipo: "texto", texto: cfg.subtituloCapa, x: 360, y: 540, w: 1200, h: 78, fonte: "Arial", tamanhoPx: 60, peso: 400, espacamentoEm: 0.10, caixaAlta: true, alinhamento: "center", cor: tema.corDestaque || "#DEBF3C" },
    { id: uid("bl"), tipo: "texto", texto: cfg.agradecimento || "OBRIGADA", x: 320, y: 654, w: 1280, h: 140, fonte: "Arial", tamanhoPx: 118, peso: 700, espacamentoEm: 0.06, caixaAlta: true, alinhamento: "center", cor: tema.corEncerramentoTexto || "#72513A" }
  ];
  if (cfg.instagram) {
    blocos.push({ id: uid("bl"), tipo: "texto", texto: cfg.instagram, x: 360, y: 836, w: 1200, h: 56, fonte: "Arial", tamanhoPx: 40, peso: 500, espacamentoEm: 0.13, caixaAlta: false, alinhamento: "center", cor: tema.corEncerramentoTexto || "#72513A" });
  }
  if (cfg.telefone) {
    blocos.push({ id: uid("bl"), tipo: "texto", texto: cfg.telefone, x: 360, y: 922, w: 1200, h: 56, fonte: "Arial", tamanhoPx: 40, peso: 500, espacamentoEm: 0.13, caixaAlta: false, alinhamento: "center", cor: tema.corEncerramentoTexto || "#72513A" });
  }
  return {
    id: uid("ap_pag"),
    modelo: "encerramento",
    titulo: "Encerramento",
    incluirNoPdf: true,
    fundoCor: cfg.corEncerramentoFundo || "#FFFFFF",
    marcaDagua: false,
    blocos
  };
}

export function ensureApresentacaoStructure() {
  const proj = state.projeto;
  const cfg = getApConfig();
  if (!proj.apresentacao) {
    const pranchas = proj.pranchas || [];
    // Pega hero da Sala (ou primeiro print)
    const salaPrancha = pranchas.find(p => /sala/i.test(p.ambiente || "") && p.fundo?.src);
    const anyPrancha = pranchas.find(p => p.fundo?.src);
    const heroSrc = salaPrancha?.fundo?.src || anyPrancha?.fundo?.src || "";

    const paginas = [criarSlideCapa(heroSrc)];
    const vistos = new Set();
    for (const p of pranchas) {
      const src = p.fundo?.src;
      if (!src || vistos.has(src)) continue;
      vistos.add(src);
      const rot = limparRotuloAmbientePrancha(p.carimbo?.ambiente || p.ambiente || "AMBIENTE");
      paginas.push(criarSlideAmbiente(rot, src, p.titulo || rot));
    }
    if (paginas.length === 1) {
      paginas.push(criarSlideAmbiente("SALA", "", "Sala"));
    }
    paginas.push(criarSlideEncerramento());

    proj.apresentacao = {
      formato: { larguraPx: AP_W, alturaPx: AP_H, proporcao: "16:9" },
      tema: {
        corFundo: cfg.corFundo,
        corDestaque: cfg.corDestaque,
        corTextoFaixa: cfg.corTextoFaixa,
        corEncerramentoFundo: cfg.corEncerramentoFundo,
        corEncerramentoTexto: cfg.corEncerramentoTexto,
        marcaDaguaAtiva: true,
        marcaDaguaTexto: cfg.marcaDaguaTexto,
        marcaDaguaOpacidade: cfg.marcaDaguaOpacidade
      },
      paginas
    };
  }
  const ap = proj.apresentacao;
  if (!ap.tema) ap.tema = { corFundo: cfg.corFundo, corDestaque: cfg.corDestaque, corTextoFaixa: cfg.corTextoFaixa, marcaDaguaAtiva: true, marcaDaguaTexto: cfg.marcaDaguaTexto, marcaDaguaOpacidade: cfg.marcaDaguaOpacidade };
  if (!Array.isArray(ap.paginas)) ap.paginas = [criarSlideCapa(), criarSlideEncerramento()];
  // Atualiza em memória a Capa antiga (logo pequena) para o enquadramento original do Canva, sem sujar o projeto
  for (const pg of ap.paginas) {
    if (pg?.modelo !== "capa" || !Array.isArray(pg.blocos)) continue;
    for (const bl of pg.blocos) {
      if (bl.tipo === "logo_empresa" && bl.x === 86 && bl.y === 655 && bl.w === 300 && bl.h === 260) {
        bl.x = 40; bl.y = 585; bl.w = 365; bl.h = 365;
      } else if (bl.tipo === "texto" && bl.x === 420 && bl.y === 726 && bl.tamanhoPx === 30) {
        bl.x = 430; bl.y = 716;
      } else if (bl.tipo === "texto" && bl.x === 420 && bl.y === 780 && bl.tamanhoPx === 60) {
        bl.x = 430; bl.y = 774;
      }
    }
  }
  if (activeSlideIdx >= ap.paginas.length) activeSlideIdx = Math.max(0, ap.paginas.length - 1);
}

function getActiveSlide() {
  ensureApresentacaoStructure();
  return state.projeto.apresentacao.paginas[activeSlideIdx] || null;
}

function getSelectedBlock(slide) {
  if (!slide || !selectedBlockId) return null;
  return (slide.blocos || []).find(b => b.id === selectedBlockId) || null;
}

function clipDiagonals(bx, by, bw, bh, step = 40) {
  const x0 = bx, y0 = by, x1 = bx + bw, y1 = by + bh;
  const cMin = Math.max(x0 + y0 + step * 0.5, x1 + y0);
  const cMax = x1 + y1 - step * 0.5;
  const segs = [];
  for (let c = cMin; c <= cMax; c += step) {
    const pts = [];
    let yy = c - x0;
    if (yy >= y0 && yy <= y1) pts.push([x0, yy]);
    yy = c - x1;
    if (yy >= y0 && yy <= y1) pts.push([x1, yy]);
    let xx = c - y0;
    if (xx > x0 && xx < x1) pts.push([xx, y0]);
    xx = c - y1;
    if (xx > x0 && xx < x1) pts.push([xx, y1]);
    if (pts.length >= 2) {
      const a = pts[0];
      const b = pts.slice(1).find(p => Math.hypot(p[0] - a[0], p[1] - a[1]) > 1);
      if (b) segs.push([a[0], a[1], b[0], b[1]]);
    }
  }
  return segs;
}

function clientToApSvg(svg, evt) {
  const pt = svg.createSVGPoint();
  pt.x = evt.clientX;
  pt.y = evt.clientY;
  const res = pt.matrixTransform(svg.getScreenCTM().inverse());
  return { x: res.x, y: res.y };
}

function openInlineBlockEditor(svg, slide, bl) {
  const ed = document.getElementById("inline-editor");
  if (!ed) return;
  const pt = svg.createSVGPoint();
  pt.x = bl.x + bl.w / 2;
  pt.y = bl.y + bl.h / 2;
  const scr = pt.matrixTransform(svg.getScreenCTM());

  ed.innerHTML = "";
  const isFaixa = bl.tipo === "faixa_titulo";
  const inp = document.createElement(isFaixa ? "input" : "textarea");
  inp.value = bl.texto || "";
  if (isFaixa) inp.type = "text";
  else inp.style.minHeight = "56px";

  const wPx = isFaixa ? 240 : 260;
  ed.style.width = `${wPx}px`;
  ed.style.left = `${Math.max(12, Math.min(window.innerWidth - wPx - 16, scr.x - wPx / 2))}px`;
  ed.style.top = `${Math.max(12, Math.min(window.innerHeight - 80, scr.y - 22))}px`;
  ed.style.display = "block";
  ed.appendChild(inp);
  inp.focus();
  inp.select();

  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    const val = inp.value.trim();
    if (val !== "") {
      bl.texto = bl.caixaAlta ? val.toUpperCase() : val;
      if (isFaixa) slide.titulo = val.toUpperCase();
      touchAp();
      renderStageAp();
      renderSlidesList();
      renderBlockProps();
    }
    ed.style.display = "none";
  };
  const cancel = () => {
    if (done) return;
    done = true;
    ed.style.display = "none";
  };
  inp.addEventListener("blur", commit);
  inp.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") { ev.preventDefault(); cancel(); }
    if (ev.key === "Enter" && (isFaixa || !ev.shiftKey)) { ev.preventDefault(); commit(); }
  });
}

// =============================================================================
// Renderização do Palco SVG 16:9 (1920x1080)
// =============================================================================

function renderSlideIntoSvg(svg, slide, { interactive = true, idPrefix = "" } = {}) {
  if (!svg) return;
  svg.innerHTML = "";
  const ap = state.projeto.apresentacao;
  const tema = ap?.tema || {};

  if (!slide) return;

  // Defs: pattern de marca d'água diagonal e clips de imagem
  const defs = elSvg("defs");
  const wmPatId = `${idPrefix}ap-wm-pattern`;
  const useCanvaDfBg = deveUsarFundoCanvaDf(slide, tema);
  if (!useCanvaDfBg && slide.marcaDagua && tema.marcaDaguaAtiva !== false) {
    const wmTxt = String(tema.marcaDaguaTexto || "DF Móveis Planejados");
    const wmOp = Number(tema.marcaDaguaOpacidade ?? 0.14);
    const pat = elSvg("pattern", {
      id: wmPatId,
      width: 390,
      height: 155,
      patternUnits: "userSpaceOnUse",
      patternTransform: "rotate(-45)"
    });
    const t1 = elSvg("text", {
      x: 16, y: 58,
      fill: "#FFFFFF",
      opacity: wmOp,
      "font-family": 'Georgia, "Times New Roman", serif',
      "font-size": 28,
      "font-weight": 400
    });
    t1.textContent = wmTxt;
    const t2 = elSvg("text", {
      x: 210, y: 135,
      fill: "#FFFFFF",
      opacity: wmOp,
      "font-family": 'Georgia, "Times New Roman", serif',
      "font-size": 28,
      "font-weight": 400
    });
    t2.textContent = wmTxt;
    pat.appendChild(t1);
    pat.appendChild(t2);
    defs.appendChild(pat);
  }
  svg.appendChild(defs);

  // Fundo do slide
  svg.appendChild(elSvg("rect", {
    x: 0, y: 0, width: AP_W, height: AP_H,
    fill: slide.fundoCor || tema.corFundo || "#545454"
  }));

  if (useCanvaDfBg) {
    svg.appendChild(elSvg("image", {
      href: CANVA_DF_BG_URL,
      x: 0, y: 0, width: AP_W, height: AP_H,
      preserveAspectRatio: "xMidYMid slice",
      "pointer-events": "none"
    }));
  } else if (slide.marcaDagua && tema.marcaDaguaAtiva !== false) {
    svg.appendChild(elSvg("rect", {
      x: 0, y: 0, width: AP_W, height: AP_H,
      fill: `url(#${wmPatId})`,
      "pointer-events": "none"
    }));
  }

  // Blocos editáveis
  (slide.blocos || []).forEach((bl) => {
    const grp = elSvg("g", {
      "data-block-id": bl.id,
      "pointer-events": interactive ? "all" : "none",
      style: interactive ? (bl.travado ? "cursor:default;" : "cursor:move;") : ""
    });

    if (bl.tipo === "imagem") {
      if (bl.src) {
        const cpId = `${idPrefix}clip_${bl.id}`;
        const cp = elSvg("clipPath", { id: cpId });
        cp.appendChild(elSvg("rect", { x: bl.x, y: bl.y, width: bl.w, height: bl.h }));
        defs.appendChild(cp);
        const im = elSvg("image", {
          href: resolveImgUrl(bl.src, "display"),
          x: bl.x, y: bl.y, width: bl.w, height: bl.h,
          opacity: bl.opacidade ?? 1,
          "clip-path": `url(#${cpId})`,
          preserveAspectRatio: bl.ajuste === "cover" ? "xMidYMid slice" : "xMidYMid meet"
        });
        grp.appendChild(im);
      } else {
        grp.appendChild(elSvg("rect", {
          x: bl.x, y: bl.y, width: bl.w, height: bl.h,
          fill: "rgba(255,255,255,0.06)",
          stroke: "rgba(255,255,255,0.28)",
          "stroke-width": 4,
          "stroke-dasharray": "16 12"
        }));
        const ph = elSvg("text", {
          x: bl.x + bl.w / 2, y: bl.y + bl.h / 2,
          "text-anchor": "middle", fill: "#CBD5E1",
          "font-family": "Arial, sans-serif", "font-size": 34
        });
        ph.textContent = "Selecione uma imagem de ambiente";
        grp.appendChild(ph);
      }
    } else if (bl.tipo === "forma_retangulo") {
      grp.appendChild(elSvg("rect", {
        x: bl.x, y: bl.y, width: bl.w, height: bl.h,
        fill: bl.cor || "#DEBF3C",
        rx: bl.radius || 0
      }));
    } else if (bl.tipo === "decoracao_linhas_diagonais") {
      // Área transparente para clique fácil
      grp.appendChild(elSvg("rect", { x: bl.x, y: bl.y, width: bl.w, height: bl.h, fill: "transparent" }));
      const segs = clipDiagonals(bl.x, bl.y, bl.w, bl.h, bl.espacamento || 40);
      segs.forEach(([x0, y0, x1, y1]) => {
        grp.appendChild(elSvg("line", {
          x1: x0, y1: y0, x2: x1, y2: y1,
          stroke: bl.cor || "#DEBF3C",
          "stroke-width": bl.espessura || 2
        }));
      });
    } else if (bl.tipo === "logo_empresa") {
      const logoSrc = bl.src || getApConfig().logoSrc;
      const modeLogo = bl.variante === "emblema" ? "logo_emblema" : "logo_clean";
      if (logoSrc) {
        const resolvedHref = resolveLogoProcessedUrl(logoSrc, modeLogo, () => {
          renderStageAp();
          const fsSvg = document.getElementById("ap-fs-svg");
          if (fsSvg && slide) renderSlideIntoSvg(fsSvg, slide, { interactive: false, idPrefix: "fs_" });
        });
        if (resolvedHref) {
          grp.appendChild(elSvg("image", {
            href: resolvedHref,
            x: bl.x, y: bl.y, width: bl.w, height: bl.h,
            preserveAspectRatio: "xMidYMid meet"
          }));
        }
      }
    } else if (bl.tipo === "faixa_titulo") {
      grp.appendChild(elSvg("rect", {
        x: bl.x, y: bl.y, width: bl.w, height: bl.h,
        fill: bl.corFundo || "#DEBF3C"
      }));
      const txt = bl.caixaAlta !== false ? String(bl.texto || "").toUpperCase() : String(bl.texto || "");
      const fs = Number(bl.tamanhoPx || 42);
      const padL = Number(bl.paddingLeft ?? 20);
      const align = bl.alinhamento || "left";
      let tx = bl.x + padL;
      let anchor = "start";
      if (align === "center") { tx = bl.x + bl.w / 2; anchor = "middle"; }
      else if (align === "right") { tx = bl.x + bl.w - padL; anchor = "end"; }
      const t = elSvg("text", {
        x: tx,
        y: bl.y + bl.h / 2 + fs * 0.35,
        "text-anchor": anchor,
        fill: bl.corTexto || "#EDE8E3",
        "font-family": `${bl.fonte || "Arial"}, sans-serif`,
        "font-size": fs,
        "font-weight": bl.peso || 700,
        "letter-spacing": `${bl.espacamentoEm ?? 0.06}em`
      });
      t.textContent = txt;
      grp.appendChild(t);
    } else if (bl.tipo === "texto") {
      // Fundo invisível para arraste confortável
      grp.appendChild(elSvg("rect", { x: bl.x, y: bl.y, width: bl.w, height: bl.h, fill: "transparent" }));
      const txt = bl.caixaAlta ? String(bl.texto || "").toUpperCase() : String(bl.texto || "");
      const fs = Number(bl.tamanhoPx || 32);
      const align = bl.alinhamento || "left";
      let tx = bl.x;
      let anchor = "start";
      if (align === "center") { tx = bl.x + bl.w / 2; anchor = "middle"; }
      else if (align === "right") { tx = bl.x + bl.w; anchor = "end"; }
      const t = elSvg("text", {
        x: tx,
        y: bl.y + fs,
        "text-anchor": anchor,
        fill: bl.cor || "#FFFFFF",
        "font-family": `${bl.fonte || "Arial"}, sans-serif`,
        "font-size": fs,
        "font-weight": bl.peso || 400,
        "letter-spacing": `${bl.espacamentoEm ?? 0}em`
      });
      (txt.split(/\r?\n/)).forEach((ln, idx) => {
        const sp = elSvg("tspan", { x: tx, dy: idx === 0 ? 0 : fs * 1.24 });
        sp.textContent = ln || " ";
        t.appendChild(sp);
      });
      grp.appendChild(t);
    }

    svg.appendChild(grp);
  });

  // Caixa de seleção e alças de redimensionamento
  if (interactive) {
    const sel = getSelectedBlock(slide);
    if (sel) {
      svg.appendChild(elSvg("rect", {
        x: sel.x, y: sel.y, width: sel.w, height: sel.h,
        fill: "none",
        stroke: "#3B82F6",
        "stroke-width": 4,
        "stroke-dasharray": "12 8",
        "pointer-events": "none"
      }));
      if (!sel.travado) {
        const corners = [
          ["nw", sel.x, sel.y],
          ["ne", sel.x + sel.w, sel.y],
          ["se", sel.x + sel.w, sel.y + sel.h],
          ["sw", sel.x, sel.y + sel.h]
        ];
        corners.forEach(([dir, cx, cy]) => {
          const hDot = elSvg("rect", {
            "data-resize-dir": dir,
            x: cx - 12, y: cy - 12, width: 24, height: 24, rx: 5,
            fill: "#FFFFFF", stroke: "#B00A28", "stroke-width": 4,
            style: `cursor:${dir}-resize;`
          });
          svg.appendChild(hDot);
        });
      }
    }
  }
}

function renderStageAp() {
  const svg = document.getElementById("ap-stage-svg");
  if (!svg) return;
  renderSlideIntoSvg(svg, getActiveSlide(), { interactive: true, idPrefix: "" });
}

function abrirTelaCheiaApresentacao() {
  ensureApresentacaoStructure();
  const allPags = state.projeto.apresentacao?.paginas || [];
  const slides = allPags.filter(p => p.incluirNoPdf !== false);
  if (!slides.length) {
    emit("toast", { msg: "Marque pelo menos 1 slide para visualizar.", type: "warn" });
    return;
  }

  // Remover overlay anterior caso exista
  document.getElementById("ap-fs-overlay")?.remove();

  const curActive = getActiveSlide();
  let curPos = Math.max(0, slides.indexOf(curActive));

  const overlay = document.createElement("div");
  overlay.id = "ap-fs-overlay";
  overlay.className = "ap-fs-overlay";
  overlay.tabIndex = -1;
  overlay.innerHTML = `
    <div class="ap-fs-stage">
      <svg id="ap-fs-svg" class="ap-fs-svg" viewBox="0 0 1920 1080" xmlns="http://www.w3.org/2000/svg"></svg>
    </div>
    <button type="button" class="ap-fs-nav ap-fs-prev" id="ap-fs-prev" title="Slide anterior (←)" aria-label="Slide anterior">&#8249;</button>
    <button type="button" class="ap-fs-nav ap-fs-next" id="ap-fs-next" title="Próximo slide (→)" aria-label="Próximo slide">&#8250;</button>
    <div class="ap-fs-hud">
      <span class="ap-fs-info" id="ap-fs-info">1 / ${slides.length}</span>
      <span class="ap-fs-sep"></span>
      <button type="button" class="ap-fs-btn" id="ap-fs-native-btn" title="Alternar tela cheia do navegador">${iconSvg("maximize")}<span>Tela cheia</span></button>
      <button type="button" class="ap-fs-btn ap-fs-close" id="ap-fs-close-btn" title="Fechar (Esc)">${iconSvg("x")}<span>Fechar (Esc)</span></button>
    </div>
  `;
  document.body.appendChild(overlay);

  const fsSvg = overlay.querySelector("#ap-fs-svg");
  const infoEl = overlay.querySelector("#ap-fs-info");
  const prevBtn = overlay.querySelector("#ap-fs-prev");
  const nextBtn = overlay.querySelector("#ap-fs-next");
  const nativeBtn = overlay.querySelector("#ap-fs-native-btn");
  const closeBtn = overlay.querySelector("#ap-fs-close-btn");

  const renderCurrent = () => {
    const sl = slides[curPos];
    renderSlideIntoSvg(fsSvg, sl, { interactive: false, idPrefix: "fs_" });
    const titulo = String(sl?.titulo || "").trim();
    infoEl.textContent = titulo ? `${curPos + 1} / ${slides.length} • ${titulo}` : `${curPos + 1} / ${slides.length}`;
    prevBtn.disabled = curPos <= 0;
    nextBtn.disabled = curPos >= slides.length - 1;
    const realIdx = allPags.indexOf(sl);
    if (realIdx >= 0) activeSlideIdx = realIdx;
  };

  const go = (delta) => {
    const next = Math.max(0, Math.min(slides.length - 1, curPos + delta));
    if (next === curPos) return;
    curPos = next;
    renderCurrent();
  };

  const syncNativeBtn = () => {
    const isNative = document.fullscreenElement === overlay;
    nativeBtn.innerHTML = isNative
      ? `${iconSvg("minimize")}<span>Sair da tela cheia</span>`
      : `${iconSvg("maximize")}<span>Tela cheia</span>`;
  };

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("keydown", onKey, true);
    document.removeEventListener("fullscreenchange", syncNativeBtn);
    if (document.fullscreenElement === overlay) {
      document.exitFullscreen?.().catch(() => {});
    }
    overlay.remove();
    selectedBlockId = null;
    renderSlidesList();
    renderStageAp();
    renderBlockProps();
    syncSlideToolbarInputs();
  };

  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      go(1);
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "PageUp") {
      e.preventDefault();
      e.stopPropagation();
      go(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      curPos = 0;
      renderCurrent();
    } else if (e.key === "End") {
      e.preventDefault();
      curPos = slides.length - 1;
      renderCurrent();
    }
  };

  prevBtn.addEventListener("click", () => go(-1));
  nextBtn.addEventListener("click", () => go(1));
  closeBtn.addEventListener("click", close);
  nativeBtn.addEventListener("click", () => {
    if (document.fullscreenElement === overlay) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      overlay.requestFullscreen?.().catch(() => {});
    }
  });

  // Suporte a toque (swipe) no celular/tablet
  let touchX = null;
  overlay.addEventListener("touchstart", (e) => {
    if (e.touches.length === 1) touchX = e.touches[0].clientX;
  }, { passive: true });
  overlay.addEventListener("touchend", (e) => {
    if (touchX === null || !e.changedTouches.length) return;
    const dx = e.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) >= 45) go(dx < 0 ? 1 : -1);
  }, { passive: true });

  window.addEventListener("keydown", onKey, true);
  document.addEventListener("fullscreenchange", syncNativeBtn);
  renderCurrent();
  overlay.focus();
  overlay.requestFullscreen?.().catch(() => {});
  syncNativeBtn();
}

// =============================================================================
// Lista de Slides + Propriedades
// =============================================================================

function renderSlidesList() {
  const box = document.getElementById("ap-slides-list");
  const cntEl = document.getElementById("ap-slides-count");
  if (!box) return;
  const paginas = state.projeto.apresentacao?.paginas || [];
  const marcados = paginas.filter(p => p.incluirNoPdf !== false).length;
  if (cntEl) cntEl.textContent = `${marcados} / ${paginas.length} no PDF/PPTX`;

  box.innerHTML = paginas.map((p, idx) => {
    const active = idx === activeSlideIdx;
    const chk = p.incluirNoPdf !== false;
    const imgBl = getMainImageBlock(p);
    const isErr = slideTemErroOuVazio(p);
    const modelLbl = p.modelo === "capa" ? "Capa" : (p.modelo === "encerramento" ? "Encerramento" : "Ambiente");
    const pillCls = isErr ? "pill-err" : (p.modelo === "capa" ? "pill-ok" : (p.modelo === "encerramento" ? "pill-warn" : ""));
    const pillTxt = isErr ? "Erro" : modelLbl;
    const thumbHtml = isErr
      ? `<div class="ap-slide-err-box"><span>Foto com erro</span></div>`
      : (imgBl?.src
        ? `<img src="${escapeHtml(resolveThumbUrl(imgBl.src))}" data-src="${escapeHtml(imgBl.src)}" loading="lazy" alt="">`
        : `<span class="ap-slide-placeholder">${escapeHtml(p.titulo || modelLbl)}</span>`);
    return `
      <div class="ap-slide-card ${active ? "active" : ""} ${chk ? "" : "unchecked"} ${isErr ? "has-error" : ""}" data-idx="${idx}">
        <div class="ap-slide-top">
          <input type="checkbox" class="ap-slide-chk" data-idx="${idx}" ${chk ? "checked" : ""} title="Incluir este slide na exportação">
          <span class="thumb-num">${String(idx + 1).padStart(2, "0")}</span>
          <span class="thumb-title">${escapeHtml(p.titulo || modelLbl)}</span>
          <span class="pill-tag ${pillCls}">${pillTxt}</span>
        </div>
        <div class="ap-slide-thumb" style="background:${escapeHtml(p.fundoCor || "#545454")};">
          ${thumbHtml}
        </div>
        <div class="ap-slide-actions">
          ${p.modelo === "ambiente" ? `<button type="button" class="btn-outline btn-xs ap-swap-slide" data-idx="${idx}" title="Trocar foto deste slide">${iconSvg("image")}</button>` : ""}
          <button type="button" class="btn-outline btn-xs ap-mv-up" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="Subir">${iconSvg("arrowUp")}</button>
          <button type="button" class="btn-outline btn-xs ap-mv-dn" data-idx="${idx}" ${idx === paginas.length - 1 ? "disabled" : ""} title="Descer">${iconSvg("arrowDown")}</button>
          <button type="button" class="btn-outline btn-xs ap-dup-slide" data-idx="${idx}" title="Duplicar slide">${iconSvg("copy")}</button>
          <button type="button" class="btn-danger-outline btn-xs ap-del-slide" data-idx="${idx}" ${paginas.length <= 1 ? "disabled" : ""} title="Excluir slide">${iconSvg("trash")}</button>
        </div>
      </div>`;
  }).join("");

  box.querySelectorAll(".ap-slide-thumb img").forEach(im => {
    im.addEventListener("error", () => {
      const badSrc = im.dataset.src || "";
      if (badSrc) _brokenImgSrcs.add(badSrc);
      const card = im.closest(".ap-slide-card");
      if (card) card.classList.add("has-error");
      const pill = card?.querySelector(".pill-tag");
      if (pill) { pill.className = "pill-tag pill-err"; pill.textContent = "Erro"; }
      const thumb = im.parentElement;
      if (thumb) thumb.innerHTML = `<div class="ap-slide-err-box"><span>Foto com erro</span></div>`;
      renderBulkCleanupBar();
    }, { once: true });
  });

  box.querySelectorAll(".ap-swap-slide").forEach(b => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const i = Number(b.dataset.idx);
      selecionarSlideApresentacao(i, { scrollThumb: false });
      const slide = state.projeto.apresentacao?.paginas?.[i];
      const imgBl = getMainImageBlock(slide);
      if (imgBl) selectedBlockId = imgBl.id;
      document.getElementById("file-ap-swap")?.click();
    });
  });

  renderBulkCleanupBar();

  box.querySelectorAll(".ap-slide-card").forEach(card => {
    card.addEventListener("click", (e) => {
      if (e.target && e.target.closest("input, button")) return;
      selecionarSlideApresentacao(Number(card.dataset.idx), { scrollThumb: false });
    });
  });
  box.querySelectorAll(".ap-slide-chk").forEach(chk => {
    chk.addEventListener("click", e => e.stopPropagation());
    chk.addEventListener("change", () => {
      const i = Number(chk.dataset.idx);
      paginas[i].incluirNoPdf = chk.checked;
      touchAp();
      renderSlidesList();
    });
  });
  box.querySelectorAll(".ap-mv-up").forEach(b => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const i = Number(b.dataset.idx);
    if (i > 0) {
      [paginas[i - 1], paginas[i]] = [paginas[i], paginas[i - 1]];
      if (activeSlideIdx === i) activeSlideIdx = i - 1;
      else if (activeSlideIdx === i - 1) activeSlideIdx = i;
      touchAp(); renderSlidesList();
    }
  }));
  box.querySelectorAll(".ap-mv-dn").forEach(b => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const i = Number(b.dataset.idx);
    if (i < paginas.length - 1) {
      [paginas[i + 1], paginas[i]] = [paginas[i], paginas[i + 1]];
      if (activeSlideIdx === i) activeSlideIdx = i + 1;
      else if (activeSlideIdx === i + 1) activeSlideIdx = i;
      touchAp(); renderSlidesList();
    }
  }));
  box.querySelectorAll(".ap-dup-slide").forEach(b => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const i = Number(b.dataset.idx);
    const clone = JSON.parse(JSON.stringify(paginas[i]));
    clone.id = uid("ap_pag");
    clone.titulo = `${clone.titulo || "Slide"} (cópia)`;
    (clone.blocos || []).forEach(bl => { bl.id = uid("bl"); });
    paginas.splice(i + 1, 0, clone);
    activeSlideIdx = i + 1;
    selectedBlockId = null;
    touchAp(); renderSlidesList(); renderStageAp(); renderBlockProps(); syncSlideToolbarInputs();
  }));
  box.querySelectorAll(".ap-del-slide").forEach(b => b.addEventListener("click", (e) => {
    e.stopPropagation();
    if (paginas.length <= 1) return;
    const i = Number(b.dataset.idx);
    paginas.splice(i, 1);
    if (activeSlideIdx >= paginas.length) activeSlideIdx = paginas.length - 1;
    selectedBlockId = null;
    touchAp(); renderSlidesList(); renderStageAp(); renderBlockProps(); syncSlideToolbarInputs();
  }));
}

function syncSlideToolbarInputs() {
  const slide = getActiveSlide();
  if (!slide) return;
  const inpBg = document.getElementById("ap-slide-bg");
  const chkWm = document.getElementById("ap-slide-wm");
  const inpTitle = document.getElementById("ap-slide-title");
  if (inpBg) inpBg.value = slide.fundoCor || "#545454";
  if (chkWm) chkWm.checked = Boolean(slide.marcaDagua);
  if (inpTitle) inpTitle.value = slide.titulo || "";
}

function renderBlockProps() {
  const box = document.getElementById("ap-block-props");
  if (!box) return;
  const slide = getActiveSlide();
  const bl = getSelectedBlock(slide);
  if (!bl) {
    box.innerHTML = `<div class="empty-state">${iconSvg("pointer")}<span>Clique em qualquer bloco (imagem, faixa dourada ou texto) no slide para editar ou dê duplo clique para digitar.</span></div>`;
    return;
  }

  let specificHtml = "";
  if (bl.tipo === "texto" || bl.tipo === "faixa_titulo") {
    const isFaixa = bl.tipo === "faixa_titulo";
    specificHtml = `
      <label class="fld">
        <span>${isFaixa ? "Texto da faixa de ambiente" : "Texto"}</span>
        <textarea id="ap-bl-texto" style="min-height:52px;">${escapeHtml(bl.texto || "")}</textarea>
      </label>
      <div class="doc-grid-3">
        <label class="fld">
          <span>Fonte</span>
          <select id="ap-bl-fonte">${FONT_CHOICES.map(f => `<option value="${f}" ${(bl.fonte || "Arial") === f ? "selected" : ""}>${f}</option>`).join("")}</select>
        </label>
        <label class="fld">
          <span>Tamanho (px)</span>
          <input type="number" id="ap-bl-fs" min="12" max="180" value="${Number(bl.tamanhoPx || 36)}">
        </label>
        <label class="fld">
          <span>Alinhamento</span>
          <select id="ap-bl-align">
            <option value="left" ${(bl.alinhamento || "left") === "left" ? "selected" : ""}>Esquerda</option>
            <option value="center" ${bl.alinhamento === "center" ? "selected" : ""}>Centro</option>
            <option value="right" ${bl.alinhamento === "right" ? "selected" : ""}>Direita</option>
          </select>
        </label>
      </div>
      <div class="doc-grid-3">
        <label class="fld">
          <span>Cor do texto</span>
          <input type="color" id="ap-bl-cor-txt" value="${escapeHtml((isFaixa ? bl.corTexto : bl.cor) || "#FFFFFF")}" style="height:32px;padding:2px;">
        </label>
        ${isFaixa ? `
          <label class="fld">
            <span>Cor da faixa</span>
            <input type="color" id="ap-bl-cor-bg" value="${escapeHtml(bl.corFundo || "#DEBF3C")}" style="height:32px;padding:2px;">
          </label>
        ` : `
          <label class="fld">
            <span>Espaçamento letras</span>
            <input type="number" step="0.01" min="0" max="0.5" id="ap-bl-sp" value="${Number(bl.espacamentoEm ?? 0)}">
          </label>
        `}
        <div style="display:flex;flex-direction:column;gap:6px;justify-content:flex-end;padding-bottom:4px;">
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
            <input type="checkbox" id="ap-bl-bold" ${Number(bl.peso || 400) >= 600 ? "checked" : ""}> Negrito
          </label>
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
            <input type="checkbox" id="ap-bl-upper" ${bl.caixaAlta ? "checked" : ""}> Caixa alta
          </label>
        </div>
      </div>`;
  } else if (bl.tipo === "imagem") {
    specificHtml = `
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <button type="button" class="btn-outline btn-sm" id="ap-bl-swap-img">${iconSvg("image")}<span>Trocar Imagem</span></button>
        <select id="ap-bl-ajuste" style="width:auto;flex:1;">
          <option value="contain" ${(bl.ajuste || "contain") === "contain" ? "selected" : ""}>Ajustar inteira (Contain)</option>
          <option value="cover" ${bl.ajuste === "cover" ? "selected" : ""}>Preencher quadro (Cover)</option>
        </select>
      </div>
      <label class="fld">
        <span>Opacidade (${Math.round((bl.opacidade ?? 1) * 100)}%)</span>
        <input type="range" id="ap-bl-op" min="5" max="100" value="${Math.round((bl.opacidade ?? 1) * 100)}">
      </label>`;
  } else if (bl.tipo === "forma_retangulo" || bl.tipo === "decoracao_linhas_diagonais") {
    specificHtml = `
      <div class="doc-grid-2">
        <label class="fld">
          <span>Cor</span>
          <input type="color" id="ap-bl-cor" value="${escapeHtml(bl.cor || "#DEBF3C")}" style="height:32px;padding:2px;">
        </label>
        ${bl.tipo === "decoracao_linhas_diagonais" ? `
          <label class="fld"><span>Espaçamento (px)</span><input type="number" id="ap-bl-step" min="15" max="120" value="${Number(bl.espacamento || 40)}"></label>
        ` : ""}
      </div>`;
  } else if (bl.tipo === "logo_empresa") {
    const varAtual = bl.variante === "emblema" ? "emblema" : "completa";
    specificHtml = `
      <label class="fld">
        <span>Modo de exibição da logo</span>
        <select id="ap-bl-logo-var">
          <option value="emblema" ${varAtual === "emblema" ? "selected" : ""}>Só Emblema (recomendado)</option>
          <option value="completa" ${varAtual === "completa" ? "selected" : ""}>Logo Completa (fundo transparente)</option>
        </select>
      </label>
      <div class="doc-alert ok">Fundo cinza removido automaticamente e bordas ajustadas para a logo ficar grande e nítida.</div>`;
  }

  box.innerHTML = `
    ${specificHtml}
    <div class="doc-grid-4">
      <label class="fld"><span>X</span><input type="number" id="ap-bl-x" value="${Math.round(bl.x)}"></label>
      <label class="fld"><span>Y</span><input type="number" id="ap-bl-y" value="${Math.round(bl.y)}"></label>
      <label class="fld"><span>Largura</span><input type="number" id="ap-bl-w" min="10" value="${Math.round(bl.w)}"></label>
      <label class="fld"><span>Altura</span><input type="number" id="ap-bl-h" min="10" value="${Math.round(bl.h)}"></label>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;">
      <button type="button" class="btn-outline btn-xs" id="ap-bl-front">Trazer p/ frente</button>
      <button type="button" class="btn-outline btn-xs" id="ap-bl-back">Enviar p/ trás</button>
      <button type="button" class="btn-outline btn-xs" id="ap-bl-lock">${iconSvg(bl.travado ? "lock" : "unlock")}<span>${bl.travado ? "Destravar" : "Travar"}</span></button>
      <button type="button" class="btn-danger-outline btn-xs" id="ap-bl-del" style="margin-left:auto;">${iconSvg("trash")}<span>Excluir bloco</span></button>
    </div>`;

  const syncAll = () => { touchAp(); renderStageAp(); renderSlidesList(); };

  document.getElementById("ap-bl-texto")?.addEventListener("input", e => {
    bl.texto = e.target.value;
    if (bl.tipo === "faixa_titulo") slide.titulo = e.target.value.toUpperCase();
    syncAll();
  });
  document.getElementById("ap-bl-fonte")?.addEventListener("change", e => { bl.fonte = e.target.value; syncAll(); });
  document.getElementById("ap-bl-fs")?.addEventListener("input", e => { bl.tamanhoPx = Math.max(10, Number(e.target.value) || 32); syncAll(); });
  document.getElementById("ap-bl-align")?.addEventListener("change", e => { bl.alinhamento = e.target.value; syncAll(); });
  document.getElementById("ap-bl-cor-txt")?.addEventListener("input", e => {
    if (bl.tipo === "faixa_titulo") bl.corTexto = e.target.value;
    else bl.cor = e.target.value;
    syncAll();
  });
  document.getElementById("ap-bl-cor-bg")?.addEventListener("input", e => { bl.corFundo = e.target.value; syncAll(); });
  document.getElementById("ap-bl-sp")?.addEventListener("input", e => { bl.espacamentoEm = Number(e.target.value) || 0; syncAll(); });
  document.getElementById("ap-bl-bold")?.addEventListener("change", e => { bl.peso = e.target.checked ? 700 : 400; syncAll(); });
  document.getElementById("ap-bl-upper")?.addEventListener("change", e => { bl.caixaAlta = e.target.checked; syncAll(); });
  document.getElementById("ap-bl-swap-img")?.addEventListener("click", () => document.getElementById("file-ap-swap")?.click());
  document.getElementById("ap-bl-ajuste")?.addEventListener("change", e => { bl.ajuste = e.target.value; syncAll(); });
  document.getElementById("ap-bl-op")?.addEventListener("input", e => {
    bl.opacidade = Number(e.target.value) / 100;
    syncAll();
    const lbl = e.target.closest("label")?.querySelector("span");
    if (lbl) lbl.textContent = `Opacidade (${Math.round(bl.opacidade * 100)}%)`;
  });
  document.getElementById("ap-bl-cor")?.addEventListener("input", e => { bl.cor = e.target.value; syncAll(); });
  document.getElementById("ap-bl-step")?.addEventListener("input", e => { bl.espacamento = Math.max(15, Number(e.target.value) || 40); syncAll(); });
  document.getElementById("ap-bl-logo-var")?.addEventListener("change", e => { bl.variante = e.target.value; syncAll(); });

  document.getElementById("ap-bl-x")?.addEventListener("input", e => { bl.x = Number(e.target.value) || 0; syncAll(); });
  document.getElementById("ap-bl-y")?.addEventListener("input", e => { bl.y = Number(e.target.value) || 0; syncAll(); });
  document.getElementById("ap-bl-w")?.addEventListener("input", e => { bl.w = Math.max(10, Number(e.target.value) || 10); syncAll(); });
  document.getElementById("ap-bl-h")?.addEventListener("input", e => { bl.h = Math.max(10, Number(e.target.value) || 10); syncAll(); });

  document.getElementById("ap-bl-front")?.addEventListener("click", () => {
    const arr = slide.blocos || [];
    const idx = arr.indexOf(bl);
    if (idx >= 0 && idx < arr.length - 1) { arr.splice(idx, 1); arr.push(bl); syncAll(); }
  });
  document.getElementById("ap-bl-back")?.addEventListener("click", () => {
    const arr = slide.blocos || [];
    const idx = arr.indexOf(bl);
    if (idx > 0) { arr.splice(idx, 1); arr.unshift(bl); syncAll(); }
  });
  document.getElementById("ap-bl-lock")?.addEventListener("click", () => {
    bl.travado = !bl.travado;
    syncAll();
    renderBlockProps();
  });
  document.getElementById("ap-bl-del")?.addEventListener("click", () => {
    const arr = slide.blocos || [];
    const idx = arr.indexOf(bl);
    if (idx >= 0) arr.splice(idx, 1);
    selectedBlockId = null;
    syncAll();
    renderBlockProps();
  });
}

// =============================================================================
// Exportação PDF / PPTX
// =============================================================================

async function executarExportacaoApresentacao(formato) {
  if (!state.serverMode && !state.cloudMode) {
    emit("toast", { msg: "Disponível apenas com o servidor ativo.", type: "warn" });
    return;
  }
  const paginas = state.projeto.apresentacao?.paginas || [];
  if (!paginas.some(p => p.incluirNoPdf !== false)) {
    emit("toast", { msg: "Marque pelo menos 1 slide para exportar.", type: "warn" });
    return;
  }
  try {
    if (formato === "pdf") {
      emit("toast", { msg: "Gerando prévia do PDF...", type: "ok" });
    }
    const res = await gerarApresentacaoAPI(state.projeto, formato);
    if (!res.ok) {
      emit("toast", { msg: res.error || "Falha ao gerar apresentação.", type: "err" });
      return;
    }
    if (res.cloudPreview) {
      await openPdfPreviewModal({
        blob: res.blob,
        filename: res.filename,
        title: "Prévia — Apresentação"
      });
      return;
    }
    if (res.cloudDownload) {
      emit("toast", { msg: `${res.filename || "Apresentação"} baixada.`, type: "ok" });
      return;
    }
    const arqs = res.arquivos || [];
    const first = arqs[0];
    if (formato === "pdf" && first?.localPath) {
      await openPdfPreviewModal({
        url: `/api/download-arquivo?path=${encodeURIComponent(first.localPath)}`,
        filename: first.filename || "Apresentacao.pdf",
        title: "Prévia — Apresentação",
        localInfo: first
      });
      return;
    }
    if (first?.localPath) {
      const a = document.createElement("a");
      a.href = `/api/download-arquivo?path=${encodeURIComponent(first.localPath)}`;
      a.download = first.filename || "Apresentacao";
      a.click();
    }
    mostrarResultadoDocumentoModal(
      formato === "pptx" ? "Apresentação PowerPoint gerada" : "Apresentação PDF gerada",
      arqs
    );
  } catch (err) {
    emit("toast", { msg: "Erro ao exportar apresentação: " + err.message, type: "err" });
  }
}

// =============================================================================
// Renderização Principal da Aba Apresentação
// =============================================================================

export async function renderApresentacao() {
  ensureApresentacaoStructure();
  const root = document.getElementById("view-apresentacao");
  if (!root) return;
  const ap = state.projeto.apresentacao;
  const tema = ap.tema;

  root.innerHTML = `
    <div class="doc-page-container">
      <section class="page-hero">
        <div class="hero-copy">
          <div class="hero-eyebrow">APRESENTAÇÃO COMERCIAL 16:9</div>
          <h1 class="hero-title">Slides do Projeto</h1>
          <p class="hero-sub">Monte e edite slides 16:9 no padrão do estúdio com blocos editáveis e exporte em PDF vetorial ou PowerPoint (.pptx).</p>
        </div>
        <div class="hero-actions">
          <button type="button" class="btn-outline btn-sm" id="ap-btn-fullscreen" title="Visualizar slides em tela cheia (setas do teclado navegam)">${iconSvg("maximize")}<span>Tela Cheia</span></button>
          <button type="button" class="btn-outline btn-sm" id="ap-btn-pptx">${iconSvg("presentation")}<span>Gerar PowerPoint (.pptx)</span></button>
          <button type="button" class="btn-primary" id="ap-btn-pdf">${iconSvg("fileDown")}<span>Gerar PDF</span></button>
        </div>
      </section>

      <div class="ap-layout">
        <!-- Coluna esquerda: slides e importação -->
        <aside class="ap-slides-card">
          <div class="ap-slides-head">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;" title="Use as setas ↑ ↓ do teclado para passar os slides">
              <span class="sidebar-top-title">Slides (16:9)</span>
              <span class="sel-count" id="ap-slides-count">0 / 0</span>
            </div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              <button type="button" class="btn-outline btn-xs" id="ap-add-capa">+ Capa</button>
              <button type="button" class="btn-outline btn-xs" id="ap-add-amb">+ Ambiente</button>
              <button type="button" class="btn-outline btn-xs" id="ap-add-enc">+ Encerr.</button>
            </div>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              <button type="button" class="btn-outline btn-xs" id="ap-import-imgs" style="flex:1;">${iconSvg("imagePlus")}<span>Importar Imagens</span></button>
              <button type="button" class="btn-outline btn-xs" id="ap-sel-all">Todas</button>
              <button type="button" class="btn-outline btn-xs" id="ap-sel-none">Nenhuma</button>
            </div>
            <div id="ap-upload-progress" class="ap-upload-progress" style="display:none;"></div>
            <div id="ap-bulk-bar" class="ap-bulk-bar" style="display:none;"></div>
            ${state.cloudMode && countPendingCloudImagesAp() > 0 ? `
            <div style="display:flex;">
              <button type="button" class="btn-primary btn-xs" id="ap-btn-sync-cloud-imgs" style="width:100%;justify-content:center;" title="Selecione as imagens da pasta local (Ctrl+A) para vincular automaticamente aos slides pelo nome do arquivo">Carregar fotos do PC (${countPendingCloudImagesAp()})</button>
              <input type="file" id="file-ap-sync-cloud" accept="image/png,image/jpeg,image/webp" multiple style="display:none">
            </div>` : ""}
            <div id="ap-folder-import-row" style="display:${state.cloudMode ? "none" : "flex"};flex-direction:column;gap:5px;">
              <div style="display:flex;gap:4px;align-items:center;">
                <select id="ap-folder-sel" style="flex:1;font-size:12px;padding:5px 7px;min-width:0;">
                  <option value="">Carregando pastas do projeto...</option>
                </select>
                <button type="button" class="btn-outline btn-xs" id="ap-btn-refresh-folders" title="Atualizar lista de pastas no computador">${iconSvg("refreshCw")}</button>
              </div>
              <div class="ap-import-actions" style="display:flex;gap:4px;">
                <button type="button" class="btn-outline btn-xs" id="ap-btn-import-replace" style="flex:1;" title="Cria Capa + fotos desta pasta + Encerramento (nova revisão completa)">Substituir slides</button>
                <button type="button" class="btn-outline btn-xs" id="ap-btn-import-append" style="flex:1;" title="Adiciona apenas estas imagens sem apagar os slides atuais">Adicionar slides</button>
              </div>
            </div>
          </div>
          <div class="ap-slides-body" id="ap-slides-list"></div>
        </aside>

        <!-- Coluna direita: toolbar, palco 16:9 e propriedades -->
        <div class="ap-editor-col">
          <div class="toolbar">
            <div class="tb-group">
              <span class="tb-label">Inserir Bloco</span>
              <button type="button" class="icon-btn" id="ap-ins-txt">+ Texto</button>
              <button type="button" class="icon-btn" id="ap-ins-faixa">+ Faixa Ambiente</button>
              <button type="button" class="icon-btn" id="ap-ins-img">+ Imagem</button>
              <button type="button" class="icon-btn" id="ap-ins-rect">+ Retângulo</button>
              <button type="button" class="icon-btn" id="ap-ins-logo">+ Logo</button>
            </div>
            <div class="tb-group">
              <span class="tb-label">Slide Atual</span>
              <input type="text" id="ap-slide-title" placeholder="Título na lista" style="width:130px;padding:4px 8px;font-size:12px;">
              <input type="color" id="ap-slide-bg" title="Cor de fundo do slide" style="width:32px;height:28px;padding:2px;">
              <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;margin-left:4px;">
                <input type="checkbox" id="ap-slide-wm"> Marca d'água
              </label>
            </div>
          </div>

          <div class="ap-stage-card">
            <div class="ap-stage-well">
              <svg id="ap-stage-svg" viewBox="0 0 1920 1080" xmlns="http://www.w3.org/2000/svg"></svg>
            </div>
          </div>

          <div class="ap-props-grid">
            <div class="doc-card">
              <div class="doc-card-head"><span>Propriedades do Bloco</span></div>
              <div id="ap-block-props" style="display:flex;flex-direction:column;gap:10px;"></div>
            </div>

            <div class="doc-card">
              <div class="doc-card-head"><span>Identidade / Tema Global</span></div>
              <div class="doc-grid-3">
                <label class="fld">
                  <span>Fundo padrão</span>
                  <input type="color" id="ap-tm-bg" value="${escapeHtml(tema.corFundo || "#545454")}" style="height:32px;padding:2px;">
                </label>
                <label class="fld">
                  <span>Faixa destaque</span>
                  <input type="color" id="ap-tm-dest" value="${escapeHtml(tema.corDestaque || "#DEBF3C")}" style="height:32px;padding:2px;">
                </label>
                <label class="fld">
                  <span>Texto faixa</span>
                  <input type="color" id="ap-tm-txt" value="${escapeHtml(tema.corTextoFaixa || "#EDE8E3")}" style="height:32px;padding:2px;">
                </label>
              </div>
              <div class="doc-grid-2">
                <label class="fld">
                  <span>Texto marca d'água</span>
                  <input type="text" id="ap-tm-wm-txt" value="${escapeHtml(tema.marcaDaguaTexto || "")}">
                </label>
                <label class="fld">
                  <span>Opacidade (${Math.round((tema.marcaDaguaOpacidade ?? 0.14) * 100)}%)</span>
                  <input type="range" id="ap-tm-wm-op" min="2" max="40" value="${Math.round((tema.marcaDaguaOpacidade ?? 0.14) * 100)}">
                </label>
              </div>
              <button type="button" class="btn-outline btn-xs" id="ap-tm-apply-all">Aplicar cores em todos os slides de ambiente</button>
            </div>
          </div>
        </div>
      </div>
    </div>`;

  renderSlidesList();
  renderStageAp();
  renderBlockProps();
  syncSlideToolbarInputs();

  const selFolder = document.getElementById("ap-folder-sel");
  const carregarPastasRenders = async (forcar = false) => {
    if (!selFolder || !state.serverMode) return;
    try {
      const res = (!forcar && rendersPastasCache) ? rendersPastasCache : await listarRendersProjetoAPI();
      if (res.ok) {
        rendersPastasCache = res;
        const pastas = res.pastas || [];
        if (!pastas.length) {
          selFolder.innerHTML = `<option value="">Nenhuma subpasta de imagens encontrada</option>`;
        } else {
          selFolder.innerHTML = `<option value="">Escolher subpasta de imagens IA...</option>` +
            pastas.map(p => `<option value="${escapeHtml(p.nome)}">${escapeHtml(p.nome)} (${p.qtd} imgs)</option>`).join("");
        }
      }
    } catch { /* ignore */ }
  };
  carregarPastasRenders(false);
  document.getElementById("ap-btn-refresh-folders")?.addEventListener("click", async () => {
    await carregarPastasRenders(true);
    emit("toast", { msg: "Pastas do cliente atualizadas.", type: "ok" });
  });

  // Seleção, drag e resize unificados no palco SVG
  const svg = document.getElementById("ap-stage-svg");
  const findHitBlock = (slide, e) => {
    const blocos = slide?.blocos || [];
    const g = e.target?.closest?.("[data-block-id]");
    if (g) {
      const byId = blocos.find(x => x.id === g.getAttribute("data-block-id"));
      if (byId) return byId;
    }
    const pt = clientToApSvg(svg, e);
    for (let i = blocos.length - 1; i >= 0; i--) {
      const b = blocos[i];
      if (pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h) {
        return b;
      }
    }
    return null;
  };
  svg?.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const slide = getActiveSlide();
    if (!slide) return;
    const hEl = e.target?.closest?.("[data-resize-dir]");
    if (hEl) {
      const sel = getSelectedBlock(slide);
      if (sel && !sel.travado) {
        e.stopPropagation();
        const pt = clientToApSvg(svg, e);
        apDrag = { kind: "resize", dir: hEl.getAttribute("data-resize-dir"), id: sel.id, sx: pt.x, sy: pt.y, ox: sel.x, oy: sel.y, ow: sel.w, oh: sel.h, moved: false };
      }
      return;
    }
    const bl = findHitBlock(slide, e);
    if (bl) {
      e.stopPropagation();
      selectedBlockId = bl.id;
      renderStageAp();
      renderBlockProps();
      if (!bl.travado) {
        const pt = clientToApSvg(svg, e);
        apDrag = { kind: "move", id: bl.id, sx: pt.x, sy: pt.y, ox: bl.x, oy: bl.y, moved: false };
      }
      return;
    }
    if (selectedBlockId) {
      selectedBlockId = null;
      renderStageAp();
      renderBlockProps();
    }
  });
  svg?.addEventListener("dblclick", (e) => {
    const slide = getActiveSlide();
    if (!slide) return;
    const bl = findHitBlock(slide, e);
    if (!bl) return;
    e.stopPropagation();
    if (bl.tipo === "texto" || bl.tipo === "faixa_titulo") {
      openInlineBlockEditor(svg, slide, bl);
    } else if (bl.tipo === "imagem") {
      selectedBlockId = bl.id;
      document.getElementById("file-ap-swap")?.click();
    }
  });
  const onMove = (e) => {
    if (!apDrag || !svg) return;
    const slide = getActiveSlide();
    const bl = (slide?.blocos || []).find(x => x.id === apDrag.id);
    if (!bl) return;
    const pt = clientToApSvg(svg, e);
    const dx = pt.x - apDrag.sx;
    const dy = pt.y - apDrag.sy;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    apDrag.moved = true;
    if (apDrag.kind === "move") {
      bl.x = Math.round(apDrag.ox + dx);
      bl.y = Math.round(apDrag.oy + dy);
    } else if (apDrag.kind === "resize") {
      let nx = apDrag.ox, ny = apDrag.oy, nw = apDrag.ow, nh = apDrag.oh;
      if (apDrag.dir.includes("e")) nw = Math.max(20, apDrag.ow + dx);
      if (apDrag.dir.includes("s")) nh = Math.max(20, apDrag.oh + dy);
      if (apDrag.dir.includes("w")) {
        const candW = Math.max(20, apDrag.ow - dx);
        nx = apDrag.ox + (apDrag.ow - candW);
        nw = candW;
      }
      if (apDrag.dir.includes("n")) {
        const candH = Math.max(20, apDrag.oh - dy);
        ny = apDrag.oy + (apDrag.oh - candH);
        nh = candH;
      }
      bl.x = Math.round(nx); bl.y = Math.round(ny);
      bl.w = Math.round(nw); bl.h = Math.round(nh);
    }
    renderStageAp();
  };
  const onUp = () => {
    if (!apDrag) return;
    const moved = apDrag.moved;
    apDrag = null;
    if (moved) {
      touchAp();
      renderBlockProps();
      renderSlidesList();
    }
  };
  window.onmousemove = onMove;
  window.onmouseup = onUp;

  // Botões de criação/gerenciamento de slides
  document.getElementById("ap-add-capa")?.addEventListener("click", () => {
    ap.paginas.splice(0, 0, criarSlideCapa());
    activeSlideIdx = 0;
    selectedBlockId = null;
    touchAp(); renderSlidesList(); renderStageAp(); renderBlockProps(); syncSlideToolbarInputs();
  });
  document.getElementById("ap-add-amb")?.addEventListener("click", () => {
    const novo = criarSlideAmbiente("NOVO AMBIENTE", "", "Novo Ambiente");
    const pos = Math.min(ap.paginas.length, activeSlideIdx + 1);
    ap.paginas.splice(pos, 0, novo);
    activeSlideIdx = pos;
    selectedBlockId = null;
    touchAp(); renderSlidesList(); renderStageAp(); renderBlockProps(); syncSlideToolbarInputs();
  });
  document.getElementById("ap-add-enc")?.addEventListener("click", () => {
    ap.paginas.push(criarSlideEncerramento());
    activeSlideIdx = ap.paginas.length - 1;
    selectedBlockId = null;
    touchAp(); renderSlidesList(); renderStageAp(); renderBlockProps(); syncSlideToolbarInputs();
  });
  document.getElementById("ap-sel-all")?.addEventListener("click", () => {
    ap.paginas.forEach(p => { p.incluirNoPdf = true; });
    touchAp(); renderSlidesList();
  });
  document.getElementById("ap-sel-none")?.addEventListener("click", () => {
    ap.paginas.forEach(p => { p.incluirNoPdf = false; });
    touchAp(); renderSlidesList();
  });
  document.getElementById("ap-import-imgs")?.addEventListener("click", () => document.getElementById("file-ap-imgs")?.click());
  const btnSyncCloud = document.getElementById("ap-btn-sync-cloud-imgs");
  const inpSyncCloud = document.getElementById("file-ap-sync-cloud");
  if (btnSyncCloud && inpSyncCloud) {
    btnSyncCloud.addEventListener("click", () => inpSyncCloud.click());
    inpSyncCloud.addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      if (!files.length) return;
      const byName = new Map();
      files.forEach(f => byName.set(String(f.name || "").trim().toLowerCase(), f));

      const needed = new Set();
      (state.projeto.apresentacao?.paginas || []).forEach(pg => {
        (pg.blocos || []).forEach(b => {
          if (b.tipo === "imagem" && isLocalPendingSrc(b.src)) {
            const bn = baseFileName(b.src);
            if (byName.has(bn)) needed.add(bn);
          }
        });
      });

      if (!needed.size) {
        emit("confirm", {
          title: "Nomes diferentes dos antigos",
          msg: "Os nomes dessas fotos são diferentes dos slides antigos com erro. Deseja substituir todos os slides de ambiente por essas fotos?",
          okLabel: "Substituir slides",
          onOk: () => executarImportacaoArquivosAp(files, "substituir")
        });
        return;
      }

      btnSyncCloud.disabled = true;
      const targets = Array.from(needed);
      const uploaded = new Map();
      try {
        for (let i = 0; i < targets.length; i++) {
          const bn = targets[i];
          btnSyncCloud.textContent = `Enviando ${i + 1}/${targets.length}...`;
          const asset = await uploadOrInlineAsset(byName.get(bn));
          if (asset?.src) uploaded.set(bn, asset.src);
        }

        let linkedBlocks = 0;
        (state.projeto.apresentacao?.paginas || []).forEach(pg => {
          (pg.blocos || []).forEach(b => {
            if (b.tipo === "imagem" && isLocalPendingSrc(b.src)) {
              const bn = baseFileName(b.src);
              if (uploaded.has(bn)) {
                b.src = uploaded.get(bn);
                linkedBlocks += 1;
              }
            }
          });
        });

        await cloudPreloadSignedUrls(state.projeto, state.config);
        touchAp();
        const rest = countPendingCloudImagesAp();
        renderApresentacao();
        emit("toast", {
          msg: rest > 0
            ? `${uploaded.size} foto(s) enviada(s) (${linkedBlocks} bloco(s) vinculado(s)). Faltam ${rest}.`
            : `Todas as ${uploaded.size} foto(s) enviadas e vinculadas na nuvem!`,
          type: rest > 0 ? "warn" : "ok"
        });
      } catch (err) {
        btnSyncCloud.disabled = false;
        emit("toast", { msg: "Erro ao enviar fotos: " + err.message, type: "err" });
      }
    });
  }

  const importarPastaRenders = (modo) => {
    const pastaNome = document.getElementById("ap-folder-sel")?.value;
    if (!pastaNome || !rendersPastasCache) {
      emit("toast", { msg: "Escolha primeiro uma subpasta com imagens.", type: "warn" });
      return;
    }
    const pastaObj = (rendersPastasCache.pastas || []).find(p => p.nome === pastaNome);
    if (!pastaObj || !pastaObj.arquivos.length) return;
    const arqs = pastaObj.arquivos;

    if (modo === "replace") {
      const hero = arqs.find(a => /sala/i.test(a.nome))?.src || arqs[0].src;
      const novas = [criarSlideCapa(hero)];
      for (const a of arqs) {
        const rot = limparRotuloArquivo(a.nome, pastaNome);
        novas.push(criarSlideAmbiente(rot, a.src, `${rot} (${a.nome.replace(/\.[^.]+$/, "")})`));
      }
      novas.push(criarSlideEncerramento());
      ap.paginas = novas;
      activeSlideIdx = 1 < novas.length ? 1 : 0;
      emit("toast", { msg: `Slides substituídos com ${arqs.length} imagens de "${pastaNome}".`, type: "ok" });
    } else {
      const novosAmb = arqs.map(a => {
        const rot = limparRotuloArquivo(a.nome, pastaNome);
        return criarSlideAmbiente(rot, a.src, `${rot} (${a.nome.replace(/\.[^.]+$/, "")})`);
      });
      const encIdx = ap.paginas.findIndex(p => p.modelo === "encerramento");
      const insPos = encIdx >= 0 ? encIdx : ap.paginas.length;
      ap.paginas.splice(insPos, 0, ...novosAmb);
      activeSlideIdx = insPos;
      emit("toast", { msg: `${arqs.length} slides adicionados de "${pastaNome}" sem apagar os existentes.`, type: "ok" });
    }
    selectedBlockId = null;
    touchAp(); renderSlidesList(); renderStageAp(); renderBlockProps(); syncSlideToolbarInputs();
  };

  document.getElementById("ap-btn-import-replace")?.addEventListener("click", () => importarPastaRenders("replace"));
  document.getElementById("ap-btn-import-append")?.addEventListener("click", () => importarPastaRenders("append"));

  // Toolbar slide atual & inserção de blocos
  document.getElementById("ap-slide-title")?.addEventListener("input", e => {
    const s = getActiveSlide();
    if (s) { s.titulo = e.target.value; touchAp(); renderSlidesList(); }
  });
  document.getElementById("ap-slide-bg")?.addEventListener("input", e => {
    const s = getActiveSlide();
    if (s) { s.fundoCor = e.target.value; touchAp(); renderStageAp(); renderSlidesList(); }
  });
  document.getElementById("ap-slide-wm")?.addEventListener("change", e => {
    const s = getActiveSlide();
    if (s) { s.marcaDagua = e.target.checked; touchAp(); renderStageAp(); }
  });

  const addBlock = (bl) => {
    const s = getActiveSlide();
    if (!s) return;
    s.blocos.push(bl);
    selectedBlockId = bl.id;
    touchAp(); renderStageAp(); renderBlockProps(); renderSlidesList();
  };
  document.getElementById("ap-ins-txt")?.addEventListener("click", () => addBlock({
    id: uid("bl"), tipo: "texto", texto: "Novo texto", x: 180, y: 120, w: 680, h: 72,
    fonte: "Arial", tamanhoPx: 42, peso: 700, espacamentoEm: 0.04, caixaAlta: false, alinhamento: "left", cor: "#FFFFFF"
  }));
  document.getElementById("ap-ins-faixa")?.addEventListener("click", () => addBlock({
    id: uid("bl"), tipo: "faixa_titulo", texto: "AMBIENTE", x: 1188, y: 949, w: 732, h: 63,
    corFundo: tema.corDestaque || "#DEBF3C", corTexto: tema.corTextoFaixa || "#EDE8E3",
    fonte: "Arial", tamanhoPx: 42, peso: 700, espacamentoEm: 0.06, caixaAlta: true, alinhamento: "left", paddingLeft: 20
  }));
  document.getElementById("ap-ins-img")?.addEventListener("click", () => {
    addBlock({
      id: uid("bl"), tipo: "imagem", papel: "extra", src: "", x: 240, y: 160, w: 960, h: 540,
      opacidade: 1, ajuste: "contain", travado: false
    });
    document.getElementById("file-ap-swap")?.click();
  });
  document.getElementById("ap-ins-rect")?.addEventListener("click", () => addBlock({
    id: uid("bl"), tipo: "forma_retangulo", x: 0, y: 995, w: 1920, h: 85, cor: tema.corDestaque || "#DEBF3C"
  }));
  document.getElementById("ap-ins-logo")?.addEventListener("click", () => addBlock({
    id: uid("bl"), tipo: "logo_empresa", x: 86, y: 80, w: 280, h: 240, src: getApConfig().logoSrc
  }));

  // Tema global
  document.getElementById("ap-tm-bg")?.addEventListener("input", e => { tema.corFundo = e.target.value; touchAp(); renderStageAp(); });
  document.getElementById("ap-tm-dest")?.addEventListener("input", e => { tema.corDestaque = e.target.value; touchAp(); });
  document.getElementById("ap-tm-txt")?.addEventListener("input", e => { tema.corTextoFaixa = e.target.value; touchAp(); });
  document.getElementById("ap-tm-wm-txt")?.addEventListener("input", e => { tema.marcaDaguaTexto = e.target.value; touchAp(); renderStageAp(); });
  document.getElementById("ap-tm-wm-op")?.addEventListener("input", e => {
    tema.marcaDaguaOpacidade = Number(e.target.value) / 100;
    const lbl = e.target.closest("label")?.querySelector("span");
    if (lbl) lbl.textContent = `Opacidade (${Math.round(tema.marcaDaguaOpacidade * 100)}%)`;
    touchAp(); renderStageAp();
  });
  document.getElementById("ap-tm-apply-all")?.addEventListener("click", () => {
    ap.paginas.forEach(p => {
      if (p.modelo === "ambiente") p.fundoCor = tema.corFundo;
      (p.blocos || []).forEach(b => {
        if (b.tipo === "faixa_titulo") {
          b.corFundo = tema.corDestaque;
          b.corTexto = tema.corTextoFaixa;
        }
      });
    });
    touchAp(); renderSlidesList(); renderStageAp(); renderBlockProps(); syncSlideToolbarInputs();
    emit("toast", { msg: "Cores do tema aplicadas aos slides de ambiente.", type: "ok" });
  });

  // Upload múltiplo de imagens para novos slides (com escolha Substituir / Adicionar + barra de progresso)
  const fMulti = document.getElementById("file-ap-imgs");
  if (fMulti && !fMulti.dataset.boundAp) {
    fMulti.dataset.boundAp = "1";
    fMulti.addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      if (!files.length || _apImporting) return;
      ensureApresentacaoStructure();
      const pags = state.projeto.apresentacao?.paginas || [];
      const ambCount = pags.filter(p => p.modelo === "ambiente").length;
      const errCount = countBrokenSlidesAp();
      const modo = await perguntarModoImportacaoImagens(files.length, ambCount, errCount);
      if (!modo) return;
      await executarImportacaoArquivosAp(files, modo);
    });
  }

  // Trocar imagem do bloco selecionado
  const fSwap = document.getElementById("file-ap-swap");
  if (fSwap && !fSwap.dataset.boundAp) {
    fSwap.dataset.boundAp = "1";
    fSwap.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      const slide = getActiveSlide();
      const bl = getSelectedBlock(slide) || getMainImageBlock(slide);
      if (!bl) return;
      try {
        const asset = await uploadOrInlineAsset(file);
        if (bl.src) _brokenImgSrcs.delete(bl.src);
        bl.src = asset.src;
        selectedBlockId = bl.id;
        touchAp(); renderStageAp(); renderSlidesList(); renderBlockProps();
        emit("toast", { msg: "Imagem do bloco atualizada.", type: "ok" });
      } catch (err) {
        emit("toast", { msg: "Não foi possível enviar essa imagem: " + (err?.message || err), type: "err" });
      }
    });
  }

  // Tela cheia & Exportações PDF & PPTX
  document.getElementById("ap-btn-fullscreen")?.addEventListener("click", abrirTelaCheiaApresentacao);
  document.getElementById("ap-btn-pdf")?.addEventListener("click", () => executarExportacaoApresentacao("pdf"));
  document.getElementById("ap-btn-pptx")?.addEventListener("click", () => executarExportacaoApresentacao("pptx"));
}
