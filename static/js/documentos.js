/* Módulos Orçamento, Contrato (fonte única de itens) e Configurações do Sistema */

import { state, emit, setDirty, savePref } from "./estado.js";
import { escapeHtml, round2, uid } from "./utils.js";
import { openConfirmModal } from "./ui.js";
import {
  abrirCaminhoNoSistema,
  abrirPastaProjeto,
  carregarConfigAPI,
  criarPastaDriveAPI,
  gerarContratoAPI,
  gerarOrcamentoAPI,
  proximoPedidoAPI,
  salvarConfigAPI,
  salvarProjetoSilencioso,
  resolveImgUrl
} from "./api.js";

// =============================================================================
// Formatação, Máscaras, Datas e Valor por Extenso (PT-BR)
// =============================================================================

export function parseNumBR(val) {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  const s = String(val ?? "").trim();
  if (!s) return 0;
  if (s.includes(",") && s.includes(".")) {
    return parseFloat(s.replace(/\./g, "").replace(",", ".")) || 0;
  }
  if (s.includes(",")) {
    return parseFloat(s.replace(",", ".")) || 0;
  }
  return parseFloat(s) || 0;
}

export function formatarBRL(val) {
  const n = Number(val || 0);
  const abs = Math.abs(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 ? "-R$ " : "R$ ") + abs;
}

export function hojeDDMMYYYY() {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function normalizarDataInput(s) {
  const clean = String(s || "").replace(/\/+/g, "/").trim();
  return clean || hojeDDMMYYYY();
}

export function maskCPF(v) {
  const d = String(v || "").replace(/\D/g, "").slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

export function maskCEP(v) {
  const d = String(v || "").replace(/\D/g, "").slice(0, 8);
  if (d.length <= 5) return d;
  return `${d.slice(0, 5)}-${d.slice(5)}`;
}

export function maskCelular(v) {
  const d = String(v || "").replace(/\D/g, "").slice(0, 11);
  if (!d) return "";
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)})${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)})${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)})${d.slice(2, 7)}-${d.slice(7)}`;
}

export function maskData(v) {
  const d = String(v || "").replace(/\D/g, "").slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

const UNIDADES = [
  "", "UM", "DOIS", "TRÊS", "QUATRO", "CINCO", "SEIS", "SETE", "OITO", "NOVE",
  "DEZ", "ONZE", "DOZE", "TREZE", "QUATORZE", "QUINZE", "DEZESSEIS", "DEZESSETE",
  "DEZOITO", "DEZENOVE"
];
const DEZENAS = ["", "", "VINTE", "TRINTA", "QUARENTA", "CINQUENTA", "SESSENTA", "SETENTA", "OITENTA", "NOVENTA"];
const CENTENAS = ["", "CENTO", "DUZENTOS", "TREZENTOS", "QUATROCENTOS", "QUINHENTOS", "SEISCENTOS", "SETECENTOS", "OITOCENTOS", "NOVECENTOS"];

function centenaExtenso(n) {
  n = n % 1000;
  if (n === 0) return "";
  if (n === 100) return "CEM";
  const parts = [];
  const c = Math.floor(n / 100);
  const r = n % 100;
  if (c > 0) parts.push(CENTENAS[c]);
  if (r > 0) {
    if (r < 20) parts.push(UNIDADES[r]);
    else {
      const d = Math.floor(r / 10);
      const u = r % 10;
      parts.push(DEZENAS[d]);
      if (u > 0) parts.push(UNIDADES[u]);
    }
  }
  return parts.join(" E ");
}

function inteiroExtenso(n) {
  if (n === 0) return "ZERO";
  const escalas = [["", ""], ["MIL", "MIL"], ["MILHÃO", "MILHÕES"], ["BILHÃO", "BILHÕES"]];
  const grupos = [];
  let tmp = n;
  let idx = 0;
  while (tmp > 0) {
    grupos.push([idx, tmp % 1000]);
    tmp = Math.floor(tmp / 1000);
    idx++;
  }
  const nz = grupos.filter(([, g]) => g > 0).reverse();
  const partes = nz.map(([ei, g]) => {
    if (ei === 1 && g === 1) return [ei, g, "MIL"];
    const base = centenaExtenso(g);
    if (ei === 0) return [ei, g, base];
    const suf = g === 1 ? escalas[ei][0] : escalas[ei][1];
    return [ei, g, suf ? `${base} ${suf}` : base];
  });
  let res = partes[0][2];
  for (let k = 1; k < partes.length; k++) {
    const [ei, gv, txt] = partes[k];
    const ehUlt = k === partes.length - 1;
    if (ehUlt && (ei === 0 && (gv < 100 || gv % 100 === 0))) res += " E " + txt;
    else if (ei === 1 && partes.length === 2 && partes[0][0] === 2) res += " E " + txt;
    else res += ", " + txt;
  }
  const maior = nz[0][0];
  const temAbaixo = nz.some(([ei, g]) => ei < 2 && g > 0);
  if (maior >= 2 && !temAbaixo) res += " DE";
  return res;
}

export function valorPorExtensoBRL(valor) {
  const v = Math.abs(Number(valor || 0));
  const totalCent = Math.round(v * 100);
  const reais = Math.floor(totalCent / 100);
  const cents = totalCent % 100;
  if (totalCent === 0) return "ZERO REAIS";
  const parts = [];
  if (reais > 0) parts.push(`${inteiroExtenso(reais)} ${reais === 1 ? "REAL" : "REAIS"}`);
  if (cents > 0) parts.push(`${inteiroExtenso(cents)} ${cents === 1 ? "CENTAVO" : "CENTAVOS"}`);
  return parts.join(" E ");
}

// =============================================================================
// Sincronização Projeto <-> Orçamento <-> Contrato
// =============================================================================

function cloneJson(v) {
  return JSON.parse(JSON.stringify(v));
}

function limparObsParaOrcamento(obsRaw) {
  return String(obsRaw || "")
    .replace(/^\s*OBS\s*:\s*/i, "")
    .trim();
}

function splitTituloEDescricao(item) {
  const titulo = String(item.titulo || item.ambiente || "Ambiente").trim();
  let desc = limparObsParaOrcamento(item.descricao || "");
  const m = desc.match(/^([^:\n]{2,60}?100%\s*MDF\s*:)\s*(.*)$/i);
  if (m) return { prefix: m[1].trim(), body: m[2].trim() };
  const prefix = /100%\s*MDF/i.test(titulo) ? (titulo.endsWith(":") ? titulo : `${titulo}:`) : `${titulo} 100% MDF:`;
  if (desc.toLowerCase().startsWith(titulo.toLowerCase())) {
    desc = desc.slice(titulo.length).replace(/^\s*:\s*/, "").trim();
    if (desc.toLowerCase().startsWith("100% mdf:")) {
      desc = desc.slice("100% mdf:".length).trim();
    }
  }
  return { prefix, body: desc };
}

export function puxarAmbientesDasPranchas(substituirTudo = false) {
  const pranchas = state.projeto.pranchas || [];
  const mapa = new Map();
  for (const p of pranchas) {
    const amb = String(p.carimbo?.ambiente || p.ambiente || "").trim();
    if (!amb || /planta geral/i.test(amb)) continue;
    const obs = limparObsParaOrcamento(p.carimbo?.obs || "");
    if (!mapa.has(amb)) {
      mapa.set(amb, obs);
    } else if (obs && obs.length > (mapa.get(amb) || "").length) {
      mapa.set(amb, obs);
    }
  }
  const orc = state.projeto.orcamento;
  if (substituirTudo) {
    orc.itens = Array.from(mapa.entries()).map(([amb, obs]) => ({
      id: uid("item"),
      ambiente: amb,
      titulo: amb,
      descricao: obs,
      valor: "",
      quantidade: 1
    }));
  } else {
    const existentes = new Set((orc.itens || []).map(x => String(x.ambiente || x.titulo).toLowerCase()));
    for (const [amb, obs] of mapa.entries()) {
      if (!existentes.has(amb.toLowerCase())) {
        orc.itens.push({
          id: uid("item"),
          ambiente: amb,
          titulo: amb,
          descricao: obs,
          valor: "",
          quantidade: 1
        });
      }
    }
  }
}

export function ensureDocStructures() {
  const proj = state.projeto;
  const cfg = state.config || {};
  const cliProj = String(proj.cliente || proj.pranchas?.[0]?.carimbo?.cliente || "").trim();

  if (!proj.orcamento) {
    proj.orcamento = {
      cliente: cliProj,
      data: hojeDDMMYYYY(),
      validadeDias: Number(cfg.orcamentoPadrao?.validadeDias || 7),
      itens: [],
      obsItens: cloneJson(cfg.orcamentoPadrao?.obsItens || [])
    };
  }
  const orc = proj.orcamento;
  if (!orc.cliente && cliProj) orc.cliente = cliProj;
  if (!orc.data) orc.data = hojeDDMMYYYY();
  if (!orc.validadeDias) orc.validadeDias = Number(cfg.orcamentoPadrao?.validadeDias || 7);
  if (!Array.isArray(orc.itens)) orc.itens = [];
  if (orc.itens.length === 0 && (proj.pranchas || []).length > 0 && !orc._pulledOnce) {
    orc._pulledOnce = true;
    puxarAmbientesDasPranchas(true);
  }
  if (!Array.isArray(orc.obsItens)) {
    orc.obsItens = cloneJson(cfg.orcamentoPadrao?.obsItens || []);
  }

  if (!proj.contrato) {
    proj.contrato = {
      pedidoNumero: "",
      dataFechamento: hojeDDMMYYYY(),
      dataAssinatura: hojeDDMMYYYY(),
      localAssinatura: String(cfg.contratoPadrao?.localAssinatura || ""),
      nome: orc.cliente || cliProj,
      cpf: "",
      endereco: "",
      cidade: String(cfg.empresa?.cidade || ""),
      uf: String(cfg.empresa?.uf || ""),
      cep: "",
      dataNascimento: "",
      celular: "",
      email: "",
      descontoReais: 0,
      descontoPercent: 0,
      valorFinal: null,
      prazoEntrega: "",
      parcelas: [],
      clausulas: cloneJson(cfg.contratoPadrao?.clausulas || []),
      extras: {}
    };
  }
  const con = proj.contrato;
  if (!con.nome) con.nome = orc.cliente || cliProj;
  if (!con.dataFechamento) con.dataFechamento = hojeDDMMYYYY();
  if (!con.dataAssinatura) con.dataAssinatura = con.dataFechamento || hojeDDMMYYYY();
  if (!con.localAssinatura) con.localAssinatura = String(cfg.contratoPadrao?.localAssinatura || "");
  if (!Array.isArray(con.parcelas)) con.parcelas = [];
  if (!Array.isArray(con.clausulas)) con.clausulas = cloneJson(cfg.contratoPadrao?.clausulas || []);
  if (!con.extras) con.extras = {};
}

function calcTotalItensOrcamento() {
  const itens = state.projeto.orcamento?.itens || [];
  let sum = 0;
  for (const it of itens) sum += parseNumBR(it.valor);
  return round2(sum);
}

function calcTotalContratoBruto() {
  const itens = state.projeto.orcamento?.itens || [];
  let sum = 0;
  for (const it of itens) {
    const q = parseNumBR(it.quantidade === undefined || it.quantidade === "" ? 1 : it.quantidade);
    sum += parseNumBR(it.valor) * q;
  }
  return round2(sum);
}

function getValorFinalContrato() {
  const con = state.projeto.contrato;
  const bruto = calcTotalContratoBruto();
  if (con.valorFinal === null || con.valorFinal === undefined || con.valorFinal === "") return bruto;
  return round2(parseNumBR(con.valorFinal));
}

function getBannerPreviewHtml(prefixoCnpj = false) {
  const emp = state.config?.empresa || {};
  const logoSrc = state.projeto.logo?.src || emp.logoPadrao || "";
  const logoUrl = logoSrc ? resolveImgUrl(logoSrc, "display") : "";
  const cnpj = (emp.cnpj || "").trim();
  const l1 = prefixoCnpj && cnpj && !/^CNPJ/i.test(cnpj) ? `CNPJ ${cnpj}` : cnpj;
  const cidade = emp.cidadeEstadoBanner || [emp.cidade, emp.uf].filter(Boolean).join("-");
  const linhas = [l1, emp.endereco, emp.bairro, cidade, emp.telefone].filter(Boolean);
  return `
    <div class="paper-banner">
      <div>${logoUrl ? `<img src="${escapeHtml(logoUrl)}" class="paper-banner-logo" alt="Logo">` : `<span class="paper-bold">${escapeHtml(emp.nomeFantasia || "")}</span>`}</div>
      <div class="paper-banner-info">${linhas.map(l => `<div>${escapeHtml(l)}</div>`).join("")}</div>
    </div>`;
}

// =============================================================================
// Renderização da Aba Orçamento
// =============================================================================

function touchProjeto() {
  setDirty(true);
  salvarProjetoSilencioso();
}

export function renderOrcamento() {
  ensureDocStructures();
  const root = document.getElementById("view-orcamento");
  if (!root) return;
  const orc = state.projeto.orcamento;

  root.innerHTML = `
    <div class="doc-form-pane">
      <div class="doc-topbar">
        <h2>Orçamento</h2>
        <div class="doc-actions-bar">
          <button type="button" class="btn-outline btn-sm" id="orc-btn-puxar" title="Importar ambientes e textos OBS do detalhamento">Puxar das Pranchas</button>
          <button type="button" class="btn-outline btn-sm" id="orc-btn-xlsx">Gerar Excel (.xlsx)</button>
          <button type="button" class="btn-primary btn-sm" id="orc-btn-pdf">Gerar PDF</button>
        </div>
      </div>

      <div class="doc-card">
        <div class="doc-card-head"><span>Dados do Orçamento</span></div>
        <div class="doc-grid-3">
          <label class="fld" style="grid-column: span 2;">
            <span>Cliente</span>
            <input type="text" id="orc-cliente" value="${escapeHtml(orc.cliente)}" placeholder="Ex.: Antonio e Regina">
          </label>
          <label class="fld">
            <span>Data</span>
            <input type="text" id="orc-data" value="${escapeHtml(orc.data)}" placeholder="dd/mm/aaaa">
          </label>
        </div>
        <div class="doc-grid-3">
          <label class="fld">
            <span>Validade (dias)</span>
            <input type="number" id="orc-validade" min="1" max="365" value="${escapeHtml(String(orc.validadeDias || 7))}">
          </label>
        </div>
      </div>

      <div class="doc-card">
        <div class="doc-card-head">
          <span>Ambientes / Itens (${orc.itens.length}) — compartilhado com o Contrato</span>
          <button type="button" class="btn-outline btn-xs" id="orc-btn-add-item">+ Adicionar Item</button>
        </div>
        <div id="orc-itens-list" style="display:flex;flex-direction:column;gap:8px;"></div>
        <div class="doc-total-bar">
          <span>TOTAL DO ORÇAMENTO</span>
          <span class="doc-total-val" id="orc-total-display">${formatarBRL(calcTotalItensOrcamento())}</span>
        </div>
      </div>

      <div class="doc-card">
        <div class="doc-card-head">
          <span>Observações Padrão (Obs:)</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn-outline btn-xs" id="orc-btn-add-obs">+ Obs</button>
            <button type="button" class="btn-outline btn-xs" id="orc-btn-reset-obs">Restaurar padrão</button>
          </div>
        </div>
        <div id="orc-obs-list" class="doc-check-list"></div>
      </div>
    </div>

    <div class="doc-preview-pane">
      <div class="paper-a4" id="orc-preview-paper"></div>
    </div>`;

  const renderItensList = () => {
    const box = document.getElementById("orc-itens-list");
    if (!box) return;
    if (!orc.itens.length) {
      box.innerHTML = `<div class="doc-alert warn">Nenhum item ainda. Clique em <b>Puxar das Pranchas</b> ou <b>+ Adicionar Item</b>.</div>`;
      return;
    }
    box.innerHTML = orc.itens.map((it, idx) => `
      <div class="doc-item-card" data-idx="${idx}">
        <div class="doc-item-head">
          <span class="doc-item-badge">#${idx + 1}</span>
          <input type="text" class="orc-it-titulo" data-idx="${idx}" value="${escapeHtml(it.titulo || it.ambiente || "")}" placeholder="Nome do ambiente (ex.: Sala, Cozinha...)" style="flex:1.4;font-weight:600;">
          <input type="number" step="0.01" min="0" class="orc-it-valor" data-idx="${idx}" value="${it.valor === "" || it.valor === null || it.valor === undefined ? "" : escapeHtml(String(it.valor))}" placeholder="Valor R$" style="flex:0.8;text-align:right;">
          <div class="doc-item-tools">
            <button type="button" class="btn-outline btn-xs orc-it-up" data-idx="${idx}" title="Mover para cima" ${idx === 0 ? "disabled" : ""}>↑</button>
            <button type="button" class="btn-outline btn-xs orc-it-dn" data-idx="${idx}" title="Mover para baixo" ${idx === orc.itens.length - 1 ? "disabled" : ""}>↓</button>
            <button type="button" class="btn-outline btn-xs orc-it-split" data-idx="${idx}" title="Dividir em Superior / Inferior">Dividir</button>
            <button type="button" class="btn-danger-outline btn-xs orc-it-del" data-idx="${idx}" title="Excluir item">✕</button>
          </div>
        </div>
        <textarea class="orc-it-desc" data-idx="${idx}" placeholder="Descrição dos móveis, espessuras e acabamentos...">${escapeHtml(it.descricao || "")}</textarea>
      </div>`).join("");

    box.querySelectorAll(".orc-it-titulo").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        orc.itens[i].titulo = el.value;
        orc.itens[i].ambiente = el.value;
        updateOrcPreview();
        touchProjeto();
      });
    });
    box.querySelectorAll(".orc-it-valor").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        orc.itens[i].valor = el.value === "" ? "" : parseFloat(el.value);
        syncContratoTotalsFromOrcamento();
        document.getElementById("orc-total-display").textContent = formatarBRL(calcTotalItensOrcamento());
        updateOrcPreview();
        touchProjeto();
      });
    });
    box.querySelectorAll(".orc-it-desc").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        orc.itens[i].descricao = el.value;
        updateOrcPreview();
        touchProjeto();
      });
    });
    box.querySelectorAll(".orc-it-up").forEach(b => b.addEventListener("click", () => {
      const i = Number(b.dataset.idx);
      if (i > 0) {
        [orc.itens[i - 1], orc.itens[i]] = [orc.itens[i], orc.itens[i - 1]];
        renderItensList(); updateOrcPreview(); touchProjeto();
      }
    }));
    box.querySelectorAll(".orc-it-dn").forEach(b => b.addEventListener("click", () => {
      const i = Number(b.dataset.idx);
      if (i < orc.itens.length - 1) {
        [orc.itens[i + 1], orc.itens[i]] = [orc.itens[i], orc.itens[i + 1]];
        renderItensList(); updateOrcPreview(); touchProjeto();
      }
    }));
    box.querySelectorAll(".orc-it-split").forEach(b => b.addEventListener("click", () => {
      const i = Number(b.dataset.idx);
      const orig = orc.itens[i];
      const baseTit = (orig.titulo || orig.ambiente || "Ambiente").replace(/\s*[-–]\s*(Superior|Inferior)\s*$/i, "").trim();
      const sup = { ...cloneJson(orig), id: uid("item"), titulo: `${baseTit} – Superior`, ambiente: `${baseTit} – Superior` };
      const inf = { ...cloneJson(orig), id: uid("item"), titulo: `${baseTit} – Inferior`, ambiente: `${baseTit} – Inferior`, valor: "" };
      orc.itens.splice(i, 1, sup, inf);
      syncContratoTotalsFromOrcamento();
      renderItensList();
      document.getElementById("orc-total-display").textContent = formatarBRL(calcTotalItensOrcamento());
      updateOrcPreview();
      touchProjeto();
    }));
    box.querySelectorAll(".orc-it-del").forEach(b => b.addEventListener("click", () => {
      const i = Number(b.dataset.idx);
      orc.itens.splice(i, 1);
      syncContratoTotalsFromOrcamento();
      renderItensList();
      document.getElementById("orc-total-display").textContent = formatarBRL(calcTotalItensOrcamento());
      updateOrcPreview();
      touchProjeto();
    }));
  };

  const renderObsList = () => {
    const box = document.getElementById("orc-obs-list");
    if (!box) return;
    box.innerHTML = (orc.obsItens || []).map((ob, idx) => `
      <div class="doc-check-row">
        <input type="checkbox" class="orc-obs-chk" data-idx="${idx}" ${ob.ativo !== false ? "checked" : ""}>
        <textarea class="orc-obs-txt" data-idx="${idx}">${escapeHtml(ob.texto || "")}</textarea>
        <button type="button" class="btn-danger-outline btn-xs orc-obs-del" data-idx="${idx}">✕</button>
      </div>`).join("");
    box.querySelectorAll(".orc-obs-chk").forEach(c => c.addEventListener("change", () => {
      orc.obsItens[Number(c.dataset.idx)].ativo = c.checked;
      updateOrcPreview(); touchProjeto();
    }));
    box.querySelectorAll(".orc-obs-txt").forEach(t => t.addEventListener("input", () => {
      orc.obsItens[Number(t.dataset.idx)].texto = t.value;
      updateOrcPreview(); touchProjeto();
    }));
    box.querySelectorAll(".orc-obs-del").forEach(b => b.addEventListener("click", () => {
      orc.obsItens.splice(Number(b.dataset.idx), 1);
      renderObsList(); updateOrcPreview(); touchProjeto();
    }));
  };

  renderItensList();
  renderObsList();
  updateOrcPreview();

  document.getElementById("orc-cliente")?.addEventListener("input", (e) => {
    const oldCli = orc.cliente;
    orc.cliente = e.target.value;
    if (state.projeto.contrato && (!state.projeto.contrato.nome || state.projeto.contrato.nome === oldCli)) {
      state.projeto.contrato.nome = orc.cliente;
    }
    updateOrcPreview();
    touchProjeto();
  });
  document.getElementById("orc-data")?.addEventListener("input", (e) => {
    e.target.value = maskData(e.target.value);
    orc.data = e.target.value;
    updateOrcPreview();
    touchProjeto();
  });
  document.getElementById("orc-validade")?.addEventListener("input", (e) => {
    orc.validadeDias = Math.max(1, parseInt(e.target.value || "7", 10) || 7);
    updateOrcPreview();
    touchProjeto();
  });
  document.getElementById("orc-btn-add-item")?.addEventListener("click", () => {
    orc.itens.push({ id: uid("item"), ambiente: "Novo Ambiente", titulo: "Novo Ambiente", descricao: "", valor: "", quantidade: 1 });
    renderItensList(); updateOrcPreview(); touchProjeto();
  });
  document.getElementById("orc-btn-puxar")?.addEventListener("click", () => {
    puxarAmbientesDasPranchas(false);
    renderItensList();
    document.getElementById("orc-total-display").textContent = formatarBRL(calcTotalItensOrcamento());
    updateOrcPreview();
    touchProjeto();
    emit("toast", { msg: "Ambientes das pranchas sincronizados com o Orçamento.", type: "ok" });
  });
  document.getElementById("orc-btn-add-obs")?.addEventListener("click", () => {
    orc.obsItens.push({ ativo: true, texto: "" });
    renderObsList(); updateOrcPreview(); touchProjeto();
  });
  document.getElementById("orc-btn-reset-obs")?.addEventListener("click", () => {
    orc.obsItens = cloneJson(state.config?.orcamentoPadrao?.obsItens || []);
    renderObsList(); updateOrcPreview(); touchProjeto();
  });
  document.getElementById("orc-btn-pdf")?.addEventListener("click", () => executarGeracaoDocumento("orcamento", "pdf"));
  document.getElementById("orc-btn-xlsx")?.addEventListener("click", () => executarGeracaoDocumento("orcamento", "xlsx"));
}

function updateOrcPreview() {
  const el = document.getElementById("orc-preview-paper");
  if (!el) return;
  const orc = state.projeto.orcamento;
  const total = calcTotalItensOrcamento();
  const rowsHtml = (orc.itens || []).map(it => {
    const { prefix, body } = splitTituloEDescricao(it);
    return `
      <tr>
        <td><b>${escapeHtml(prefix)}</b> ${escapeHtml(body)}</td>
        <td class="paper-num" style="width:125px;">${formatarBRL(parseNumBR(it.valor))}</td>
      </tr>`;
  }).join("");
  const obsHtml = (orc.obsItens || [])
    .filter(o => o.ativo !== false && String(o.texto || "").trim())
    .map(o => `<div> - ${escapeHtml(o.texto)}</div>`).join("");

  el.innerHTML = `
    ${getBannerPreviewHtml(false)}
    <table class="paper-table">
      <tr>
        <td class="paper-center paper-bold paper-italic" style="width:140px;">${escapeHtml(normalizarDataInput(orc.data))}</td>
        <td class="paper-bold paper-italic">CLIENTE: ${escapeHtml(orc.cliente || "")}</td>
      </tr>
    </table>
    <table class="paper-table">
      <thead>
        <tr>
          <th>Ambientes</th>
          <th style="width:125px;">TOTAL</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml || `<tr><td colspan="2" class="paper-center">Sem itens lançados</td></tr>`}
        <tr>
          <td class="paper-bold">TOTAL</td>
          <td class="paper-num paper-bold">${formatarBRL(total)}</td>
        </tr>
      </tbody>
    </table>
    <div class="paper-bold paper-italic" style="margin-top:8px;">Obs: Orçamento válido por ${escapeHtml(String(orc.validadeDias || 7))} dias.</div>
    <div class="paper-bold" style="margin-top:4px;">Obs:</div>
    <div style="font-size:10px;line-height:1.35;">${obsHtml}</div>`;
}

// =============================================================================
// Renderização da Aba Contrato
// =============================================================================

function syncContratoTotalsFromOrcamento() {
  const con = state.projeto.contrato;
  if (!con) return;
  const bruto = calcTotalContratoBruto();
  if (con.descontoReais > 0) {
    con.valorFinal = Math.max(0, round2(bruto - parseNumBR(con.descontoReais)));
    con.descontoPercent = bruto > 0 ? round2((con.descontoReais / bruto) * 100) : 0;
  } else {
    con.valorFinal = bruto;
  }
}

export function renderContrato() {
  ensureDocStructures();
  const root = document.getElementById("view-contrato");
  if (!root) return;
  const orc = state.projeto.orcamento;
  const con = state.projeto.contrato;
  const emp = state.config?.empresa || {};
  const conta = state.config?.conta || {};
  const extras = con.extras || {};

  const bruto = calcTotalContratoBruto();
  const valFinal = getValorFinalContrato();
  const descReais = round2(Math.max(0, bruto - valFinal));
  const descPct = bruto > 0 ? round2((descReais / bruto) * 100) : 0;

  root.innerHTML = `
    <div class="doc-form-pane">
      <div class="doc-topbar">
        <h2>Contrato</h2>
        <div class="doc-actions-bar">
          <button type="button" class="btn-outline btn-sm" id="con-btn-docx">Gerar Word (.docx)</button>
          <button type="button" class="btn-primary btn-sm" id="con-btn-pdf">Gerar PDF do Contrato</button>
        </div>
      </div>

      <div class="doc-card">
        <div class="doc-card-head"><span>Pedido &amp; Dados do Cliente</span></div>
        <div class="doc-grid-3">
          <label class="fld">
            <span>Pedido nº</span>
            <div style="display:flex;gap:4px;">
              <input type="text" id="con-pedido" value="${escapeHtml(String(con.pedidoNumero || ""))}">
              <button type="button" class="btn-outline btn-xs" id="con-btn-prox-pedido" title="Gerar próximo número sequencial">Auto</button>
            </div>
          </label>
          <label class="fld">
            <span>Data Fechamento</span>
            <input type="text" id="con-data-fech" value="${escapeHtml(con.dataFechamento)}" placeholder="dd/mm/aaaa">
          </label>
          <label class="fld">
            <span>Prazo de Entrega</span>
            <input type="text" id="con-prazo" value="${escapeHtml(con.prazoEntrega)}" placeholder="Até dd/mm/aaaa">
          </label>
        </div>

        <label class="fld">
          <span>Nome no Contrato (pode diferir do nome no Orçamento)</span>
          <input type="text" id="con-nome" value="${escapeHtml(con.nome)}" placeholder="Nome completo do contratante">
        </label>

        <div class="doc-grid-3">
          <label class="fld">
            <span>CPF *</span>
            <input type="text" id="con-cpf" value="${escapeHtml(con.cpf)}" placeholder="000.000.000-00">
          </label>
          <label class="fld">
            <span>Celular *</span>
            <input type="text" id="con-celular" value="${escapeHtml(con.celular)}" placeholder="(00)00000-0000">
          </label>
          <label class="fld">
            <span>Nascimento</span>
            <input type="text" id="con-nasc" value="${escapeHtml(con.dataNascimento)}" placeholder="dd/mm/aaaa">
          </label>
        </div>

        <label class="fld">
          <span>Endereço *</span>
          <input type="text" id="con-end" value="${escapeHtml(con.endereco)}" placeholder="Rua, nº, bairro, edifício/apto">
        </label>

        <div class="doc-grid-4">
          <label class="fld" style="grid-column: span 2;">
            <span>Cidade *</span>
            <input type="text" id="con-cidade" value="${escapeHtml(con.cidade)}">
          </label>
          <label class="fld">
            <span>UF *</span>
            <input type="text" id="con-uf" maxlength="2" value="${escapeHtml(con.uf)}" style="text-transform:uppercase;">
          </label>
          <label class="fld">
            <span>CEP</span>
            <input type="text" id="con-cep" value="${escapeHtml(con.cep)}" placeholder="00000-000">
          </label>
        </div>

        <label class="fld">
          <span>E-mail</span>
          <input type="text" id="con-email" value="${escapeHtml(con.email)}" placeholder="cliente@email.com">
        </label>

        <details>
          <summary style="cursor:pointer;font-size:12px;color:var(--text-muted);font-weight:600;">Dados Complementares (Opcional: RG, entrega, vendedor, testemunhas, foro...)</summary>
          <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
            <div class="doc-grid-2">
              <label class="fld"><span>RG</span><input type="text" id="ext-rg" value="${escapeHtml(extras.rg || "")}"></label>
              <label class="fld"><span>Estado Civil / Profissão</span><input type="text" id="ext-ecp" value="${escapeHtml(extras.estadoCivilProfissao || "")}"></label>
            </div>
            <label class="fld"><span>Endereço de Entrega / Montagem (se diferente)</span><input type="text" id="ext-ent" value="${escapeHtml(extras.enderecoEntrega || "")}"></label>
            <div class="doc-grid-3">
              <label class="fld"><span>Vendedor / Projetista</span><input type="text" id="ext-vend" value="${escapeHtml(extras.vendedor || "")}"></label>
              <label class="fld"><span>Data de Medição</span><input type="text" id="ext-med" value="${escapeHtml(extras.dataMedicao || "")}" placeholder="dd/mm/aaaa"></label>
              <label class="fld"><span>Prazo de Montagem</span><input type="text" id="ext-mont" value="${escapeHtml(extras.prazoMontagem || "")}"></label>
            </div>
            <div class="doc-grid-3">
              <label class="fld"><span>Testemunha 1</span><input type="text" id="ext-t1" value="${escapeHtml(extras.testemunha1 || "")}"></label>
              <label class="fld"><span>Testemunha 2</span><input type="text" id="ext-t2" value="${escapeHtml(extras.testemunha2 || "")}"></label>
              <label class="fld"><span>Foro</span><input type="text" id="ext-foro" value="${escapeHtml(extras.foro || "")}"></label>
            </div>
          </div>
        </details>
      </div>

      <div class="doc-card">
        <div class="doc-card-head">
          <span>Itens do Contrato (lidos do Orçamento)</span>
          <button type="button" class="btn-outline btn-xs" id="con-btn-ir-orc">Editar itens no Orçamento</button>
        </div>
        <div id="con-itens-quant" style="display:flex;flex-direction:column;gap:6px;"></div>

        <div class="doc-grid-3" style="margin-top:4px;">
          <label class="fld">
            <span>Desconto (R$)</span>
            <input type="number" step="0.01" min="0" id="con-desc-rs" value="${descReais}">
          </label>
          <label class="fld">
            <span>Desconto (%)</span>
            <input type="number" step="0.01" min="0" max="100" id="con-desc-pct" value="${descPct}">
          </label>
          <label class="fld">
            <span>Valor Final c/ Desconto (R$)</span>
            <input type="number" step="0.01" min="0" id="con-val-final" value="${valFinal}">
          </label>
        </div>

        <div class="doc-extenso-box" id="con-extenso-box">VALOR DO PRODUTO: ${escapeHtml(valorPorExtensoBRL(valFinal))}.</div>
      </div>

      <div class="doc-card">
        <div class="doc-card-head">
          <span>Condições de Pagamento</span>
          <div style="display:flex;gap:6px;align-items:center;">
            <input type="number" id="con-pct-entrada" value="50" min="1" max="99" style="width:54px;padding:3px 5px;font-size:11px;">
            <button type="button" class="btn-outline btn-xs" id="con-btn-entrada-entrega">Entrada % + Entrega</button>
            <button type="button" class="btn-outline btn-xs" id="con-btn-add-parc">+ Parcela</button>
          </div>
        </div>
        <div class="doc-parcela-row doc-parcela-hdr">
          <span>Parc.</span><span>Banco</span><span>Condição</span><span>Cheque nº</span><span>Vencimento</span><span>Valor R$</span><span></span>
        </div>
        <div id="con-parcelas-list" style="display:flex;flex-direction:column;gap:6px;"></div>
        <div id="con-pag-status"></div>
      </div>

      <div class="doc-card">
        <div class="doc-card-head"><span>Local e Data da Assinatura</span></div>
        <div class="doc-grid-2">
          <label class="fld"><span>Cidade / UF</span><input type="text" id="con-local-ass" value="${escapeHtml(con.localAssinatura)}"></label>
          <label class="fld"><span>Data Assinatura</span><input type="text" id="con-data-ass" value="${escapeHtml(con.dataAssinatura)}" placeholder="dd/mm/aaaa"></label>
        </div>
      </div>

      <div class="doc-card">
        <div class="doc-card-head">
          <span>Condições Gerais (Cláusulas a até r)</span>
          <button type="button" class="btn-outline btn-xs" id="con-btn-reset-cl">Restaurar padrão</button>
        </div>
        <div id="con-clausulas-list" class="doc-check-list"></div>
      </div>
    </div>

    <div class="doc-preview-pane">
      <div class="paper-a4" id="con-preview-paper"></div>
    </div>`;

  const renderContratoItens = () => {
    const box = document.getElementById("con-itens-quant");
    if (!box) return;
    if (!orc.itens.length) {
      box.innerHTML = `<div class="doc-alert warn">Nenhum item no Orçamento. Vá na aba Orçamento para puxar ou cadastrar ambientes.</div>`;
      return;
    }
    box.innerHTML = orc.itens.map((it, idx) => {
      const q = parseNumBR(it.quantidade === undefined || it.quantidade === "" ? 1 : it.quantidade);
      const sub = parseNumBR(it.valor) * q;
      return `
        <div style="display:grid;grid-template-columns:36px 1fr 72px 110px;gap:6px;align-items:center;font-size:12px;">
          <span class="doc-item-badge">${idx + 1}</span>
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(it.titulo || it.ambiente)}">${escapeHtml(it.titulo || it.ambiente)}</span>
          <input type="number" step="1" min="1" class="con-it-qtd" data-idx="${idx}" value="${q}" title="Quantidade">
          <span style="text-align:right;font-weight:700;">${formatarBRL(sub)}</span>
        </div>`;
    }).join("");

    box.querySelectorAll(".con-it-qtd").forEach(el => el.addEventListener("input", () => {
      const i = Number(el.dataset.idx);
      orc.itens[i].quantidade = Math.max(1, parseFloat(el.value || "1") || 1);
      syncContratoTotalsFromOrcamento();
      refreshFinanceFields();
      updateContratoPreview();
      touchProjeto();
    }));
  };

  const renderParcelas = () => {
    const box = document.getElementById("con-parcelas-list");
    if (!box) return;
    if (!con.parcelas.length) {
      box.innerHTML = `<div style="font-size:12px;color:var(--text-muted);">Sem parcelas lançadas. Use <b>Entrada % + Entrega</b> ou <b>+ Parcela</b>.</div>`;
    } else {
      box.innerHTML = con.parcelas.map((p, idx) => `
        <div class="doc-parcela-row">
          <input type="text" class="cp-parc" data-idx="${idx}" value="${escapeHtml(p.parc || "")}" placeholder="Parc. ${idx + 1}" title="Parcela">
          <input type="text" class="cp-banco" data-idx="${idx}" value="${escapeHtml(p.banco || "")}" placeholder="Banco" title="Banco">
          <input type="text" class="cp-cond" data-idx="${idx}" value="${escapeHtml(p.condicao || "")}" placeholder="Condição (ENTRADA / ENTREGA)" title="Condição">
          <input type="text" class="cp-cheq" data-idx="${idx}" value="${escapeHtml(p.cheque || "")}" placeholder="Cheque nº" title="Cheque nº">
          <input type="text" class="cp-venc" data-idx="${idx}" value="${escapeHtml(p.vencimento || "")}" placeholder="Vencimento" title="Vencimento (dd/mm/aaaa)">
          <input type="number" step="0.01" min="0" class="cp-val" data-idx="${idx}" value="${p.valor === "" || p.valor === undefined ? "" : escapeHtml(String(p.valor))}" placeholder="Valor R$" title="Valor R$" style="text-align:right;">
          <button type="button" class="btn-danger-outline btn-xs cp-del" data-idx="${idx}">✕</button>
        </div>`).join("");

      box.querySelectorAll(".cp-parc").forEach(e => e.addEventListener("input", () => { con.parcelas[Number(e.dataset.idx)].parc = e.value; updateContratoPreview(); touchProjeto(); }));
      box.querySelectorAll(".cp-banco").forEach(e => e.addEventListener("input", () => { con.parcelas[Number(e.dataset.idx)].banco = e.value; updateContratoPreview(); touchProjeto(); }));
      box.querySelectorAll(".cp-cond").forEach(e => e.addEventListener("input", () => { con.parcelas[Number(e.dataset.idx)].condicao = e.value; updateContratoPreview(); touchProjeto(); }));
      box.querySelectorAll(".cp-cheq").forEach(e => e.addEventListener("input", () => { con.parcelas[Number(e.dataset.idx)].cheque = e.value; updateContratoPreview(); touchProjeto(); }));
      box.querySelectorAll(".cp-venc").forEach(e => e.addEventListener("input", () => { con.parcelas[Number(e.dataset.idx)].vencimento = e.value; updateContratoPreview(); touchProjeto(); }));
      box.querySelectorAll(".cp-val").forEach(e => e.addEventListener("input", () => {
        con.parcelas[Number(e.dataset.idx)].valor = e.value === "" ? "" : parseFloat(e.value);
        updatePagamentoStatus();
        updateContratoPreview();
        touchProjeto();
      }));
      box.querySelectorAll(".cp-del").forEach(b => b.addEventListener("click", () => {
        con.parcelas.splice(Number(b.dataset.idx), 1);
        renderParcelas();
        updatePagamentoStatus();
        updateContratoPreview();
        touchProjeto();
      }));
    }
    updatePagamentoStatus();
  };

  const updatePagamentoStatus = () => {
    const stBox = document.getElementById("con-pag-status");
    if (!stBox) return;
    const vf = getValorFinalContrato();
    const soma = round2((con.parcelas || []).reduce((acc, p) => acc + parseNumBR(p.valor), 0));
    const diff = round2(vf - soma);
    if (Math.abs(diff) < 0.01) {
      stBox.innerHTML = `<div class="doc-alert ok">Total das parcelas: <b>${formatarBRL(soma)}</b> — confere exatamente com o Valor Final.</div>`;
    } else {
      stBox.innerHTML = `
        <div class="doc-alert err">
          <b>Soma do pagamento não confere com o Valor Final!</b><br>
          Parcelas: <b>${formatarBRL(soma)}</b> · Valor Final: <b>${formatarBRL(vf)}</b> · Diferença: <b>${formatarBRL(diff)}</b>
          <div style="margin-top:6px;">
            <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="checkbox" id="con-allow-diff" ${con.permitirDiferencaPagamento ? "checked" : ""}>
              <span>Confirmar diferença e liberar geração mesmo assim</span>
            </label>
          </div>
        </div>`;
      document.getElementById("con-allow-diff")?.addEventListener("change", (ev) => {
        con.permitirDiferencaPagamento = ev.target.checked;
        syncContratoExportButtons();
      });
    }
    syncContratoExportButtons();
  };

  const syncContratoExportButtons = () => {
    const vf = getValorFinalContrato();
    const soma = round2((con.parcelas || []).reduce((acc, p) => acc + parseNumBR(p.valor), 0));
    const bloqueado = Math.abs(vf - soma) >= 0.01 && !con.permitirDiferencaPagamento;
    ["con-btn-pdf", "con-btn-docx"].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.disabled = bloqueado;
        btn.title = bloqueado ? "Ajuste os valores das parcelas para bater com o Valor Final antes de gerar" : "";
      }
    });
  };

  const refreshFinanceFields = () => {
    const b = calcTotalContratoBruto();
    const vf = getValorFinalContrato();
    const dr = round2(Math.max(0, b - vf));
    const dp = b > 0 ? round2((dr / b) * 100) : 0;
    document.getElementById("con-desc-rs").value = dr;
    document.getElementById("con-desc-pct").value = dp;
    document.getElementById("con-val-final").value = vf;
    document.getElementById("con-extenso-box").textContent = `VALOR DO PRODUTO: ${valorPorExtensoBRL(vf)}.`;
    updatePagamentoStatus();
  };

  const renderClausulas = () => {
    const box = document.getElementById("con-clausulas-list");
    if (!box) return;
    box.innerHTML = (con.clausulas || []).map((cl, idx) => `
      <div class="doc-check-row">
        <input type="checkbox" class="con-cl-chk" data-idx="${idx}" ${cl.ativa !== false ? "checked" : ""}>
        <span style="min-width:22px;font-weight:700;padding-top:6px;">${escapeHtml(cl.letra || "")})</span>
        <textarea class="con-cl-txt" data-idx="${idx}">${escapeHtml(cl.texto || "")}</textarea>
      </div>`).join("");
    box.querySelectorAll(".con-cl-chk").forEach(c => c.addEventListener("change", () => {
      con.clausulas[Number(c.dataset.idx)].ativa = c.checked;
      updateContratoPreview(); touchProjeto();
    }));
    box.querySelectorAll(".con-cl-txt").forEach(t => t.addEventListener("input", () => {
      con.clausulas[Number(t.dataset.idx)].texto = t.value;
      updateContratoPreview(); touchProjeto();
    }));
  };

  function updateContratoPreview() {
    const paper = document.getElementById("con-preview-paper");
    if (!paper) return;
    const b = calcTotalContratoBruto();
    const vf = getValorFinalContrato();
    const somaP = round2((con.parcelas || []).reduce((acc, p) => acc + parseNumBR(p.valor), 0));

    const itensHtml = (orc.itens || []).map((it, idx) => {
      const q = parseNumBR(it.quantidade === undefined || it.quantidade === "" ? 1 : it.quantidade);
      const sub = parseNumBR(it.valor) * q;
      const { prefix, body } = splitTituloEDescricao(it);
      return `
        <tr>
          <td class="paper-center" style="width:38px;">${idx + 1}</td>
          <td class="paper-center" style="width:46px;">${q}</td>
          <td><b>${escapeHtml(prefix)}</b> ${escapeHtml(body)}</td>
          <td class="paper-num" style="width:105px;">${formatarBRL(sub)}</td>
        </tr>`;
    }).join("");

    const parcHtml = (con.parcelas || []).map(p => `
      <tr>
        <td class="paper-center">${escapeHtml(p.parc || "")}</td>
        <td class="paper-center">${escapeHtml(p.banco || "")}</td>
        <td class="paper-center paper-bold">${escapeHtml(p.condicao || "")}</td>
        <td class="paper-center">${escapeHtml(p.cheque || "")}</td>
        <td class="paper-center">${escapeHtml(p.vencimento || "")}</td>
        <td class="paper-num">${formatarBRL(parseNumBR(p.valor))}</td>
      </tr>`).join("");

    const clHtml = (con.clausulas || [])
      .filter(c => c.ativa !== false && String(c.texto || "").trim())
      .map(c => `<div>${escapeHtml((c.letra ? `${c.letra}) ` : "") + c.texto)}</div>`).join("");

    paper.innerHTML = `
      ${getBannerPreviewHtml(true)}
      <table class="paper-table">
        <tr><td class="paper-bold" style="width:125px;">Pedido nº.:</td><td class="paper-bold">${escapeHtml(con.pedidoNumero || "")}</td></tr>
        <tr><td class="paper-bold">Data Fechamento:</td><td class="paper-bold" style="text-align:right;">${escapeHtml(normalizarDataInput(con.dataFechamento))}</td></tr>
        <tr><td class="paper-bold">Nome:</td><td class="paper-bold">${escapeHtml(con.nome || "")}</td></tr>
        <tr><td class="paper-bold">CPF:</td><td class="paper-bold">${escapeHtml(con.cpf || "")}</td></tr>
        <tr><td class="paper-bold">End:</td><td class="paper-bold">${escapeHtml(con.endereco || "")}</td></tr>
        <tr><td class="paper-bold">Cidade:</td><td><b>${escapeHtml(con.cidade || "")}</b> <span style="float:right;"><b>UF: ${escapeHtml((con.uf || "").toUpperCase())}</b></span></td></tr>
        <tr><td class="paper-bold">Cep:</td><td><b>${escapeHtml(con.cep || "")}</b> <span style="float:right;"><b>Data de nascimento:</b> ${escapeHtml(con.dataNascimento || "")}</span></td></tr>
        <tr><td class="paper-bold">Celular:</td><td><b>${escapeHtml(con.celular || "")}</b> <span style="float:right;"><b>Email:</b> ${escapeHtml(con.email || "")}</span></td></tr>
      </table>

      <table class="paper-table">
        <thead><tr><th>ITEM</th><th>QUANT.</th><th>DESCRIÇÃO</th><th>TOTAL</th></tr></thead>
        <tbody>
          ${itensHtml || `<tr><td colspan="4" class="paper-center">Sem itens</td></tr>`}
          <tr><td colspan="3" class="paper-bold" style="text-align:right;">TOTAL:</td><td class="paper-num paper-bold">${formatarBRL(b)}</td></tr>
          <tr><td colspan="3" class="paper-bold" style="text-align:right;">VALOR FINAL COM DESCONTO:</td><td class="paper-num paper-bold">${formatarBRL(vf)}</td></tr>
        </tbody>
      </table>

      <div class="paper-bold" style="margin-top:8px;">CONDIÇÕES GERAIS:</div>
      <div style="font-size:9.5px;line-height:1.3;">${clHtml}</div>

      <div class="paper-bold" style="margin-top:8px;">VALOR DO PRODUTO: ${escapeHtml(valorPorExtensoBRL(vf))}.</div>
      <div class="paper-bold" style="margin-top:4px;">PRAZO DE ENTREGA: ${escapeHtml(con.prazoEntrega || "")}</div>

      <div class="paper-bold" style="margin-top:8px;">Condições de pagamento:</div>
      <table class="paper-table">
        <thead><tr><th>PARC.</th><th>BANCO</th><th>CONDIÇÃO</th><th>CHEQUE Nº</th><th>VENCIMENTO</th><th>VALOR</th></tr></thead>
        <tbody>
          ${parcHtml}
          <tr><td colspan="5" class="paper-bold" style="text-align:right;">TOTAL</td><td class="paper-num paper-bold">${formatarBRL(somaP)}</td></tr>
        </tbody>
      </table>

      <div style="margin-top:10px;font-size:10px;">
        <div class="paper-bold">DADOS DA CONTA</div>
        <div>BANCO: ${escapeHtml(conta.banco || "")}</div>
        <div>AGÊNCIA: ${escapeHtml(conta.agencia || "")}</div>
        <div>CONTA: ${escapeHtml(conta.conta || "")}</div>
        <div>RAZÃO SOCIAL: ${escapeHtml(conta.razaoSocial || "")}</div>
        <div>CNPJ: ${escapeHtml(conta.cnpj || "")}</div>
        <div>${escapeHtml(conta.pix || "")}</div>
      </div>

      <div style="margin-top:14px;">${escapeHtml([con.localAssinatura, normalizarDataInput(con.dataAssinatura)].filter(Boolean).join(", "))}</div>

      <div class="paper-sigs">
        <div>
          <div class="paper-sig-line">Assinatura do cliente</div>
          <div>${escapeHtml(con.nome || "")}</div>
        </div>
        <div>
          <div class="paper-sig-line">Assinatura da empresa</div>
          <div class="paper-bold">${emp.cnpj ? `CNPJ ${escapeHtml(emp.cnpj)}` : ""}</div>
        </div>
      </div>`;
  }

  renderContratoItens();
  renderParcelas();
  renderClausulas();
  updateContratoPreview();

  const bindField = (id, setter, maskFn = null) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", () => {
      if (maskFn) el.value = maskFn(el.value);
      setter(el.value);
      updateContratoPreview();
      touchProjeto();
    });
  };
  bindField("con-pedido", v => { con.pedidoNumero = v; });
  bindField("con-data-fech", v => { con.dataFechamento = v; }, maskData);
  bindField("con-prazo", v => { con.prazoEntrega = v; });
  bindField("con-nome", v => { con.nome = v; });
  bindField("con-cpf", v => { con.cpf = v; }, maskCPF);
  bindField("con-celular", v => { con.celular = v; }, maskCelular);
  bindField("con-nasc", v => { con.dataNascimento = v; }, maskData);
  bindField("con-end", v => { con.endereco = v; });
  bindField("con-cidade", v => { con.cidade = v; });
  bindField("con-uf", v => { con.uf = v.toUpperCase(); }, v => v.toUpperCase().slice(0, 2));
  bindField("con-cep", v => { con.cep = v; }, maskCEP);
  bindField("con-email", v => { con.email = v; });
  bindField("con-local-ass", v => { con.localAssinatura = v; });
  bindField("con-data-ass", v => { con.dataAssinatura = v; }, maskData);

  // Campos complementares opcionais
  bindField("ext-rg", v => { con.extras.rg = v; });
  bindField("ext-ecp", v => { con.extras.estadoCivilProfissao = v; });
  bindField("ext-ent", v => { con.extras.enderecoEntrega = v; });
  bindField("ext-vend", v => { con.extras.vendedor = v; });
  bindField("ext-med", v => { con.extras.dataMedicao = v; }, maskData);
  bindField("ext-mont", v => { con.extras.prazoMontagem = v; });
  bindField("ext-t1", v => { con.extras.testemunha1 = v; });
  bindField("ext-t2", v => { con.extras.testemunha2 = v; });
  bindField("ext-foro", v => { con.extras.foro = v; });

  // Desconto / Valor Final bidirecional
  document.getElementById("con-desc-rs")?.addEventListener("input", (e) => {
    const b = calcTotalContratoBruto();
    const dr = Math.max(0, parseFloat(e.target.value || "0") || 0);
    con.descontoReais = round2(dr);
    con.valorFinal = Math.max(0, round2(b - dr));
    con.descontoPercent = b > 0 ? round2((dr / b) * 100) : 0;
    document.getElementById("con-desc-pct").value = con.descontoPercent;
    document.getElementById("con-val-final").value = con.valorFinal;
    document.getElementById("con-extenso-box").textContent = `VALOR DO PRODUTO: ${valorPorExtensoBRL(con.valorFinal)}.`;
    updatePagamentoStatus(); updateContratoPreview(); touchProjeto();
  });
  document.getElementById("con-desc-pct")?.addEventListener("input", (e) => {
    const b = calcTotalContratoBruto();
    const dp = Math.min(100, Math.max(0, parseFloat(e.target.value || "0") || 0));
    con.descontoPercent = round2(dp);
    con.descontoReais = round2((b * dp) / 100);
    con.valorFinal = Math.max(0, round2(b - con.descontoReais));
    document.getElementById("con-desc-rs").value = con.descontoReais;
    document.getElementById("con-val-final").value = con.valorFinal;
    document.getElementById("con-extenso-box").textContent = `VALOR DO PRODUTO: ${valorPorExtensoBRL(con.valorFinal)}.`;
    updatePagamentoStatus(); updateContratoPreview(); touchProjeto();
  });
  document.getElementById("con-val-final")?.addEventListener("input", (e) => {
    const b = calcTotalContratoBruto();
    const vf = Math.max(0, parseFloat(e.target.value || "0") || 0);
    con.valorFinal = round2(vf);
    con.descontoReais = Math.max(0, round2(b - vf));
    con.descontoPercent = b > 0 ? round2((con.descontoReais / b) * 100) : 0;
    document.getElementById("con-desc-rs").value = con.descontoReais;
    document.getElementById("con-desc-pct").value = con.descontoPercent;
    document.getElementById("con-extenso-box").textContent = `VALOR DO PRODUTO: ${valorPorExtensoBRL(con.valorFinal)}.`;
    updatePagamentoStatus(); updateContratoPreview(); touchProjeto();
  });

  document.getElementById("con-btn-prox-pedido")?.addEventListener("click", async () => {
    try {
      const res = await proximoPedidoAPI();
      if (res.ok) {
        con.pedidoNumero = String(res.pedidoNumero);
        document.getElementById("con-pedido").value = con.pedidoNumero;
        updateContratoPreview();
        touchProjeto();
        emit("toast", { msg: `Pedido nº ${con.pedidoNumero} atribuído.`, type: "ok" });
      }
    } catch (err) {
      emit("toast", { msg: "Falha ao obter nº do pedido: " + err.message, type: "err" });
    }
  });

  document.getElementById("con-btn-entrada-entrega")?.addEventListener("click", () => {
    const pct = Math.min(99, Math.max(1, parseFloat(document.getElementById("con-pct-entrada")?.value || "50") || 50));
    const vf = getValorFinalContrato();
    const vEntrada = round2((vf * pct) / 100);
    const vEntrega = round2(vf - vEntrada);
    con.parcelas = [
      { parc: "", banco: "", condicao: "ENTRADA", cheque: "", vencimento: "", valor: vEntrada },
      { parc: "", banco: "", condicao: "ENTREGA", cheque: "", vencimento: "", valor: vEntrega }
    ];
    renderParcelas();
    updateContratoPreview();
    touchProjeto();
  });

  document.getElementById("con-btn-add-parc")?.addEventListener("click", () => {
    con.parcelas.push({ parc: String(con.parcelas.length + 1), banco: "", condicao: "", cheque: "", vencimento: "", valor: 0 });
    renderParcelas(); updateContratoPreview(); touchProjeto();
  });

  document.getElementById("con-btn-ir-orc")?.addEventListener("click", () => setActiveTab("orcamento"));

  document.getElementById("con-btn-reset-cl")?.addEventListener("click", () => {
    con.clausulas = cloneJson(state.config?.contratoPadrao?.clausulas || []);
    renderClausulas(); updateContratoPreview(); touchProjeto();
  });

  document.getElementById("con-btn-pdf")?.addEventListener("click", () => gerarContratoComValidacao("pdf"));
  document.getElementById("con-btn-docx")?.addEventListener("click", () => gerarContratoComValidacao("docx"));
}

async function gerarContratoComValidacao(formato) {
  const con = state.projeto.contrato || {};
  const faltando = [];
  if (!String(con.nome || "").trim()) faltando.push("Nome");
  if (!String(con.cpf || "").trim()) faltando.push("CPF");
  if (!String(con.endereco || "").trim()) faltando.push("Endereço");
  if (!String(con.cidade || "").trim()) faltando.push("Cidade");
  if (!String(con.uf || "").trim()) faltando.push("UF");
  if (!String(con.celular || "").trim()) faltando.push("Celular");

  if (faltando.length > 0) {
    openConfirmModal({
      title: "Campos recomendados em branco",
      msg: `Os seguintes campos do cliente estão vazios: ${faltando.join(", ")}. Deseja gerar o contrato mesmo assim?`,
      okLabel: "Gerar mesmo assim",
      onOk: () => executarGeracaoDocumento("contrato", formato)
    });
    return;
  }
  return executarGeracaoDocumento("contrato", formato);
}

async function executarGeracaoDocumento(tipo, formato) {
  if (!state.serverMode) {
    emit("toast", { msg: "Disponível apenas com o servidor local ativo.", type: "warn" });
    return;
  }
  try {
    const res = tipo === "orcamento"
      ? await gerarOrcamentoAPI(state.projeto, formato)
      : await gerarContratoAPI(state.projeto, formato);
    if (!res.ok) {
      emit("toast", { msg: res.error || "Falha ao gerar arquivo.", type: "err" });
      return;
    }
    const arqs = res.arquivos || [];
    const first = arqs[0];
    if (first?.localPath) {
      const dl = `/api/download-arquivo?path=${encodeURIComponent(first.localPath)}`;
      const a = document.createElement("a");
      a.href = dl;
      a.download = first.filename || "documento";
      a.click();
    }
    mostrarResultadoDocumentoModal(tipo === "orcamento" ? "Orçamento gerado" : "Contrato gerado", arqs);
  } catch (err) {
    emit("toast", { msg: "Erro ao gerar documento: " + err.message, type: "err" });
  }
}

function mostrarResultadoDocumentoModal(titulo, arquivos) {
  const backdrop = document.getElementById("modal-doc-result");
  const titleEl = document.getElementById("modal-doc-title");
  const msgEl = document.getElementById("modal-doc-msg");
  const actsEl = document.getElementById("modal-doc-actions");
  if (!backdrop || !titleEl || !msgEl || !actsEl) return;

  const first = arquivos[0] || {};
  titleEl.textContent = titulo;
  msgEl.innerHTML = arquivos.map(a => `
    <div class="doc-result-item">
      <div><b>Arquivo:</b> ${escapeHtml(a.filename || "")}</div>
      <div><b>Pasta do projeto:</b> ${escapeHtml(a.localPath || "")}</div>
      ${a.driveOk
        ? `<div style="color:var(--success);margin-top:4px;"><b>Salvo na pasta do projeto e no Drive:</b> ${escapeHtml(a.drivePath)}</div>`
        : `<div style="color:var(--warning);margin-top:4px;"><b>Aviso Drive:</b> ${escapeHtml(a.driveErro || "não copiado")}</div>`}
    </div>`).join("");

  actsEl.innerHTML = `
    ${first.localPath ? `<button type="button" class="btn-outline" id="dr-open-file">Abrir arquivo</button>` : ""}
    <button type="button" class="btn-outline" id="dr-open-proj">Abrir pasta do projeto</button>
    ${first.driveOk && first.driveDir ? `<button type="button" class="btn-outline" id="dr-open-drive">Abrir pasta do Drive</button>` : ""}
    <button type="button" class="btn-primary" id="dr-close">Fechar</button>`;

  backdrop.classList.add("open");
  document.getElementById("dr-open-file")?.addEventListener("click", () => abrirCaminhoNoSistema(first.localPath));
  document.getElementById("dr-open-proj")?.addEventListener("click", () => abrirPastaProjeto());
  document.getElementById("dr-open-drive")?.addEventListener("click", () => abrirCaminhoNoSistema(first.driveDir));
  document.getElementById("dr-close")?.addEventListener("click", () => backdrop.classList.remove("open"));
}

// =============================================================================
// Modal de Configurações (config.json)
// =============================================================================

let cfgDraft = null;
let cfgPane = "empresa";
let cfgDriveMeta = { driveExiste: false, drivePaiExiste: false };

export async function openConfigModal() {
  const backdrop = document.getElementById("modal-config");
  if (!backdrop) return;
  try {
    const res = await carregarConfigAPI();
    if (res.ok && res.config) {
      state.config = res.config;
      cfgDraft = cloneJson(res.config);
      cfgDriveMeta = { driveExiste: Boolean(res.driveExiste), drivePaiExiste: Boolean(res.drivePaiExiste) };
    }
  } catch {
    cfgDraft = cloneJson(state.config || {});
  }
  renderConfigBody();
  backdrop.classList.add("open");
}

function renderConfigBody() {
  const body = document.getElementById("cfg-body");
  if (!body || !cfgDraft) return;
  document.querySelectorAll(".cfg-tab").forEach(t => t.classList.toggle("active", t.dataset.cfgPane === cfgPane));

  const emp = cfgDraft.empresa || (cfgDraft.empresa = {});
  const conta = cfgDraft.conta || (cfgDraft.conta = {});
  const drive = cfgDraft.drive || (cfgDraft.drive = {});
  const num = cfgDraft.numeracao || (cfgDraft.numeracao = {});
  const orcP = cfgDraft.orcamentoPadrao || (cfgDraft.orcamentoPadrao = {});
  const conP = cfgDraft.contratoPadrao || (cfgDraft.contratoPadrao = {});

  if (cfgPane === "empresa") {
    body.innerHTML = `
      <div class="doc-card">
        <div class="doc-card-head"><span>Dados da Empresa</span></div>
        <div class="doc-grid-2">
          <label class="fld"><span>Nome Fantasia</span><input type="text" id="cfg-emp-fant" value="${escapeHtml(emp.nomeFantasia || "")}"></label>
          <label class="fld"><span>Razão Social</span><input type="text" id="cfg-emp-raz" value="${escapeHtml(emp.razaoSocial || "")}"></label>
        </div>
        <div class="doc-grid-3">
          <label class="fld"><span>CNPJ</span><input type="text" id="cfg-emp-cnpj" value="${escapeHtml(emp.cnpj || "")}"></label>
          <label class="fld"><span>Telefone</span><input type="text" id="cfg-emp-tel" value="${escapeHtml(emp.telefone || "")}"></label>
          <label class="fld"><span>Arquivo Logo Padrão</span><input type="text" id="cfg-emp-logo" value="${escapeHtml(emp.logoPadrao || "")}"></label>
        </div>
        <div class="doc-grid-2">
          <label class="fld"><span>Endereço</span><input type="text" id="cfg-emp-end" value="${escapeHtml(emp.endereco || "")}"></label>
          <label class="fld"><span>Bairro</span><input type="text" id="cfg-emp-bai" value="${escapeHtml(emp.bairro || "")}"></label>
        </div>
        <div class="doc-grid-3">
          <label class="fld"><span>Cidade</span><input type="text" id="cfg-emp-cid" value="${escapeHtml(emp.cidade || "")}"></label>
          <label class="fld"><span>UF</span><input type="text" id="cfg-emp-uf" maxlength="2" value="${escapeHtml(emp.uf || "")}"></label>
          <label class="fld"><span>Cidade/Estado no Banner</span><input type="text" id="cfg-emp-ban" value="${escapeHtml(emp.cidadeEstadoBanner || "")}"></label>
        </div>
      </div>

      <div class="doc-card">
        <div class="doc-card-head"><span>Dados Bancários e PIX (Rodapé do Contrato)</span></div>
        <div class="doc-grid-3">
          <label class="fld" style="grid-column: span 2;"><span>Banco</span><input type="text" id="cfg-cta-banco" value="${escapeHtml(conta.banco || "")}"></label>
          <label class="fld"><span>Agência</span><input type="text" id="cfg-cta-ag" value="${escapeHtml(conta.agencia || "")}"></label>
        </div>
        <div class="doc-grid-3">
          <label class="fld"><span>Conta</span><input type="text" id="cfg-cta-num" value="${escapeHtml(conta.conta || "")}"></label>
          <label class="fld"><span>CNPJ Titular</span><input type="text" id="cfg-cta-cnpj" value="${escapeHtml(conta.cnpj || "")}"></label>
          <label class="fld"><span>Razão Social Conta</span><input type="text" id="cfg-cta-raz" value="${escapeHtml(conta.razaoSocial || "")}"></label>
        </div>
        <label class="fld"><span>Chave / Texto PIX</span><input type="text" id="cfg-cta-pix" value="${escapeHtml(conta.pix || "")}"></label>
      </div>`;

    const bind = (id, obj, k) => document.getElementById(id)?.addEventListener("input", e => { obj[k] = e.target.value; });
    bind("cfg-emp-fant", emp, "nomeFantasia");
    bind("cfg-emp-raz", emp, "razaoSocial");
    bind("cfg-emp-cnpj", emp, "cnpj");
    bind("cfg-emp-tel", emp, "telefone");
    bind("cfg-emp-logo", emp, "logoPadrao");
    bind("cfg-emp-end", emp, "endereco");
    bind("cfg-emp-bai", emp, "bairro");
    bind("cfg-emp-cid", emp, "cidade");
    bind("cfg-emp-uf", emp, "uf");
    bind("cfg-emp-ban", emp, "cidadeEstadoBanner");
    bind("cfg-cta-banco", conta, "banco");
    bind("cfg-cta-ag", conta, "agencia");
    bind("cfg-cta-num", conta, "conta");
    bind("cfg-cta-cnpj", conta, "cnpj");
    bind("cfg-cta-raz", conta, "razaoSocial");
    bind("cfg-cta-pix", conta, "pix");
  } else if (cfgPane === "drive") {
    body.innerHTML = `
      <div class="doc-card">
        <div class="doc-card-head"><span>Cópia Automática no Google Drive Desktop</span></div>
        <label class="fld">
          <span>Pasta Base no Google Drive (ex.: G:\\Meu Drive\\Clientes)</span>
          <input type="text" id="cfg-drv-pasta" value="${escapeHtml(drive.pastaBase || "")}">
        </label>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <span id="cfg-drv-status" class="doc-alert ${cfgDriveMeta.driveExiste ? "ok" : "warn"}" style="flex:1;">
            ${cfgDriveMeta.driveExiste ? "Pasta do Drive encontrada e pronta." : "Pasta ainda não existe neste caminho."}
          </span>
          ${(!cfgDriveMeta.driveExiste && cfgDriveMeta.drivePaiExiste) ? `<button type="button" class="btn-outline btn-sm" id="cfg-btn-criar-drv">Criar pasta no Drive</button>` : ""}
        </div>
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;">
          <input type="checkbox" id="cfg-drv-auto" ${drive.copiarAutomaticamente !== false ? "checked" : ""}>
          <span>Copiar automaticamente PDFs de Detalhamento, Orçamento e Contrato para o Drive</span>
        </label>
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;">
          <input type="checkbox" id="cfg-drv-ano" ${drive.subpastaAno !== false ? "checked" : ""}>
          <span>Organizar em subpastas &lt;Ano&gt;\\&lt;Cliente&gt;</span>
        </label>
      </div>

      <div class="doc-card">
        <div class="doc-card-head"><span>Numeração Sequencial e Local</span></div>
        <div class="doc-grid-2">
          <label class="fld">
            <span>Último Pedido nº utilizado</span>
            <input type="number" min="0" id="cfg-ult-ped" value="${escapeHtml(String(num.ultimoPedido || 0))}">
          </label>
          <label class="fld">
            <span>Local padrão na assinatura</span>
            <input type="text" id="cfg-loc-ass" value="${escapeHtml(conP.localAssinatura || "")}">
          </label>
        </div>
      </div>`;

    document.getElementById("cfg-drv-pasta")?.addEventListener("input", e => { drive.pastaBase = e.target.value; });
    document.getElementById("cfg-drv-auto")?.addEventListener("change", e => { drive.copiarAutomaticamente = e.target.checked; });
    document.getElementById("cfg-drv-ano")?.addEventListener("change", e => { drive.subpastaAno = e.target.checked; });
    document.getElementById("cfg-ult-ped")?.addEventListener("input", e => { num.ultimoPedido = parseInt(e.target.value || "0", 10) || 0; });
    document.getElementById("cfg-loc-ass")?.addEventListener("input", e => { conP.localAssinatura = e.target.value; });
    document.getElementById("cfg-btn-criar-drv")?.addEventListener("click", async () => {
      const r = await criarPastaDriveAPI(drive.pastaBase);
      if (r.ok) {
        cfgDriveMeta.driveExiste = true;
        renderConfigBody();
        emit("toast", { msg: "Pasta do Drive criada: " + r.pastaBase, type: "ok" });
      } else {
        emit("toast", { msg: r.error || "Erro ao criar pasta.", type: "err" });
      }
    });
  } else {
    body.innerHTML = `
      <div class="doc-card">
        <div class="doc-card-head"><span>Padrão de Validade e OBS do Orçamento</span></div>
        <label class="fld" style="max-width:180px;">
          <span>Validade padrão (dias)</span>
          <input type="number" min="1" id="cfg-orc-val" value="${escapeHtml(String(orcP.validadeDias || 7))}">
        </label>
        <div id="cfg-orc-obs" class="doc-check-list"></div>
      </div>
      <div class="doc-card">
        <div class="doc-card-head"><span>Cláusulas Padrão do Contrato (a–r)</span></div>
        <div id="cfg-con-cl" class="doc-check-list"></div>
      </div>`;

    document.getElementById("cfg-orc-val")?.addEventListener("input", e => { orcP.validadeDias = parseInt(e.target.value || "7", 10) || 7; });
    const oBox = document.getElementById("cfg-orc-obs");
    if (oBox) {
      oBox.innerHTML = (orcP.obsItens || []).map((o, i) => `
        <div class="doc-check-row">
          <input type="checkbox" class="cfg-o-c" data-i="${i}" ${o.ativo !== false ? "checked" : ""}>
          <textarea class="cfg-o-t" data-i="${i}">${escapeHtml(o.texto || "")}</textarea>
        </div>`).join("");
      oBox.querySelectorAll(".cfg-o-c").forEach(c => c.addEventListener("change", () => { orcP.obsItens[Number(c.dataset.i)].ativo = c.checked; }));
      oBox.querySelectorAll(".cfg-o-t").forEach(t => t.addEventListener("input", () => { orcP.obsItens[Number(t.dataset.i)].texto = t.value; }));
    }
    const cBox = document.getElementById("cfg-con-cl");
    if (cBox) {
      cBox.innerHTML = (conP.clausulas || []).map((cl, i) => `
        <div class="doc-check-row">
          <input type="checkbox" class="cfg-c-c" data-i="${i}" ${cl.ativa !== false ? "checked" : ""}>
          <span style="min-width:22px;font-weight:700;padding-top:6px;">${escapeHtml(cl.letra || "")})</span>
          <textarea class="cfg-c-t" data-i="${i}">${escapeHtml(cl.texto || "")}</textarea>
        </div>`).join("");
      cBox.querySelectorAll(".cfg-c-c").forEach(c => c.addEventListener("change", () => { conP.clausulas[Number(c.dataset.i)].ativa = c.checked; }));
      cBox.querySelectorAll(".cfg-c-t").forEach(t => t.addEventListener("input", () => { conP.clausulas[Number(t.dataset.i)].texto = t.value; }));
    }
  }
}

// =============================================================================
// Troca de Abas & Inicialização
// =============================================================================

export function setActiveTab(tab) {
  state.activeTab = tab === "orcamento" || tab === "contrato" ? tab : "detalhamento";
  const shell = document.querySelector(".app-shell");
  const detView = document.getElementById("detalhamento-view");
  const vOrc = document.getElementById("view-orcamento");
  const vCon = document.getElementById("view-contrato");
  const btnExp = document.getElementById("btn-exportar-pdf");
  const topTitle = document.getElementById("topbar-title");

  const isDet = state.activeTab === "detalhamento";
  shell?.classList.toggle("tab-doc", !isDet);
  detView?.classList.toggle("hidden", !isDet);
  vOrc?.classList.toggle("hidden", state.activeTab !== "orcamento");
  vCon?.classList.toggle("hidden", state.activeTab !== "contrato");
  if (btnExp) btnExp.style.display = isDet ? "" : "none";

  const titles = {
    detalhamento: "Detalhamento",
    orcamento: "Orçamento",
    contrato: "Contrato"
  };
  if (topTitle) topTitle.textContent = titles[state.activeTab] || "Detalhamento";

  document.querySelectorAll(".nav-item[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === state.activeTab));

  if (state.activeTab === "orcamento") renderOrcamento();
  else if (state.activeTab === "contrato") renderContrato();
}

export async function initDocumentos() {
  if (state.serverMode) {
    try {
      const res = await carregarConfigAPI();
      if (res.ok && res.config) state.config = res.config;
    } catch { /* ignore */ }
  }
  ensureDocStructures();

  document.querySelectorAll(".nav-item[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => setActiveTab(btn.dataset.tab));
  });

  document.getElementById("btn-config")?.addEventListener("click", openConfigModal);
  const closeCfg = () => document.getElementById("modal-config")?.classList.remove("open");
  document.getElementById("btn-cfg-close-x")?.addEventListener("click", closeCfg);
  document.getElementById("btn-cfg-cancel")?.addEventListener("click", closeCfg);

  document.querySelectorAll(".cfg-tab").forEach(t => {
    t.addEventListener("click", () => {
      cfgPane = t.dataset.cfgPane;
      renderConfigBody();
    });
  });

  document.getElementById("btn-cfg-save")?.addEventListener("click", async () => {
    if (!cfgDraft) return;
    try {
      const res = await salvarConfigAPI(cfgDraft);
      if (res.ok) {
        state.config = res.config;
        closeCfg();
        if (state.activeTab === "orcamento") renderOrcamento();
        if (state.activeTab === "contrato") renderContrato();
        emit("toast", { msg: "Configurações salvas em config.json.", type: "ok" });
      } else {
        emit("toast", { msg: res.error || "Erro ao salvar configurações.", type: "err" });
      }
    } catch (err) {
      emit("toast", { msg: "Erro ao salvar configurações: " + err.message, type: "err" });
    }
  });
}
