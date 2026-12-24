/* Módulos de Gestão: Controle de Comissões & Atividades por Cliente (estilo Monday.com) */

import { state, emit } from "./estado.js";
import { EMPRESAS_ORIGEM_PADRAO, escapeHtml, getEmpresasOrigemOptions, getEmpresaTagMeta, iconSvg, resolverEmpresaFalada, round2 } from "./utils.js";
import {
  listarComissoesAPI,
  salvarComissaoAPI,
  excluirComissaoAPI,
  listarAtividadesAPI,
  salvarAtividadeAPI,
  excluirAtividadeAPI,
  listarProjetosComValoresAPI,
  salvarConfigAPI
} from "./api.js";
import { cloudListMembros } from "./cloud.js";

export const DEFAULT_EMPRESAS_COMISSAO = [
  "DF Móveis Planejado",
  "Studio G Móveis Planejado",
  "Marcenaria Detalhe",
  "Wendy-Projetos",
  "Serviço de Design-Jack"
];

const MESES_ABREV = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const MESES_NOME = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];

const STATUS_ORDER = ["a_fazer", "fazendo", "aguardando", "urgente", "concluido"];
const STATUS_ATIV = {
  a_fazer: { label: "A fazer", color: "#475569", bg: "#f1f5f9", bar: "#64748b" },
  fazendo: { label: "Fazendo", color: "#1d4ed8", bg: "#dbeafe", bar: "#2563eb" },
  aguardando: { label: "Aguardando", color: "#b45309", bg: "#fef3c7", bar: "#d97706" },
  urgente: { label: "Urgente", color: "#b91c1c", bg: "#fee2e2", bar: "#dc2626" },
  concluido: { label: "Concluído", color: "#15803d", bg: "#dcfce7", bar: "#16a34a" }
};

const PRIO_ORDER = ["alta", "media", "baixa"];
const PRIO_META = {
  alta: { label: "Alta", color: "#b91c1c", bg: "#fee2e2" },
  media: { label: "Média", color: "#b45309", bg: "#fef3c7" },
  baixa: { label: "Baixa", color: "#475569", bg: "#f1f5f9" }
};

const GROUP_PALETTE = ["#2563eb", "#0891b2", "#7c3aed", "#b00a28", "#059669", "#d97706", "#4f46e5", "#db2777"];

const comState = {
  items: [],
  loaded: false,
  loading: false,
  ano: 2026,
  mes: 12, // 1..12 ou 0 para Painel Anual
  modoMes: "venda", // 'venda' | 'recebimento'
  anualMetric: "comissao", // 'comissao' | 'venda'
  filtroEmpresa: "todas",
  filtroUsuario: "todos",
  membros: [],
  projetosCache: [],
  formOpen: false,
  editingItem: null,
  empModalOpen: false,
  puxarModalOpen: false
};

const ativState = {
  items: [],
  loaded: false,
  loading: false,
  projetosCache: [],
  groupBy: "cliente", // 'cliente' | 'status' | 'empresa'
  viewMode: (() => { try { return localStorage.getItem("ed_ativ_view_mode") || "cards"; } catch { return "cards"; } })(),
  filtroEmpresa: "todas",
  search: "",
  kpiFilter: "todas", // 'todas' | 'abertas' | 'urgentes' | 'fazendo' | 'atrasadas' | 'concluidas'
  showConcluidas: false,
  collapsedGroups: new Set(),
  quickCliente: "",
  quickEmpresa: "",
  quickStatus: "a_fazer",
  editingItem: null,
  listModalOpen: false,
  listModalEmpresa: "todas",
  listModalCliente: "",
  listModalUrgentes: false,
  voiceAutoSave: localStorage.getItem("ed_voice_auto_save") !== "0",
  isListening: false,
  recognition: null
};

function stopVoiceRecognition() {
  if (ativState.recognition) {
    try { ativState.recognition.stop(); } catch { /* ignore */ }
    ativState.recognition = null;
  }
  ativState.isListening = false;
  const btn = document.getElementById("ativ-btn-mic");
  if (btn) {
    btn.classList.remove("recording");
    btn.innerHTML = `${iconSvg("mic")}<span>Falar</span>`;
  }
}

export function parseComandoVozPendencia(textoBruto, projetos = [], empresasOpts = null) {
  const raw = String(textoBruto || "").trim();
  const norm = normKey(raw);
  const out = {
    acao: "criar",
    somenteUrgentes: false,
    titulo: raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : "",
    cliente: "",
    empresa: "",
    projetoId: null,
    status: "a_fazer",
    prioridade: "media",
    dataRecebimento: hojeISO(),
    prazo: null
  };
  if (!norm) return out;

  // 0) Intenção de gerar lista/resumo de pendências (ex.: "faça uma lista de coisas pendentes da df")
  const isListaPedido =
    /\b(faca|faz|fazer|gera|gerar|monta|montar|cria|criar|mostra|mostrar|listar|liste|resumo|relatorio|ver|quais|me\s+passa|manda|enviar)\b.*\b(pendencia|pendencias|pendente|pendentes|tarefas|coisas\s+pendentes|projetos\s+pendentes|lista\s+(?:de\s+(?:pendencias|tarefas|coisas\s+pendentes|projetos\s+pendentes)|da\s+|do\s+|dos\s+meus|das\s+minhas|de\s+hoje|urgente))\b/.test(norm)
    || /^\s*(lista|resumo|pendencias)\b(?!\s+de\s+(?:ferragens|compras|materiais|vidros|led|pecas|cortes|acessorios))/.test(norm);
  if (isListaPedido) {
    out.acao = "listar";
    out.somenteUrgentes = /\burgent/.test(norm);
  }

  // 1) Status / Prioridade
  if (/\b(urgente|urgencia|pra ontem|prioridade alta|super urgente)\b/.test(norm)) {
    out.status = "urgente";
    out.prioridade = "alta";
  } else if (/\b(aguardando|esperando|pendente de resposta)\b/.test(norm)) {
    out.status = "aguardando";
  } else if (/\b(fazendo|em andamento)\b/.test(norm)) {
    out.status = "fazendo";
  } else if (/\b(prioridade baixa|sem pressa)\b/.test(norm)) {
    out.prioridade = "baixa";
  }

  // 2) Recebimento e Prazo natural (pt-BR)
  const hoje = new Date();
  hoje.setHours(0, 0, 0, 0);
  const fmtIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  out.dataRecebimento = fmtIso(hoje);
  let normParaPrazo = norm;
  if (/\brecebid?[oa]?\s+ontem\b/.test(norm)) {
    const dRec = new Date(hoje);
    dRec.setDate(dRec.getDate() - 1);
    out.dataRecebimento = fmtIso(dRec);
    normParaPrazo = norm.replace(/\brecebid?[oa]?\s+ontem\b/g, " ");
  } else if (/\brecebid?[oa]?\s+hoje\b/.test(norm)) {
    normParaPrazo = norm.replace(/\brecebid?[oa]?\s+hoje\b/g, " ");
  }
  if (/\bdepois de amanha\b/.test(normParaPrazo)) {
    const d = new Date(hoje); d.setDate(d.getDate() + 2); out.prazo = fmtIso(d);
  } else if (/\bamanha\b/.test(normParaPrazo)) {
    const d = new Date(hoje); d.setDate(d.getDate() + 1); out.prazo = fmtIso(d);
  } else if (/\bhoje\b/.test(normParaPrazo)) {
    out.prazo = fmtIso(hoje);
  } else {
    const mDate = normParaPrazo.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
    const mDia = normParaPrazo.match(/\bdia\s+(\d{1,2})\b/);
    if (mDate) {
      const dd = Number(mDate[1]);
      const mm = Number(mDate[2]);
      let yy = mDate[3] ? Number(mDate[3]) : hoje.getFullYear();
      if (yy < 100) yy += 2000;
      if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
        out.prazo = `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
      }
    } else if (mDia) {
      const dd = Number(mDia[1]);
      if (dd >= 1 && dd <= 31) {
        const d = new Date(hoje.getFullYear(), hoje.getMonth(), dd);
        if (d < hoje) d.setMonth(d.getMonth() + 1);
        out.prazo = fmtIso(d);
      }
    } else {
      const diasSem = { domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6 };
      for (const [nomeDia, dow] of Object.entries(diasSem)) {
        if (new RegExp(`\\b${nomeDia}(?:-feira|\\s+feira)?\\b`).test(normParaPrazo)) {
          let diff = (dow - hoje.getDay() + 7) % 7;
          if (diff === 0) diff = 7;
          const d = new Date(hoje); d.setDate(d.getDate() + diff);
          out.prazo = fmtIso(d);
          break;
        }
      }
    }
  }

  // 3) Cliente (match por nome completo ou primeiro nome contra projetos existentes)
  const words = norm.split(/[^a-z0-9]+/).filter(Boolean);
  let bestProj = null;
  let bestScore = 0;
  for (const p of (projetos || [])) {
    const pName = String(p.cliente || "").trim();
    const pNorm = normKey(pName);
    if (!pNorm) continue;
    if (norm.includes(pNorm) && pNorm.length > bestScore) {
      bestProj = p;
      bestScore = pNorm.length + 100;
      continue;
    }
    const pTokens = pNorm.split(/\s+/).filter(t => t.length >= 3);
    if (pTokens.length) {
      const first = pTokens[0];
      const aliases = [first];
      // Apelidos comuns (ani <-> anny)
      if (first === "ani") aliases.push("anny", "anne", "any");
      if (first === "anny") aliases.push("ani", "any");
      for (const al of aliases) {
        if (words.includes(al) && al.length > bestScore) {
          bestProj = p;
          bestScore = al.length;
        }
      }
    }
  }
  if (bestProj) {
    out.cliente = bestProj.cliente;
    out.projetoId = state.cloudMode ? bestProj.id : (bestProj.projetoId || null);
    if (bestProj.empresa) out.empresa = bestProj.empresa;
  } else {
    // Fallback se falar "cliente <nome>"
    const mCli = raw.match(/\bcliente\s+([A-Za-zÀ-ÿ]+(?:\s+[A-Za-zÀ-ÿ]+)?)/i);
    if (mCli) out.cliente = mCli[1].trim();
  }

  // 4) Empresa / Origem falada (sobrepõe herança do cliente se mencionada explicitamente)
  const empFalada = resolverEmpresaFalada(norm, empresasOpts || getEmpresasOrigemOptions(state.config));
  if (empFalada) {
    out.empresa = empFalada;
  }

  return out;
}

// =============================================================================
// Helpers
// =============================================================================

function normKey(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function fmtBRL(v) {
  const n = Number(v || 0);
  const abs = Math.abs(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 ? "-R$ " : "R$ ") + abs;
}

function fmtPct(v) {
  return `${Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 })}%`;
}

function parseNumBR(val) {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  const s = String(val ?? "").trim();
  if (!s) return 0;
  if (s.includes(",") && s.includes(".")) return parseFloat(s.replace(/\./g, "").replace(",", ".")) || 0;
  if (s.includes(",")) return parseFloat(s.replace(",", ".")) || 0;
  return parseFloat(s) || 0;
}

function calcMesSeguinte(ano, mes) {
  const a = Number(ano) || 2026;
  const m = Number(mes) || 1;
  return m >= 12 ? { ano: a + 1, mes: 1 } : { ano: a, mes: m + 1 };
}

function hojeISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function hojeDDMMYYYY() {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
}

function maskDataInput(v) {
  const d = String(v || "").replace(/\D/g, "").slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

function parseDDMMYYYY(s) {
  const m = String(s || "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const dia = Number(m[1]);
  const mes = Number(m[2]);
  const ano = Number(m[3]);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31 || ano < 2000 || ano > 2100) return null;
  return { dia, mes, ano };
}

function fmtPrazoCurto(iso) {
  if (!iso) return "";
  const m = String(iso).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  return `${m[3]}/${m[2]}`;
}

export function diffDiasISO(isoStart, isoEnd) {
  const m1 = String(isoStart || "").slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const m2 = String(isoEnd || "").slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m1 || !m2) return null;
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.round((t2 - t1) / 86400000);
}

function resolverDataRecebimento(it) {
  if (!it?.data_recebimento) return "";
  return String(it.data_recebimento).slice(0, 10);
}

function fmtControlePrazoSub(it, hojeStr) {
  if (!it?.prazo || it.status === "concluido") return "";
  const d = diffDiasISO(hojeStr, String(it.prazo).slice(0, 10));
  if (d === null) return "";
  if (d < 0) return ` • atrasada ${Math.abs(d)}d`;
  if (d === 0) return " • hoje";
  return d === 1 ? " • falta 1d" : ` • faltam ${d}d`;
}

function isPrazoAtrasadoOuHoje(item) {
  if (!item.prazo || item.status === "concluido") return false;
  return String(item.prazo).slice(0, 10) <= hojeISO();
}

function isPrazoAtrasado(item) {
  if (!item.prazo || item.status === "concluido") return false;
  return String(item.prazo).slice(0, 10) < hojeISO();
}

function isAdminUser() {
  return Boolean(state.cloudMode && state.cloudMember?.papel === "admin");
}

function getEmpresas() {
  const arr = state.config?.empresasComissao;
  if (Array.isArray(arr) && arr.length) return arr;
  return DEFAULT_EMPRESAS_COMISSAO;
}

function groupColorFor(str) {
  let h = 0;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return GROUP_PALETTE[Math.abs(h) % GROUP_PALETTE.length];
}

function csvCell(val) {
  const s = String(val ?? "").replace(/"/g, '""');
  return `"${s}"`;
}

function downloadCsv(filename, rows) {
  const content = "\uFEFF" + rows.map(r => r.map(csvCell).join(";")).join("\r\n");
  const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// =============================================================================
// Badges na barra lateral & integração com Meus Clientes
// =============================================================================

export function updateSidebarGestaoBadges() {
  const mPill = document.getElementById("nav-month-comissoes");
  if (mPill) {
    mPill.textContent = comState.mes === 0 ? "Anual" : (MESES_ABREV[comState.mes - 1] || "Dez");
  }
  const badge = document.getElementById("nav-badge-atividades");
  if (badge) {
    const abertas = ativState.items.filter(x => x.status !== "concluido").length;
    if (abertas > 0) {
      badge.textContent = abertas > 99 ? "99+" : String(abertas);
      badge.style.display = "inline-flex";
    } else {
      badge.style.display = "none";
    }
  }
}

export async function refreshGestaoBadges() {
  updateSidebarGestaoBadges();
  try {
    const items = await listarAtividadesAPI();
    ativState.items = Array.isArray(items) ? items : [];
    ativState.loaded = true;
    updateSidebarGestaoBadges();
  } catch { /* silent on boot */ }
}

export async function getOpenTaskCountsByClient() {
  if (!ativState.loaded) {
    try {
      const items = await listarAtividadesAPI();
      ativState.items = Array.isArray(items) ? items : [];
      ativState.loaded = true;
      updateSidebarGestaoBadges();
    } catch {
      return { byId: {}, byName: {} };
    }
  }
  const byId = {};
  const byName = {};
  for (const it of ativState.items) {
    if (it.status === "concluido") continue;
    if (it.projeto_id) byId[it.projeto_id] = (byId[it.projeto_id] || 0) + 1;
    const k = normKey(it.cliente);
    if (k) byName[k] = (byName[k] || 0) + 1;
  }
  return { byId, byName };
}

export function abrirAtividadesParaCliente(clienteNome) {
  ativState.search = String(clienteNome || "").trim();
  ativState.groupBy = "cliente";
  ativState.kpiFilter = "todas";
  document.getElementById("tab-atividades")?.click();
}

// =============================================================================
// MÓDULO A — CONTROLE DE COMISSÕES
// =============================================================================

async function loadComissoesData(force = false) {
  if (comState.loading) return;
  if (comState.loaded && !force) return;
  comState.loading = true;
  try {
    const [items, projs] = await Promise.all([
      listarComissoesAPI(),
      listarProjetosComValoresAPI().catch(() => [])
    ]);
    comState.items = Array.isArray(items) ? items : [];
    comState.projetosCache = Array.isArray(projs) ? projs : [];
    if (isAdminUser()) {
      try {
        const mems = await cloudListMembros();
        comState.membros = Array.isArray(mems) ? mems : [];
      } catch { /* ignore */ }
    }
    comState.loaded = true;
  } catch (err) {
    emit("toast", { msg: "Erro ao carregar comissões: " + (err?.message || err), type: "err" });
  } finally {
    comState.loading = false;
  }
}

function getFilteredBaseComissoes() {
  return comState.items.filter(it => {
    if (comState.filtroEmpresa !== "todas" && it.empresa !== comState.filtroEmpresa) return false;
    if (isAdminUser() && comState.filtroUsuario !== "todos" && it.user_id !== comState.filtroUsuario) return false;
    return true;
  });
}

function getAnosDisponiveis() {
  const s = new Set([2025, 2026, 2027, new Date().getFullYear()]);
  for (const it of comState.items) {
    if (it.ano_venda) s.add(Number(it.ano_venda));
    if (it.ano_recebimento) s.add(Number(it.ano_recebimento));
  }
  return Array.from(s).sort((a, b) => a - b);
}

function buildComFormHtml(item) {
  const isEdit = Boolean(item?.id);
  const empresas = getEmpresas();
  const empAtual = item?.empresa || empresas[0] || "DF Móveis Planejado";
  const allEmp = empresas.includes(empAtual) ? empresas : [empAtual, ...empresas];
  const anoV = Number(item?.ano_venda || (comState.mes > 0 ? comState.ano : new Date().getFullYear()));
  const mesV = Number(item?.mes_venda || (comState.mes > 0 ? comState.mes : new Date().getMonth() + 1));
  const seg = calcMesSeguinte(anoV, mesV);
  const anoR = Number(item?.ano_recebimento || seg.ano);
  const mesR = Number(item?.mes_recebimento || seg.mes);
  const dataV = item?.data_venda || `01/${String(mesV).padStart(2, "0")}/${anoV}`;
  const valPed = item?.valor_pedido !== undefined ? String(item.valor_pedido) : "";
  const pct = item?.percentual !== undefined ? String(item.percentual) : "2.5";
  const comPrev = round2(parseNumBR(valPed) * parseNumBR(pct) / 100);
  const cliOptions = comState.projetosCache.map(p => `<option value="${escapeHtml(p.cliente)}"></option>`).join("");
  const adminVend = isAdminUser()
    ? `<label class="fld">
        <span>Projetista / Dono</span>
        <select id="com-f-user">
          ${comState.membros.map(m => {
            const sel = (item?.user_id || state.cloudUser?.id) === m.user_id ? "selected" : "";
            return `<option value="${escapeHtml(m.user_id)}" data-nome="${escapeHtml(m.nome || m.email)}" ${sel}>${escapeHtml(m.nome || m.email)}</option>`;
          }).join("")}
        </select>
      </label>`
    : "";

  return `
    <div class="doc-card com-form-card">
      <div class="doc-card-head">
        <span>${isEdit ? "Editar Venda / Comissão" : "Nova Venda / Comissão"}</span>
        <button type="button" class="btn-outline btn-xs" id="com-f-close">${iconSvg("x")}<span>Fechar</span></button>
      </div>
      <div class="doc-grid-3">
        <label class="fld" style="grid-column: span 2;">
          <span>Cliente</span>
          <input type="text" id="com-f-cliente" list="com-clientes-dl" value="${escapeHtml(item?.cliente || "")}" placeholder="Ex.: Lazaro e Leticia">
          <datalist id="com-clientes-dl">${cliOptions}</datalist>
        </label>
        <label class="fld">
          <span>Empresa / Parceiro</span>
          <select id="com-f-empresa">
            ${allEmp.map(e => `<option value="${escapeHtml(e)}" ${e === empAtual ? "selected" : ""}>${escapeHtml(e)}</option>`).join("")}
          </select>
        </label>
      </div>
      <div class="doc-grid-4">
        <label class="fld">
          <span>Data da venda</span>
          <input type="text" id="com-f-data" value="${escapeHtml(dataV)}" placeholder="dd/mm/aaaa" maxlength="10">
        </label>
        <label class="fld">
          <span>Mês/Ano da venda</span>
          <div style="display:flex;gap:4px;">
            <select id="com-f-mes-v" style="flex:1;">
              ${MESES_ABREV.map((m, i) => `<option value="${i + 1}" ${i + 1 === mesV ? "selected" : ""}>${m}</option>`).join("")}
            </select>
            <input type="number" id="com-f-ano-v" value="${anoV}" min="2020" max="2040" style="width:74px;">
          </div>
        </label>
        <label class="fld">
          <span>Recebe em (mês seguinte)</span>
          <div style="display:flex;gap:4px;">
            <select id="com-f-mes-r" style="flex:1;">
              ${MESES_ABREV.map((m, i) => `<option value="${i + 1}" ${i + 1 === mesR ? "selected" : ""}>${m}</option>`).join("")}
            </select>
            <input type="number" id="com-f-ano-r" value="${anoR}" min="2020" max="2040" style="width:74px;">
          </div>
        </label>
        <label class="fld">
          <span>Status</span>
          <select id="com-f-status">
            <option value="a_receber" ${item?.status !== "recebida" ? "selected" : ""}>A receber</option>
            <option value="recebida" ${item?.status === "recebida" ? "selected" : ""}>Recebida</option>
          </select>
        </label>
      </div>
      <div class="doc-grid-4" style="align-items:end;">
        <label class="fld">
          <span>Valor do pedido (R$)</span>
          <input type="number" step="0.01" min="0" id="com-f-valor" value="${escapeHtml(valPed)}" placeholder="0,00">
        </label>
        <label class="fld">
          <span>% Comissão</span>
          <input type="number" step="0.1" min="0" max="100" id="com-f-pct" value="${escapeHtml(pct)}" placeholder="2,5">
        </label>
        <div class="com-preview-box">
          <span class="com-preview-lbl">Comissão calculada</span>
          <strong id="com-f-preview">${fmtBRL(comPrev)}</strong>
        </div>
        ${adminVend || `<label class="fld"><span>Observações</span><input type="text" id="com-f-obs" value="${escapeHtml(item?.observacoes || "")}" placeholder="Opcional"></label>`}
      </div>
      ${adminVend ? `<label class="fld"><span>Observações</span><input type="text" id="com-f-obs" value="${escapeHtml(item?.observacoes || "")}" placeholder="Opcional"></label>` : ""}
      <div class="modal-actions" style="margin-top:6px;">
        <button type="button" class="btn-outline btn-sm" id="com-f-cancel">Cancelar</button>
        <button type="button" class="btn-primary btn-sm" id="com-f-save">${isEdit ? "Salvar Alterações" : "Lançar Comissão"}</button>
      </div>
    </div>`;
}

function buildEmpresasModalHtml() {
  if (!comState.empModalOpen) return "";
  const emps = getEmpresas();
  return `
    <div class="modal-backdrop open" id="com-emp-modal">
      <div class="modal-box">
        <div class="modal-title">Empresas e Parceiros</div>
        <div class="modal-msg">Edite as empresas que aparecem no controle de comissões e no Painel Anual.</div>
        <div style="display:flex;gap:6px;margin-bottom:12px;">
          <input type="text" id="com-emp-new" placeholder="Nome da empresa ou parceiro" style="flex:1;">
          <button type="button" class="btn-primary btn-sm" id="com-emp-add">+ Adicionar</button>
        </div>
        <div class="com-emp-list">
          ${emps.map((e, i) => `
            <div class="com-emp-row">
              <span>${escapeHtml(e)}</span>
              <button type="button" class="btn-danger-outline btn-xs com-emp-del" data-i="${i}" title="Remover">${iconSvg("trash")}</button>
            </div>`).join("")}
        </div>
        <div class="modal-actions" style="margin-top:14px;">
          <button type="button" class="btn-primary btn-sm" id="com-emp-close">Concluir</button>
        </div>
      </div>
    </div>`;
}

function buildPuxarContratoModalHtml() {
  if (!comState.puxarModalOpen) return "";
  const projs = comState.projetosCache || [];
  return `
    <div class="modal-backdrop open" id="com-puxar-modal">
      <div class="modal-box modal-lg">
        <div class="modal-head-row">
          <div>
            <div class="hero-eyebrow" style="margin-bottom:2px;">INTEGRAÇÃO AUTOMÁTICA</div>
            <div class="modal-title">Puxar Venda de um Contrato</div>
          </div>
          <button type="button" class="btn-outline btn-sm" id="com-puxar-close">Fechar</button>
        </div>
        <div class="modal-msg" style="margin:8px 0 12px;">Clique em <b>Usar valor</b> para preencher cliente, data e valor final do contrato/orçamento automaticamente. Depois só ajuste a %.</div>
        <div class="com-puxar-list">
          ${projs.length
            ? projs.map((p, idx) => `
                <div class="com-puxar-row">
                  <div>
                    <div style="font-weight:700;color:var(--text);">${escapeHtml(p.cliente)}</div>
                    <div style="font-size:12px;color:var(--text-muted);">
                      ${p.dataFechamento ? `Data: ${escapeHtml(p.dataFechamento)} · ` : ""}Orçamento: ${fmtBRL(p.valorOrcamento)}
                    </div>
                  </div>
                  <div style="display:flex;align-items:center;gap:12px;">
                    <div style="text-align:right;">
                      <div style="font-size:11px;color:var(--text-muted);">Valor do Pedido</div>
                      <strong style="font-size:14px;color:var(--text);">${fmtBRL(p.valorPedido)}</strong>
                    </div>
                    <button type="button" class="btn-primary btn-sm com-puxar-pick" data-idx="${idx}">Usar valor</button>
                  </div>
                </div>`).join("")
            : `<div class="empty-state"><span>Nenhum projeto encontrado com valores ainda.</span></div>`}
        </div>
      </div>
    </div>`;
}

function buildPainelAnualHtml(baseItems) {
  const ano = comState.ano;
  const emps = Array.from(new Set([
    ...getEmpresas(),
    ...baseItems.filter(x => Number(x.ano_venda) === ano).map(x => x.empresa).filter(Boolean)
  ]));
  const isCom = comState.anualMetric === "comissao";
  const colTotals = Array(12).fill(0);
  let grandTotal = 0;

  const rowsHtml = emps.map(emp => {
    const cells = [];
    let rowSum = 0;
    for (let m = 1; m <= 12; m++) {
      const sum = baseItems
        .filter(x => Number(x.ano_venda) === ano && Number(x.mes_venda) === m && x.empresa === emp)
        .reduce((a, b) => a + Number(isCom ? b.valor_comissao : b.valor_pedido || 0), 0);
      rowSum += sum;
      colTotals[m - 1] += sum;
      cells.push(`<td class="num ${sum > 0 ? "has-val" : "zero"}">${sum > 0 ? sum.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—"}</td>`);
    }
    grandTotal += rowSum;
    return `<tr><td class="emp-col">${escapeHtml(emp)}</td>${cells.join("")}<td class="num tot-col">${fmtBRL(rowSum)}</td></tr>`;
  }).join("");

  return `
    <div class="doc-card">
      <div class="doc-card-head" style="flex-wrap:wrap;gap:8px;">
        <span>Painel Anual ${ano} — ${isCom ? "Comissões Geradas (R$)" : "Total de Vendas (R$)"}</span>
        <div class="seg-toggle">
          <button type="button" class="seg-btn ${isCom ? "active" : ""}" data-anual-m="comissao">Comissões</button>
          <button type="button" class="seg-btn ${!isCom ? "active" : ""}" data-anual-m="venda">Vendas</button>
        </div>
      </div>
      <div class="table-scroll">
        <table class="com-table com-anual-table">
          <thead>
            <tr>
              <th>Empresa</th>
              ${MESES_ABREV.map(m => `<th class="num">${m}</th>`).join("")}
              <th class="num">TOTAL</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
          <tfoot>
            <tr>
              <td>TOTAL GERAL</td>
              ${colTotals.map(v => `<td class="num">${v > 0 ? v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—"}</td>`).join("")}
              <td class="num">${fmtBRL(grandTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>`;
}

function exportarComissoesCsv(baseItems) {
  const ano = comState.ano;
  const isAnual = comState.mes === 0;
  const filtered = isAnual
    ? baseItems.filter(x => Number(x.ano_venda) === ano)
    : baseItems.filter(x => comState.modoMes === "recebimento"
      ? (Number(x.ano_recebimento) === ano && Number(x.mes_recebimento) === comState.mes)
      : (Number(x.ano_venda) === ano && Number(x.mes_venda) === comState.mes));
  const rows = [
    ["Data Venda", "Cliente", "Empresa", "Projetista", "Valor do Pedido", "% Comissão", "Valor Comissão", "Mês Venda", "Recebe em", "Status", "Observações"]
  ];
  for (const it of filtered) {
    rows.push([
      it.data_venda || "",
      it.cliente || "",
      it.empresa || "",
      it.vendedor_nome || "",
      Number(it.valor_pedido || 0).toFixed(2).replace(".", ","),
      Number(it.percentual || 0).toFixed(2).replace(".", ","),
      Number(it.valor_comissao || 0).toFixed(2).replace(".", ","),
      `${String(it.mes_venda).padStart(2, "0")}/${it.ano_venda}`,
      `${String(it.mes_recebimento).padStart(2, "0")}/${it.ano_recebimento}`,
      it.status === "recebida" ? "Recebida" : "A receber",
      it.observacoes || ""
    ]);
  }
  const tag = isAnual ? "Anual" : `${MESES_ABREV[comState.mes - 1]}_${comState.modoMes}`;
  downloadCsv(`Comissoes_${ano}_${tag}.csv`, rows);
  emit("toast", { msg: `Planilha Comissoes_${ano}_${tag}.csv baixada.`, type: "ok" });
}

export async function renderComissoes(forceReload = false) {
  const root = document.getElementById("view-comissoes");
  if (!root) return;
  if (!comState.loaded || forceReload) {
    root.innerHTML = `<div class="doc-page-container"><div class="empty-state"><span>Carregando controle de comissões...</span></div></div>`;
    await loadComissoesData(forceReload);
  }
  updateSidebarGestaoBadges();

  const isAdmin = isAdminUser();
  const baseItems = getFilteredBaseComissoes();
  const anos = getAnosDisponiveis();
  const empresas = Array.from(new Set([...getEmpresas(), ...comState.items.map(x => x.empresa).filter(Boolean)]));

  const isAnual = comState.mes === 0;
  const mesLabel = isAnual ? `Ano ${comState.ano}` : `${MESES_NOME[comState.mes - 1]}/${comState.ano}`;
  const prox = isAnual ? null : calcMesSeguinte(comState.ano, comState.mes);

  // KPIs sempre coerentes com o período selecionado
  const vendasPeriodo = baseItems.filter(x => isAnual
    ? Number(x.ano_venda) === comState.ano
    : (Number(x.ano_venda) === comState.ano && Number(x.mes_venda) === comState.mes));
  const recebsPeriodo = baseItems.filter(x => isAnual
    ? Number(x.ano_recebimento) === comState.ano
    : (Number(x.ano_recebimento) === comState.ano && Number(x.mes_recebimento) === comState.mes));

  const totVendas = vendasPeriodo.reduce((a, b) => a + Number(b.valor_pedido || 0), 0);
  const totComGerada = vendasPeriodo.reduce((a, b) => a + Number(b.valor_comissao || 0), 0);
  const totAReceber = recebsPeriodo.filter(x => x.status !== "recebida").reduce((a, b) => a + Number(b.valor_comissao || 0), 0);
  const totRecebido = recebsPeriodo.filter(x => x.status === "recebida").reduce((a, b) => a + Number(b.valor_comissao || 0), 0);

  const mesItems = isAnual ? [] : (comState.modoMes === "recebimento" ? recebsPeriodo : vendasPeriodo);
  const tblTotalPed = mesItems.reduce((a, b) => a + Number(b.valor_pedido || 0), 0);
  const tblTotalCom = mesItems.reduce((a, b) => a + Number(b.valor_comissao || 0), 0);

  // Resumo por empresa no modo mensal
  const empMap = new Map();
  for (const emp of empresas) empMap.set(emp, { qtd: 0, pedido: 0, comissao: 0 });
  for (const it of mesItems) {
    const k = it.empresa || "Outras";
    if (!empMap.has(k)) empMap.set(k, { qtd: 0, pedido: 0, comissao: 0 });
    const g = empMap.get(k);
    g.qtd += 1;
    g.pedido += Number(it.valor_pedido || 0);
    g.comissao += Number(it.valor_comissao || 0);
  }
  const empResumoRows = Array.from(empMap.entries()).filter(([, g]) => g.qtd > 0 || empresas.includes("DF Móveis Planejado"));

  const mesesPillsHtml = MESES_ABREV.map((ab, i) => {
    const m = i + 1;
    const hasVenda = baseItems.some(x => Number(x.ano_venda) === comState.ano && Number(x.mes_venda) === m);
    const hasRec = baseItems.some(x => Number(x.ano_recebimento) === comState.ano && Number(x.mes_recebimento) === m);
    return `<button type="button" class="mes-pill ${comState.mes === m ? "active" : ""} ${(hasVenda || hasRec) ? "has-data" : ""}" data-mes="${m}" title="${MESES_NOME[i]}/${comState.ano}">${ab}${(hasVenda || hasRec) ? `<span class="mes-dot ${hasRec && !hasVenda ? "rec-only" : ""}"></span>` : ""}</button>`;
  }).join("");

  const tableRowsHtml = mesItems.length
    ? mesItems.map(it => {
        const isRec = it.status === "recebida";
        const vendaRef = `${MESES_ABREV[(Number(it.mes_venda) || 1) - 1]}/${it.ano_venda}`;
        const recRef = `${MESES_ABREV[(Number(it.mes_recebimento) || 1) - 1]}/${it.ano_recebimento}`;
        return `
          <tr>
            <td class="nowrap">${escapeHtml(it.data_venda || vendaRef)}</td>
            <td class="cli-col">
              <strong>${escapeHtml(it.cliente || "Sem nome")}</strong>
              ${it.observacoes ? `<div class="sub-note">${escapeHtml(it.observacoes)}</div>` : ""}
            </td>
            <td><span class="pill-tag">${escapeHtml(it.empresa || "")}</span></td>
            ${isAdmin ? `<td class="nowrap">${escapeHtml(it.vendedor_nome || "—")}</td>` : ""}
            <td class="num nowrap">${fmtBRL(it.valor_pedido)}</td>
            <td class="num nowrap">${fmtPct(it.percentual)}</td>
            <td class="num nowrap com-val-cell"><strong>${fmtBRL(it.valor_comissao)}</strong></td>
            <td class="nowrap">
              <span class="pill-tag ${comState.modoMes === "recebimento" ? "" : "pill-info"}">${comState.modoMes === "recebimento" ? `Venda ${vendaRef}` : `Recebe ${recRef}`}</span>
            </td>
            <td class="nowrap">
              <button type="button" class="status-toggle-btn ${isRec ? "recebida" : "a-receber"}" data-id="${escapeHtml(it.id)}" title="Clique para alternar entre A receber e Recebida">
                ${isRec ? "Recebida" : "A receber"}
              </button>
            </td>
            <td class="nowrap act-col">
              <button type="button" class="btn-outline btn-xs com-edit-btn" data-id="${escapeHtml(it.id)}" title="Editar">${iconSvg("edit")}</button>
              <button type="button" class="btn-danger-outline btn-xs com-del-btn" data-id="${escapeHtml(it.id)}" data-cli="${escapeHtml(it.cliente || "")}" title="Excluir">${iconSvg("trash")}</button>
            </td>
          </tr>`;
      }).join("")
    : `<tr><td colspan="${isAdmin ? 10 : 9}" class="empty-cell">
        ${comState.modoMes === "recebimento"
          ? `Nenhuma comissão programada para recebimento em <b>${mesLabel}</b>.`
          : `Nenhuma venda lançada em <b>${mesLabel}</b>. Clique em <b>+ Nova Venda</b> ou <b>+ Puxar de Contrato</b>.`}
       </td></tr>`;

  root.innerHTML = `
    <div class="doc-page-container">
      <section class="page-hero">
        <div class="hero-copy">
          <div class="hero-eyebrow">GESTÃO FINANCEIRA • ${isAdmin ? "VISÃO ADMINISTRADOR (TODOS)" : "SUAS COMISSÕES"}</div>
          <h1 class="hero-title">Controle de Comissões</h1>
          <p class="hero-sub">As vendas de um mês ficam programadas para recebimento no mês seguinte (ex.: vendas de Dezembro/2026 recebem em Janeiro/2027). Você pode editar a data quando precisar.</p>
        </div>
        <div class="hero-actions" style="flex-wrap:wrap;">
          <button type="button" class="btn-outline btn-sm" id="com-btn-csv">${iconSvg("download")}<span>Exportar Excel</span></button>
          <button type="button" class="btn-outline btn-sm" id="com-btn-emp">${iconSvg("building")}<span>Empresas</span></button>
          <button type="button" class="btn-outline btn-sm" id="com-btn-puxar">${iconSvg("fileCheck")}<span>+ Puxar de Contrato</span></button>
          <button type="button" class="btn-primary" id="com-btn-nova">${iconSvg("plus")}<span>Nova Venda</span></button>
        </div>
      </section>

      <div class="gestao-kpis">
        <div class="kpi-card">
          <div class="kpi-label">Vendas em ${mesLabel}</div>
          <div class="kpi-value">${fmtBRL(totVendas)}</div>
          <div class="kpi-sub">${vendasPeriodo.length} pedido(s) fechado(s)</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Comissão gerada (${mesLabel})</div>
          <div class="kpi-value">${fmtBRL(totComGerada)}</div>
          <div class="kpi-sub">${prox ? `Previsão padrão: ${MESES_ABREV[prox.mes - 1]}/${prox.ano}` : `Total do ano ${comState.ano}`}</div>
        </div>
        <div class="kpi-card kpi-highlight">
          <div class="kpi-label">A receber em ${mesLabel}</div>
          <div class="kpi-value">${fmtBRL(totAReceber)}</div>
          <div class="kpi-sub">${recebsPeriodo.filter(x => x.status !== "recebida").length} pagamento(s) pendente(s)</div>
        </div>
        <div class="kpi-card kpi-ok">
          <div class="kpi-label">Recebido em ${mesLabel}</div>
          <div class="kpi-value">${fmtBRL(totRecebido)}</div>
          <div class="kpi-sub">${recebsPeriodo.filter(x => x.status === "recebida").length} pago(s)</div>
        </div>
      </div>

      <div class="doc-card com-nav-card">
        <div class="com-nav-row">
          <select id="com-sel-ano" class="com-ano-sel" aria-label="Ano">
            ${anos.map(a => `<option value="${a}" ${a === comState.ano ? "selected" : ""}>${a}</option>`).join("")}
          </select>
          <div class="meses-pills">
            ${mesesPillsHtml}
            <button type="button" class="mes-pill mes-pill-anual ${isAnual ? "active" : ""}" data-mes="0">Painel Anual</button>
          </div>
        </div>
        <div class="com-filter-row">
          ${!isAnual ? `
            <div class="seg-toggle">
              <button type="button" class="seg-btn ${comState.modoMes === "venda" ? "active" : ""}" data-modo="venda">Vendas do mês</button>
              <button type="button" class="seg-btn ${comState.modoMes === "recebimento" ? "active" : ""}" data-modo="recebimento">A receber no mês</button>
            </div>` : `<div></div>`}
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <select id="com-filtro-emp" aria-label="Filtrar por empresa">
              <option value="todas">Todas as empresas</option>
              ${empresas.map(e => `<option value="${escapeHtml(e)}" ${comState.filtroEmpresa === e ? "selected" : ""}>${escapeHtml(e)}</option>`).join("")}
            </select>
            ${isAdmin ? `
              <select id="com-filtro-user" aria-label="Filtrar por projetista">
                <option value="todos">Todos os usuários</option>
                ${comState.membros.map(m => `<option value="${escapeHtml(m.user_id)}" ${comState.filtroUsuario === m.user_id ? "selected" : ""}>${escapeHtml(m.nome || m.email)}</option>`).join("")}
              </select>` : ""}
          </div>
        </div>
      </div>

      ${comState.formOpen ? buildComFormHtml(comState.editingItem) : ""}

      ${isAnual ? buildPainelAnualHtml(baseItems) : `
        <div class="doc-card">
          <div class="doc-card-head">
            <span>${comState.modoMes === "recebimento" ? `Comissões com recebimento em ${mesLabel}` : `Vendas lançadas em ${mesLabel}`}</span>
            <span class="pill-tag">${mesItems.length} registro(s)</span>
          </div>
          <div class="table-scroll">
            <table class="com-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Cliente</th>
                  <th>Empresa</th>
                  ${isAdmin ? "<th>Projetista</th>" : ""}
                  <th class="num">Valor do Pedido</th>
                  <th class="num">%</th>
                  <th class="num">Comissão</th>
                  <th>${comState.modoMes === "recebimento" ? "Origem" : "Previsão"}</th>
                  <th>Status</th>
                  <th class="num">Ações</th>
                </tr>
              </thead>
              <tbody>${tableRowsHtml}</tbody>
              ${mesItems.length ? `
                <tfoot>
                  <tr>
                    <td colspan="${isAdmin ? 4 : 3}">TOTAL</td>
                    <td class="num">${fmtBRL(tblTotalPed)}</td>
                    <td></td>
                    <td class="num">${fmtBRL(tblTotalCom)}</td>
                    <td colspan="3"></td>
                  </tr>
                </tfoot>` : ""}
            </table>
          </div>
        </div>

        <div class="doc-card">
          <div class="doc-card-head"><span>Resumo por Empresa (${mesLabel})</span></div>
          <div class="table-scroll">
            <table class="com-table com-resumo-table">
              <thead>
                <tr><th>Empresa</th><th class="num">Qtd</th><th class="num">Vendas</th><th class="num">Comissão</th></tr>
              </thead>
              <tbody>
                ${empResumoRows.filter(([, g]) => g.qtd > 0).length
                  ? empResumoRows.filter(([, g]) => g.qtd > 0).map(([emp, g]) => `
                      <tr>
                        <td><strong>${escapeHtml(emp)}</strong></td>
                        <td class="num">${g.qtd}</td>
                        <td class="num">${fmtBRL(g.pedido)}</td>
                        <td class="num"><strong>${fmtBRL(g.comissao)}</strong></td>
                      </tr>`).join("")
                  : `<tr><td colspan="4" class="empty-cell">Sem lançamentos neste período.</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      `}
    </div>
    ${buildEmpresasModalHtml()}
    ${buildPuxarContratoModalHtml()}`;

  wireComissoesEvents(root, baseItems);
}

export function abrirModalEmpresas(onChanged = null) {
  document.getElementById("modal-gerenciar-empresas")?.remove();
  const backdrop = document.createElement("div");
  backdrop.id = "modal-gerenciar-empresas";
  backdrop.className = "modal-backdrop open";

  const persist = async () => {
    try {
      if (state.serverMode || state.cloudMode) await salvarConfigAPI(state.config);
    } catch (err) {
      emit("toast", { msg: "Erro ao salvar empresas: " + (err?.message || err), type: "err" });
    }
    if (typeof onChanged === "function") {
      try { onChanged(); } catch { /* ignore */ }
    }
  };

  const renderInner = () => {
    const emps = getEmpresas();
    backdrop.innerHTML = `
      <div class="modal-box" style="max-width:500px;">
        <div class="modal-title">Empresas e Parceiros</div>
        <div class="modal-msg">Esta lista é usada em <b>Meus Clientes</b>, <b>Gerenciar Projetos</b> e <b>Controle de Comissões</b>.</div>
        <div style="display:flex;gap:6px;margin:10px 0 12px;">
          <input type="text" id="emp-mgr-new" placeholder="Nome da nova empresa ou parceiro" style="flex:1;">
          <button type="button" class="btn-primary btn-sm" id="emp-mgr-add">+ Adicionar</button>
        </div>
        <div class="com-emp-list" style="display:flex;flex-direction:column;gap:6px;max-height:280px;overflow-y:auto;">
          ${emps.map((e, i) => `
            <div style="display:flex;gap:6px;align-items:center;">
              <input type="text" class="emp-mgr-inp" data-i="${i}" value="${escapeHtml(e)}" style="flex:1;">
              <button type="button" class="btn-outline btn-xs emp-mgr-save" data-i="${i}" title="Salvar nome">Salvar</button>
              <button type="button" class="btn-danger-outline btn-xs emp-mgr-del" data-i="${i}" title="Remover">${iconSvg("trash")}</button>
            </div>`).join("")}
        </div>
        <div class="modal-actions" style="margin-top:14px;">
          <button type="button" class="btn-outline btn-sm" id="emp-mgr-close">Fechar</button>
        </div>
      </div>`;

    const close = () => {
      window.removeEventListener("keydown", onKey, true);
      backdrop.remove();
    };
    const addNova = async () => {
      const inp = backdrop.querySelector("#emp-mgr-new");
      const val = String(inp?.value || "").trim();
      if (!val) return;
      if (!state.config || typeof state.config !== "object") state.config = {};
      const next = [...getEmpresas()];
      if (!next.some(x => normKey(x) === normKey(val))) next.push(val);
      state.config.empresasComissao = next;
      await persist();
      emit("toast", { msg: `Empresa "${val}" adicionada.`, type: "ok" });
      renderInner();
    };

    backdrop.querySelector("#emp-mgr-close")?.addEventListener("click", close);
    backdrop.querySelector("#emp-mgr-add")?.addEventListener("click", addNova);
    backdrop.querySelector("#emp-mgr-new")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); addNova(); }
    });
    backdrop.querySelectorAll(".emp-mgr-save").forEach(btn => {
      btn.addEventListener("click", async () => {
        const i = Number(btn.dataset.i);
        const inp = backdrop.querySelector(`.emp-mgr-inp[data-i="${i}"]`);
        const novo = String(inp?.value || "").trim();
        if (!novo) return;
        if (!state.config || typeof state.config !== "object") state.config = {};
        const next = [...getEmpresas()];
        next[i] = novo;
        state.config.empresasComissao = next;
        await persist();
        emit("toast", { msg: `Empresa atualizada para "${novo}".`, type: "ok" });
        renderInner();
      });
    });
    backdrop.querySelectorAll(".emp-mgr-del").forEach(btn => {
      btn.addEventListener("click", async () => {
        const i = Number(btn.dataset.i);
        if (!state.config || typeof state.config !== "object") state.config = {};
        const next = [...getEmpresas()];
        const [rem] = next.splice(i, 1);
        state.config.empresasComissao = next.length ? next : [...DEFAULT_EMPRESAS_COMISSAO];
        await persist();
        if (rem) emit("toast", { msg: `Empresa "${rem}" removida.`, type: "ok" });
        renderInner();
      });
    });
  };

  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); window.removeEventListener("keydown", onKey, true); backdrop.remove(); }
  };
  window.addEventListener("keydown", onKey, true);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) { window.removeEventListener("keydown", onKey, true); backdrop.remove(); }
  });
  document.body.appendChild(backdrop);
  renderInner();
  setTimeout(() => backdrop.querySelector("#emp-mgr-new")?.focus(), 30);
}

function wireComissoesEvents(root, baseItems) {
  root.querySelector("#com-btn-csv")?.addEventListener("click", () => exportarComissoesCsv(baseItems));
  root.querySelector("#com-btn-emp")?.addEventListener("click", () => abrirModalEmpresas(() => renderComissoes()));
  root.querySelector("#com-btn-puxar")?.addEventListener("click", async () => {
    try {
      comState.projetosCache = await listarProjetosComValoresAPI();
    } catch { /* ignore */ }
    comState.puxarModalOpen = true;
    renderComissoes();
  });
  root.querySelector("#com-btn-nova")?.addEventListener("click", () => {
    comState.editingItem = null;
    comState.formOpen = true;
    renderComissoes();
    setTimeout(() => document.getElementById("com-f-cliente")?.focus(), 40);
  });

  root.querySelector("#com-sel-ano")?.addEventListener("change", (e) => {
    comState.ano = Number(e.target.value) || 2026;
    renderComissoes();
  });
  root.querySelectorAll(".mes-pill[data-mes]").forEach(btn => {
    btn.addEventListener("click", () => {
      comState.mes = Number(btn.dataset.mes);
      updateSidebarGestaoBadges();
      renderComissoes();
    });
  });
  root.querySelectorAll("[data-modo]").forEach(btn => {
    btn.addEventListener("click", () => {
      comState.modoMes = btn.dataset.modo;
      renderComissoes();
    });
  });
  root.querySelectorAll("[data-anual-m]").forEach(btn => {
    btn.addEventListener("click", () => {
      comState.anualMetric = btn.dataset.anualM;
      renderComissoes();
    });
  });
  root.querySelector("#com-filtro-emp")?.addEventListener("change", (e) => {
    comState.filtroEmpresa = e.target.value;
    renderComissoes();
  });
  root.querySelector("#com-filtro-user")?.addEventListener("change", (e) => {
    comState.filtroUsuario = e.target.value;
    renderComissoes();
  });

  // Toggle 1-clique A receber <-> Recebida
  root.querySelectorAll(".status-toggle-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const it = comState.items.find(x => x.id === btn.dataset.id);
      if (!it) return;
      const novoStatus = it.status === "recebida" ? "a_receber" : "recebida";
      btn.disabled = true;
      try {
        const saved = await salvarComissaoAPI({ ...it, status: novoStatus });
        const idx = comState.items.findIndex(x => x.id === it.id);
        if (idx >= 0) comState.items[idx] = saved || { ...it, status: novoStatus };
        emit("toast", { msg: novoStatus === "recebida" ? "Comissão marcada como Recebida!" : "Comissão voltou para A receber.", type: "ok" });
        renderComissoes();
      } catch (err) {
        emit("toast", { msg: "Erro ao atualizar status: " + err.message, type: "err" });
        btn.disabled = false;
      }
    });
  });

  root.querySelectorAll(".com-edit-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const it = comState.items.find(x => x.id === btn.dataset.id);
      if (!it) return;
      comState.editingItem = { ...it };
      comState.formOpen = true;
      renderComissoes();
    });
  });

  root.querySelectorAll(".com-del-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      emit("confirm", {
        title: "Excluir lançamento de comissão?",
        msg: `Tem certeza que deseja excluir o lançamento de "${btn.dataset.cli || "cliente"}"?`,
        okLabel: "Excluir",
        onOk: async () => {
          try {
            await excluirComissaoAPI(btn.dataset.id);
            comState.items = comState.items.filter(x => x.id !== btn.dataset.id);
            emit("toast", { msg: "Comissão excluída.", type: "ok" });
            renderComissoes();
          } catch (err) {
            emit("toast", { msg: "Erro ao excluir: " + err.message, type: "err" });
          }
        }
      });
    });
  });

  // Eventos do formulário Nova/Editar Venda
  if (comState.formOpen) {
    const closeForm = () => { comState.formOpen = false; comState.editingItem = null; renderComissoes(); };
    root.querySelector("#com-f-close")?.addEventListener("click", closeForm);
    root.querySelector("#com-f-cancel")?.addEventListener("click", closeForm);

    const updPreview = () => {
      const v = parseNumBR(root.querySelector("#com-f-valor")?.value);
      const p = parseNumBR(root.querySelector("#com-f-pct")?.value);
      const prevEl = root.querySelector("#com-f-preview");
      if (prevEl) prevEl.textContent = fmtBRL(round2(v * p / 100));
    };
    root.querySelector("#com-f-valor")?.addEventListener("input", updPreview);
    root.querySelector("#com-f-pct")?.addEventListener("input", updPreview);

    const syncRecFromVenda = () => {
      const av = Number(root.querySelector("#com-f-ano-v")?.value) || 2026;
      const mv = Number(root.querySelector("#com-f-mes-v")?.value) || 1;
      const seg = calcMesSeguinte(av, mv);
      const arEl = root.querySelector("#com-f-ano-r");
      const mrEl = root.querySelector("#com-f-mes-r");
      if (arEl) arEl.value = String(seg.ano);
      if (mrEl) mrEl.value = String(seg.mes);
    };
    root.querySelector("#com-f-mes-v")?.addEventListener("change", syncRecFromVenda);
    root.querySelector("#com-f-ano-v")?.addEventListener("change", syncRecFromVenda);
    root.querySelector("#com-f-data")?.addEventListener("input", (e) => {
      e.target.value = maskDataInput(e.target.value);
      const pd = parseDDMMYYYY(e.target.value);
      if (pd) {
        root.querySelector("#com-f-mes-v").value = String(pd.mes);
        root.querySelector("#com-f-ano-v").value = String(pd.ano);
        syncRecFromVenda();
      }
    });

    root.querySelector("#com-f-save")?.addEventListener("click", async () => {
      const cliente = String(root.querySelector("#com-f-cliente")?.value || "").trim();
      if (!cliente) {
        emit("toast", { msg: "Informe o nome do cliente.", type: "warn" });
        root.querySelector("#com-f-cliente")?.focus();
        return;
      }
      const anoV = Number(root.querySelector("#com-f-ano-v")?.value) || 2026;
      const mesV = Number(root.querySelector("#com-f-mes-v")?.value) || 1;
      const seg = calcMesSeguinte(anoV, mesV);
      const anoR = Number(root.querySelector("#com-f-ano-r")?.value) || seg.ano;
      const mesR = Number(root.querySelector("#com-f-mes-r")?.value) || seg.mes;
      const valorPedido = round2(Math.max(0, parseNumBR(root.querySelector("#com-f-valor")?.value)));
      const percentual = round2(Math.max(0, parseNumBR(root.querySelector("#com-f-pct")?.value)));
      const userSel = root.querySelector("#com-f-user");
      const vendNome = userSel
        ? (userSel.options[userSel.selectedIndex]?.dataset?.nome || "")
        : (state.cloudMember?.nome || state.cloudUser?.email || comState.editingItem?.vendedor_nome || "Jacksania");

      const payload = {
        ...(comState.editingItem?.id ? { id: comState.editingItem.id } : {}),
        projeto_id: comState.editingItem?.projeto_id || null,
        user_id: userSel?.value || comState.editingItem?.user_id || state.cloudUser?.id || undefined,
        vendedor_nome: vendNome,
        cliente,
        empresa: root.querySelector("#com-f-empresa")?.value || getEmpresas()[0],
        data_venda: root.querySelector("#com-f-data")?.value || "",
        ano_venda: anoV,
        mes_venda: mesV,
        ano_recebimento: anoR,
        mes_recebimento: mesR,
        valor_pedido: valorPedido,
        percentual,
        valor_comissao: round2(valorPedido * percentual / 100),
        status: root.querySelector("#com-f-status")?.value || "a_receber",
        observacoes: root.querySelector("#com-f-obs")?.value || ""
      };
      try {
        const saved = await salvarComissaoAPI(payload);
        if (comState.editingItem?.id) {
          const idx = comState.items.findIndex(x => x.id === comState.editingItem.id);
          if (idx >= 0) comState.items[idx] = saved;
        } else {
          comState.items.unshift(saved);
        }
        comState.ano = anoV;
        comState.mes = mesV;
        comState.modoMes = "venda";
        comState.formOpen = false;
        comState.editingItem = null;
        emit("toast", { msg: `Comissão salva (${fmtBRL(payload.valor_comissao)} — recebe em ${MESES_ABREV[mesR - 1]}/${anoR}).`, type: "ok" });
        renderComissoes();
      } catch (err) {
        emit("toast", { msg: "Erro ao salvar comissão: " + err.message, type: "err" });
      }
    });
  }

  // Modal Empresas
  if (comState.empModalOpen) {
    const closeEmp = () => { comState.empModalOpen = false; renderComissoes(); };
    root.querySelector("#com-emp-close")?.addEventListener("click", closeEmp);
    root.querySelector("#com-emp-modal")?.addEventListener("click", (e) => { if (e.target.id === "com-emp-modal") closeEmp(); });
    root.querySelector("#com-emp-add")?.addEventListener("click", async () => {
      const val = String(root.querySelector("#com-emp-new")?.value || "").trim();
      if (!val) return;
      if (!state.config || typeof state.config !== "object") state.config = {};
      const next = [...getEmpresas()];
      if (!next.includes(val)) next.push(val);
      state.config.empresasComissao = next;
      try {
        if (state.serverMode || state.cloudMode) await salvarConfigAPI(state.config);
        emit("toast", { msg: `Empresa "${val}" adicionada.`, type: "ok" });
      } catch (err) {
        emit("toast", { msg: "Erro ao salvar empresas: " + err.message, type: "err" });
      }
      renderComissoes();
    });
    root.querySelectorAll(".com-emp-del").forEach(btn => {
      btn.addEventListener("click", async () => {
        const next = [...getEmpresas()];
        next.splice(Number(btn.dataset.i), 1);
        if (!state.config || typeof state.config !== "object") state.config = {};
        state.config.empresasComissao = next.length ? next : [...DEFAULT_EMPRESAS_COMISSAO];
        try {
          if (state.serverMode || state.cloudMode) await salvarConfigAPI(state.config);
        } catch { /* ignore */ }
        renderComissoes();
      });
    });
  }

  // Modal Puxar de Contrato
  if (comState.puxarModalOpen) {
    const closePx = () => { comState.puxarModalOpen = false; renderComissoes(); };
    root.querySelector("#com-puxar-close")?.addEventListener("click", closePx);
    root.querySelector("#com-puxar-modal")?.addEventListener("click", (e) => { if (e.target.id === "com-puxar-modal") closePx(); });
    root.querySelectorAll(".com-puxar-pick").forEach(btn => {
      btn.addEventListener("click", () => {
        const p = comState.projetosCache[Number(btn.dataset.idx)];
        if (!p) return;
        const dataStr = p.dataFechamento || hojeDDMMYYYY();
        const pd = parseDDMMYYYY(dataStr);
        const anoV = pd ? pd.ano : new Date().getFullYear();
        const mesV = pd ? pd.mes : (new Date().getMonth() + 1);
        const seg = calcMesSeguinte(anoV, mesV);
        const empLista = getEmpresas();
        const empOrigNorm = normKey(p.empresa || "");
        let empMatch = empLista[0] || "DF Móveis Planejado";
        if (empOrigNorm) {
          const found = empLista.find(e => {
            const en = normKey(e);
            if (en === empOrigNorm || en.includes(empOrigNorm) || empOrigNorm.includes(en)) return true;
            if ((empOrigNorm === "meu" || empOrigNorm === "particular") && en.includes("design")) return true;
            return false;
          });
          empMatch = found || p.empresa;
        }
        comState.editingItem = {
          projeto_id: state.cloudMode ? p.id : (p.projetoId || null),
          cliente: p.cliente,
          empresa: empMatch,
          data_venda: dataStr,
          ano_venda: anoV,
          mes_venda: mesV,
          ano_recebimento: seg.ano,
          mes_recebimento: seg.mes,
          valor_pedido: p.valorPedido,
          percentual: 2.5,
          status: "a_receber",
          observacoes: "Puxado do Contrato/Orçamento"
        };
        comState.puxarModalOpen = false;
        comState.formOpen = true;
        renderComissoes();
        emit("toast", { msg: `Dados de "${p.cliente}" preenchidos! Confira a % e clique em Lançar.`, type: "ok" });
      });
    });
  }
}

// =============================================================================
// MÓDULO B — ATIVIDADES / PENDÊNCIAS POR CLIENTE (Estilo Monday.com)
// =============================================================================

function sortAtividadesPorOrdem(items) {
  return (Array.isArray(items) ? [...items] : []).sort((a, b) => {
    const diff = Number(a?.ordem || 0) - Number(b?.ordem || 0);
    if (diff !== 0) return diff;
    return String(b?.criado_em || "").localeCompare(String(a?.criado_em || ""));
  });
}

function getNextEndOrdem() {
  if (!ativState.items.length) return 1;
  return Math.max(...ativState.items.map(x => Number(x?.ordem || 0))) + 1;
}

async function reordenarAtividade(fromId, toId, placeAfter = false) {
  const fromIdx = ativState.items.findIndex(x => String(x.id) === String(fromId));
  const toIdx = ativState.items.findIndex(x => String(x.id) === String(toId));
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

  let destIdx = placeAfter ? toIdx + 1 : toIdx;
  if (fromIdx < destIdx) destIdx -= 1;
  if (destIdx === fromIdx) return;

  const [moved] = ativState.items.splice(fromIdx, 1);
  ativState.items.splice(destIdx, 0, moved);

  const changed = [];
  ativState.items.forEach((it, idx) => {
    const novaOrdem = idx + 1;
    if (Number(it.ordem || 0) !== novaOrdem) {
      it.ordem = novaOrdem;
      changed.push(it);
    }
  });

  renderAtividades();
  if (!changed.length) return;
  try {
    await Promise.all(changed.map(it => salvarAtividadeAPI(it)));
    emit("toast", { msg: "Ordem de prioridade atualizada.", type: "ok" });
  } catch (err) {
    emit("toast", { msg: "Não foi possível salvar a nova ordem: " + (err?.message || err), type: "err" });
  }
}

async function loadAtividadesData(force = false) {
  if (ativState.loading) return;
  if (ativState.loaded && !force && ativState.projetosCache.length) return;
  ativState.loading = true;
  try {
    const [items, projs] = await Promise.all([
      listarAtividadesAPI(),
      listarProjetosComValoresAPI().catch(() => [])
    ]);
    ativState.items = sortAtividadesPorOrdem(items);
    ativState.projetosCache = Array.isArray(projs) ? projs : [];
    ativState.loaded = true;
    updateSidebarGestaoBadges();
  } catch (err) {
    emit("toast", { msg: "Erro ao carregar pendências: " + (err?.message || err), type: "err" });
  } finally {
    ativState.loading = false;
  }
}

function resolverEmpresaAtividade(it, projetosCacheRef = null) {
  const direta = String(it?.empresa || "").trim();
  if (direta) return direta;
  const cache = projetosCacheRef || ativState.projetosCache || [];
  if (it?.projeto_id) {
    const byId = cache.find(p => String(p.id || p.projetoId || "") === String(it.projeto_id));
    if (byId?.empresa) return String(byId.empresa).trim();
  }
  const cliKey = normKey(it?.cliente);
  if (cliKey) {
    const byName = cache.find(p => normKey(p.cliente) === cliKey);
    if (byName?.empresa) return String(byName.empresa).trim();
  }
  return "";
}

export function gerarTextoListaPendencias(items, { empresa = "", cliente = "", somenteUrgentes = false, projetosCache = [] } = {}) {
  const empFiltro = empresa && empresa !== "todas" ? normKey(empresa) : "";
  const cliFiltro = normKey(cliente);
  const hojeStr = hojeISO();
  const hojeBr = hojeDDMMYYYY();

  const statusPeso = { urgente: 0, fazendo: 1, aguardando: 2, a_fazer: 3, concluido: 4 };
  const statusEmoji = { urgente: "🔴", fazendo: "🔵", aguardando: "🟡", a_fazer: "⚪", concluido: "🟢" };
  const statusLabel = { urgente: "Urgente", fazendo: "Fazendo", aguardando: "Aguardando", a_fazer: "A fazer", concluido: "Concluído" };

  const abertas = (items || []).filter(it => {
    if (!it || it.status === "concluido") return false;
    if (somenteUrgentes && it.status !== "urgente" && it.prioridade !== "alta") return false;
    if (empFiltro) {
      const ek = normKey(resolverEmpresaAtividade(it, projetosCache));
      if (empFiltro === "__sem__") {
        if (ek) return false;
      } else if (ek !== empFiltro) {
        return false;
      }
    }
    if (cliFiltro) {
      const ck = normKey(it.cliente);
      if (!ck.includes(cliFiltro)) return false;
    }
    return true;
  });

  if (!abertas.length) {
    return { texto: "Nenhuma pendência em aberto para este filtro.", total: 0, totalClientes: 0 };
  }

  const porCliente = new Map();
  for (const it of abertas) {
    const nome = String(it.cliente || "").trim() || "Geral / Sem cliente";
    const key = normKey(nome);
    if (!porCliente.has(key)) porCliente.set(key, { nome, itens: [] });
    porCliente.get(key).itens.push(it);
  }

  const gruposOrd = Array.from(porCliente.values()).sort((a, b) => {
    const aGeral = a.nome === "Geral / Sem cliente";
    const bGeral = b.nome === "Geral / Sem cliente";
    if (aGeral !== bGeral) return aGeral ? 1 : -1;
    return a.nome.localeCompare(b.nome, "pt-BR");
  });

  const empTitulo = empFiltro === "__sem__"
    ? "SEM EMPRESA"
    : (empFiltro ? String(empresa).trim().toUpperCase() : "TODAS AS EMPRESAS");
  const extraParts = [];
  if (somenteUrgentes) extraParts.push("SÓ URGENTES");
  if (cliente) extraParts.push(cliente.toUpperCase());
  const tituloLinha = `📋 *LISTA DE PENDÊNCIAS — ${empTitulo}${extraParts.length ? " (" + extraParts.join(" · ") + ")" : ""}* (${hojeBr})`;

  const lines = [
    tituloLinha,
    `Total: ${abertas.length} ${abertas.length === 1 ? "pendência em aberto" : "pendências em aberto"}`
  ];

  for (const grp of gruposOrd) {
    grp.itens.sort((a, b) => {
      const pa = statusPeso[a.status] ?? 3;
      const pb = statusPeso[b.status] ?? 3;
      if (pa !== pb) return pa - pb;
      const da = a.prazo ? String(a.prazo).slice(0, 10) : "9999-12-31";
      const db = b.prazo ? String(b.prazo).slice(0, 10) : "9999-12-31";
      return da.localeCompare(db);
    });
    const empGrp = !empFiltro ? resolverEmpresaAtividade(grp.itens[0], projetosCache) : "";
    lines.push("");
    lines.push(`*${grp.nome}*${empGrp ? ` (${empGrp})` : ""}`);
    for (const it of grp.itens) {
      const em = statusEmoji[it.status] || "⚪";
      const stL = statusLabel[it.status] || "A fazer";
      const datas = [];
      const rec = resolverDataRecebimento(it);
      if (rec) datas.push(`Receb.: ${fmtPrazoCurto(rec)}`);
      if (it.prazo) {
        const pzStr = fmtPrazoCurto(it.prazo);
        const sub = fmtControlePrazoSub(it, hojeStr).replace(/^\s*•\s*/, "");
        datas.push(`Entrega: ${pzStr}${sub ? ` (${sub})` : ""}`);
      }
      const sufixoDatas = datas.length ? ` — ${datas.join(" | ")}` : "";
      lines.push(`• ${em} [${stL}] ${String(it.titulo || "").trim()}${sufixoDatas}`);
    }
  }

  return { texto: lines.join("\n"), total: abertas.length, totalClientes: gruposOrd.length };
}

function getFilteredAtividades() {
  const q = normKey(ativState.search);
  return ativState.items.filter(it => {
    if (ativState.kpiFilter === "abertas" && it.status === "concluido") return false;
    if (ativState.kpiFilter === "urgentes" && (it.status !== "urgente" && it.prioridade !== "alta")) return false;
    if (ativState.kpiFilter === "fazendo" && it.status !== "fazendo") return false;
    if (ativState.kpiFilter === "atrasadas" && !isPrazoAtrasadoOuHoje(it)) return false;
    if (ativState.kpiFilter === "concluidas" && it.status !== "concluido") return false;
    if (ativState.kpiFilter === "todas" && !ativState.showConcluidas && it.status === "concluido") return false;
    if (ativState.filtroEmpresa !== "todas") {
      const ek = normKey(resolverEmpresaAtividade(it));
      if (ativState.filtroEmpresa === "__sem__") {
        if (ek) return false;
      } else if (ek !== ativState.filtroEmpresa) {
        return false;
      }
    }
    if (q) {
      const empStr = resolverEmpresaAtividade(it);
      const hay = normKey(`${it.titulo || ""} ${it.cliente || ""} ${empStr} ${it.observacoes || ""} ${it.responsavel || ""}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function buildAtivEditModalHtml() {
  const it = ativState.editingItem;
  if (!it) return "";
  const cliOptions = ativState.projetosCache.map(p => `<option value="${escapeHtml(p.cliente)}"></option>`).join("");
  const empVal = resolverEmpresaAtividade(it);
  const empOpts = getEmpresasOrigemOptions(state.config, [empVal]);
  return `
    <div class="modal-backdrop open" id="ativ-edit-modal">
      <div class="modal-box">
        <div class="modal-title">Editar Pendência</div>
        <div style="display:flex;flex-direction:column;gap:10px;margin-top:8px;">
          <label class="fld">
            <span>Pendência</span>
            <input type="text" id="ativ-e-titulo" value="${escapeHtml(it.titulo || "")}">
          </label>
          <div class="doc-grid-2">
            <label class="fld">
              <span>Cliente</span>
              <input type="text" id="ativ-e-cliente" list="ativ-cli-dl" value="${escapeHtml(it.cliente || "")}" placeholder="Geral / Outro">
              <datalist id="ativ-cli-dl">${cliOptions}</datalist>
            </label>
            <label class="fld">
              <span>Responsável</span>
              <input type="text" id="ativ-e-resp" value="${escapeHtml(it.responsavel || "")}" placeholder="Opcional">
            </label>
          </div>
          <div class="fld">
            <span>Empresa / Origem</span>
            <div class="emp-quick-chips" id="ativ-e-emp-chips">
              ${empOpts.map(o => `<button type="button" class="emp-quick-chip ${normKey(empVal) === normKey(o) ? "active" : ""}" data-emp="${escapeHtml(o)}">${escapeHtml(o)}</button>`).join("")}
              <button type="button" class="emp-quick-chip emp-quick-clear" data-emp="">Limpar</button>
            </div>
            <input type="text" id="ativ-e-empresa" value="${escapeHtml(empVal)}" placeholder="DF, Studio Z, Meu ou outra...">
          </div>
          <div class="doc-grid-2">
            <label class="fld">
              <span>Status</span>
              <select id="ativ-e-status">
                ${STATUS_ORDER.map(s => `<option value="${s}" ${it.status === s ? "selected" : ""}>${STATUS_ATIV[s].label}</option>`).join("")}
              </select>
            </label>
            <label class="fld">
              <span>Prioridade</span>
              <select id="ativ-e-prio">
                ${PRIO_ORDER.map(p => `<option value="${p}" ${it.prioridade === p ? "selected" : ""}>${PRIO_META[p].label}</option>`).join("")}
              </select>
            </label>
          </div>
          <div class="doc-grid-2">
            <label class="fld">
              <span>Data de Recebimento</span>
              <input type="date" id="ativ-e-recebimento" value="${escapeHtml(it.data_recebimento ? String(it.data_recebimento).slice(0, 10) : "")}">
            </label>
            <label class="fld">
              <span>Prazo de Entrega</span>
              <input type="date" id="ativ-e-prazo" value="${escapeHtml(it.prazo ? String(it.prazo).slice(0, 10) : "")}">
            </label>
          </div>
          <label class="fld">
            <span>Observações</span>
            <textarea id="ativ-e-obs" style="min-height:64px;">${escapeHtml(it.observacoes || "")}</textarea>
          </label>
        </div>
        <div class="modal-actions" style="margin-top:14px;">
          <button type="button" class="btn-outline btn-sm" id="ativ-e-cancel">Cancelar</button>
          <button type="button" class="btn-primary btn-sm" id="ativ-e-save">Salvar</button>
        </div>
      </div>
    </div>`;
}

function buildAtivListaModalHtml(empOptsAtiv = []) {
  if (!ativState.listModalOpen) return "";
  const empFiltro = ativState.listModalEmpresa || "todas";
  const empLabel = empFiltro === "todas" ? "" : (empFiltro === "__sem__" ? "__sem__" : (empOptsAtiv.find(o => normKey(o) === normKey(empFiltro)) || empFiltro));
  const res = gerarTextoListaPendencias(ativState.items, {
    empresa: empLabel,
    cliente: ativState.listModalCliente,
    somenteUrgentes: ativState.listModalUrgentes,
    projetosCache: ativState.projetosCache
  });
  return `
    <div class="modal-backdrop open" id="ativ-lista-modal">
      <div class="modal-box" style="max-width:600px;">
        <div class="modal-title">Lista de Pendências (pronta para WhatsApp)</div>
        <div class="emp-quick-chips" id="ativ-lista-emp-chips" style="margin-top:8px;">
          <button type="button" class="emp-quick-chip ${empFiltro === "todas" ? "active" : ""}" data-lemp="todas">Todas</button>
          ${empOptsAtiv.map(o => {
            const k = normKey(o);
            const active = empFiltro === k || normKey(empFiltro) === k;
            return `<button type="button" class="emp-quick-chip ${active ? "active" : ""}" data-lemp="${escapeHtml(k)}">${escapeHtml(o)}</button>`;
          }).join("")}
          <button type="button" class="emp-quick-chip emp-quick-clear ${empFiltro === "__sem__" ? "active" : ""}" data-lemp="__sem__">Sem empresa</button>
        </div>
        <div class="ativ-lista-opts">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--text);cursor:pointer;">
            <input type="checkbox" id="ativ-lista-urg" ${ativState.listModalUrgentes ? "checked" : ""}>
            <span>Só urgentes / prioridade alta</span>
          </label>
          ${ativState.listModalCliente ? `
            <span class="pill-tag" style="display:inline-flex;align-items:center;gap:5px;">
              Cliente: ${escapeHtml(ativState.listModalCliente)}
              <button type="button" id="ativ-lista-clear-cli" style="border:none;background:none;padding:0 2px;cursor:pointer;color:inherit;font-weight:700;" title="Remover filtro de cliente">×</button>
            </span>` : ""}
        </div>
        <textarea id="ativ-lista-txt" class="ativ-lista-textarea" rows="12">${escapeHtml(res.texto)}</textarea>
        <div class="ativ-lista-foot">
          <span class="sub-note" id="ativ-lista-count">${res.total} ${res.total === 1 ? "pendência" : "pendências"} • ${res.totalClientes} ${res.totalClientes === 1 ? "cliente" : "clientes"}</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn-outline btn-sm" id="ativ-lista-close">Fechar</button>
            <button type="button" class="btn-outline btn-sm" id="ativ-lista-wa">${iconSvg("externalLink")}<span>Abrir WhatsApp</span></button>
            <button type="button" class="btn-primary btn-sm" id="ativ-lista-copy">${iconSvg("copy")}<span>Copiar texto</span></button>
          </div>
        </div>
      </div>
    </div>`;
}

const STATUS_PROGRESS = {
  a_fazer: 0,
  urgente: 20,
  fazendo: 50,
  aguardando: 75,
  concluido: 100
};

function getInitials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function fmtDiasRestantesNotion(it, hojeStr) {
  if (it.status === "concluido") {
    return { text: "Concluído", cls: "is-done" };
  }
  if (!it.prazo) {
    return { text: "Sem prazo definido", cls: "is-muted" };
  }
  const pzIso = String(it.prazo).slice(0, 10);
  const diff = diffDiasISO(hojeStr, pzIso);
  const dt = fmtPrazoCurto(it.prazo);
  if (diff === null) return { text: dt, cls: "is-muted" };
  if (diff < 0) return { text: `${Math.abs(diff)} dia(s) em atraso (${dt})`, cls: "is-late" };
  if (diff === 0) return { text: `Vence hoje (${dt})`, cls: "is-today" };
  if (diff === 1) return { text: `1 dia restante (${dt})`, cls: "is-soon" };
  return { text: `${diff} dias restantes (${dt})`, cls: "is-ok" };
}

function buildAtivCardsHtml(filtered, hojeStr) {
  const cardsHtml = filtered.map((it, cardIdx) => {
    const st = STATUS_ATIV[it.status] || STATUS_ATIV.a_fazer;
    const pr = PRIO_META[it.prioridade] || PRIO_META.media;
    const empTxt = resolverEmpresaAtividade(it);
    const empMeta = getEmpresaTagMeta(empTxt);
    const cliNome = (it.cliente || "").trim() || "Geral / Sem cliente";
    const accent = empMeta?.color || groupColorFor(cliNome);
    const isDone = it.status === "concluido";
    const prog = STATUS_PROGRESS[it.status] ?? 0;
    const prazoInfo = fmtDiasRestantesNotion(it, hojeStr);
    const recIso = resolverDataRecebimento(it);
    let recSub = "";
    if (recIso) {
      const dp = !isDone ? diffDiasISO(recIso, hojeStr) : null;
      const ha = dp !== null && dp >= 0 ? (dp === 0 ? " • hoje" : ` • há ${dp}d`) : "";
      recSub = `Receb. ${fmtPrazoCurto(recIso)}${ha}`;
    }
    const respNome = (it.responsavel || "").trim() || state.cloudMember?.nome || "Sem responsável";
    const respCor = groupColorFor(respNome);
    const openProjUrl = it.projeto_id
      ? (state.cloudMode ? `/?projetoId=${encodeURIComponent(it.projeto_id)}` : `/?projeto=${encodeURIComponent(it.projeto_id)}`)
      : "";

    return `
      <article class="notion-card ${isDone ? "is-done" : ""}" draggable="true" data-id="${escapeHtml(it.id)}" style="--card-accent:${escapeHtml(accent)};">
        <div class="notion-card-cover">
          <div class="notion-card-monogram" aria-hidden="true">${escapeHtml(getInitials(cliNome))}</div>
          <div class="notion-cover-left">
            <span class="notion-drag-grip" title="Arraste para escolher a ordem de prioridade">${iconSvg("gripVertical")}#${cardIdx + 1}</span>
            <button type="button" class="monday-emp-pill ${empMeta ? "" : "is-empty"}" data-id="${escapeHtml(it.id)}" style="${empMeta ? `color:${empMeta.color};background:${empMeta.bg};border-color:${empMeta.border};` : ""}" title="Clique para alternar empresa">
              ${empMeta ? escapeHtml(empMeta.label) : "Empresa"}
            </button>
          </div>
          <div class="notion-card-cover-acts">
            <button type="button" class="notion-icon-btn ativ-move-prev" data-id="${escapeHtml(it.id)}" title="Mover para antes" ${cardIdx === 0 ? "disabled" : ""}>${iconSvg("chevLeft")}</button>
            <button type="button" class="notion-icon-btn ativ-move-next" data-id="${escapeHtml(it.id)}" title="Mover para depois" ${cardIdx === filtered.length - 1 ? "disabled" : ""}>${iconSvg("chevRight")}</button>
            <input type="checkbox" class="ativ-done-chk" data-id="${escapeHtml(it.id)}" ${isDone ? "checked" : ""} title="${isDone ? "Reabrir tarefa" : "Marcar como concluída"}">
            <button type="button" class="notion-icon-btn ativ-edit-btn" data-id="${escapeHtml(it.id)}" title="Editar">${iconSvg("edit")}</button>
            <button type="button" class="notion-icon-btn is-del ativ-del-btn" data-id="${escapeHtml(it.id)}" title="Excluir">${iconSvg("trash")}</button>
          </div>
        </div>
        <div class="notion-card-body">
          <div class="notion-card-client">
            <span class="notion-card-client-name" title="${escapeHtml(cliNome)}">${iconSvg("building")}<span>${escapeHtml(cliNome)}</span></span>
            ${openProjUrl ? `<a href="${openProjUrl}" class="notion-open-link" data-open-proj="${escapeHtml(it.projeto_id)}" title="Abrir cliente em uma guia">${iconSvg("externalLink")}</a>` : ""}
          </div>
          <div class="notion-card-func" title="${escapeHtml(it.titulo || "")}">${escapeHtml(it.titulo || "")}</div>
          ${it.observacoes ? `<div class="notion-card-obs" title="${escapeHtml(it.observacoes)}">${escapeHtml(it.observacoes)}</div>` : ""}
          <div class="notion-card-dates">
            <span class="notion-prazo ${prazoInfo.cls}">${iconSvg("calendar")}<span>${escapeHtml(prazoInfo.text)}</span></span>
            ${recSub ? `<span class="notion-rec">${escapeHtml(recSub)}</span>` : ""}
          </div>
          <div class="notion-card-owner">
            <span class="notion-avatar" style="background:${escapeHtml(respCor)};">${escapeHtml(getInitials(respNome))}</span>
            <span class="notion-owner-name">${escapeHtml(respNome)}</span>
          </div>
          <div class="notion-card-pills">
            <button type="button" class="monday-status-pill" data-id="${escapeHtml(it.id)}" style="background:${st.bg};color:${st.color};border-color:${st.bar}55;" title="Clique para mudar o status">
              <span class="notion-status-dot" style="background:${st.bar};"></span>${escapeHtml(st.label)}
            </button>
            <button type="button" class="monday-prio-pill" data-id="${escapeHtml(it.id)}" style="background:${pr.bg};color:${pr.color};" title="Clique para mudar a prioridade">
              ${escapeHtml(pr.label)}
            </button>
          </div>
          <div class="notion-card-progress" title="Progresso da etapa: ${prog}%">
            <span class="notion-prog-pct">${prog}%</span>
            <div class="notion-prog-track"><div class="notion-prog-fill" style="width:${prog}%;background:${st.bar};"></div></div>
          </div>
        </div>
      </article>`;
  }).join("");

  const emptyHtml = filtered.length === 0
    ? `<div class="notion-cards-empty">${iconSvg("checkSquare")}<span>Nenhuma pendência com este filtro. Clique em <b>+ Nova pendência</b> ou use a barra acima.</span></div>`
    : "";

  return `
    ${emptyHtml}
    <div class="notion-cards-grid">
      ${cardsHtml}
      <button type="button" class="notion-card-add" id="ativ-card-new-btn" title="Adicionar nova pendência">
        ${iconSvg("plus")}
        <span>Nova pendência</span>
      </button>
    </div>`;
}

export async function renderAtividades(forceReload = false) {
  const root = document.getElementById("view-atividades");
  if (!root) return;
  if (!ativState.loaded || forceReload || !ativState.projetosCache.length) {
    if (!ativState.loaded) {
      root.innerHTML = `<div class="doc-page-container"><div class="empty-state"><span>Carregando pendências...</span></div></div>`;
    }
    await loadAtividadesData(forceReload);
  }
  updateSidebarGestaoBadges();

  const all = ativState.items;
  const cntAbertas = all.filter(x => x.status !== "concluido").length;
  const cntUrg = all.filter(x => x.status !== "concluido" && (x.status === "urgente" || x.prioridade === "alta")).length;
  const cntFazendo = all.filter(x => x.status === "fazendo").length;
  const cntAtrasadas = all.filter(x => isPrazoAtrasadoOuHoje(x)).length;
  const cntConcluidas = all.filter(x => x.status === "concluido").length;

  const filtered = getFilteredAtividades();

  // Contagem por empresa (sobre tarefas visíveis pelo filtro de KPI/concluídas)
  const extrasAtiv = [
    ...ativState.items.map(x => resolverEmpresaAtividade(x)),
    ...ativState.projetosCache.map(p => p.empresa || "")
  ].filter(Boolean);
  const empOptsAtiv = getEmpresasOrigemOptions(state.config, extrasAtiv);
  const baseForEmpCount = ativState.items.filter(it => {
    if (ativState.kpiFilter === "abertas" && it.status === "concluido") return false;
    if (ativState.kpiFilter === "urgentes" && (it.status !== "urgente" && it.prioridade !== "alta")) return false;
    if (ativState.kpiFilter === "fazendo" && it.status !== "fazendo") return false;
    if (ativState.kpiFilter === "atrasadas" && !isPrazoAtrasadoOuHoje(it)) return false;
    if (ativState.kpiFilter === "concluidas" && it.status !== "concluido") return false;
    if (ativState.kpiFilter === "todas" && !ativState.showConcluidas && it.status === "concluido") return false;
    return true;
  });
  const ativCountByEmp = new Map();
  let ativCountSemEmp = 0;
  for (const it of baseForEmpCount) {
    const k = normKey(resolverEmpresaAtividade(it));
    if (!k) ativCountSemEmp += 1;
    else ativCountByEmp.set(k, (ativCountByEmp.get(k) || 0) + 1);
  }

  // Agrupamento estilo Monday.com
  const groups = [];
  if (ativState.groupBy === "status") {
    for (const sKey of STATUS_ORDER) {
      const rows = filtered.filter(x => x.status === sKey);
      if (rows.length || (sKey !== "concluido" || ativState.showConcluidas || ativState.kpiFilter === "concluidas")) {
        groups.push({
          key: `st:${sKey}`,
          label: STATUS_ATIV[sKey].label,
          color: STATUS_ATIV[sKey].bar,
          rows,
          presetStatus: sKey,
          presetCliente: "",
          presetEmpresa: "",
          empresaTag: "",
          projetoId: null
        });
      }
    }
  } else if (ativState.groupBy === "empresa") {
    const mapEmp = new Map();
    const baseKeys = new Set(getEmpresas().map(e => normKey(e)));
    for (const opt of empOptsAtiv) {
      const k = normKey(opt);
      const rows = filtered.filter(x => normKey(resolverEmpresaAtividade(x)) === k);
      if (rows.length || baseKeys.has(k)) {
        const meta = getEmpresaTagMeta(opt);
        mapEmp.set(k, {
          key: `emp:${k}`,
          label: opt,
          color: meta?.color || groupColorFor(opt),
          rows,
          presetStatus: "a_fazer",
          presetCliente: "",
          presetEmpresa: opt,
          empresaTag: "",
          projetoId: null
        });
      }
    }
    const semEmpRows = filtered.filter(x => !normKey(resolverEmpresaAtividade(x)));
    for (const g of mapEmp.values()) groups.push(g);
    if (semEmpRows.length) {
      groups.push({
        key: "emp:__sem__",
        label: "Sem empresa",
        color: "#64748b",
        rows: semEmpRows,
        presetStatus: "a_fazer",
        presetCliente: "",
        presetEmpresa: "",
        empresaTag: "",
        projetoId: null
      });
    }
  } else {
    const map = new Map();
    for (const it of filtered) {
      const nome = (it.cliente || "").trim() || "Geral / Sem cliente";
      const k = normKey(nome);
      if (!map.has(k)) {
        map.set(k, {
          key: `cli:${k}`,
          label: nome,
          color: groupColorFor(nome),
          rows: [],
          presetStatus: "a_fazer",
          presetCliente: nome === "Geral / Sem cliente" ? "" : nome,
          presetEmpresa: resolverEmpresaAtividade(it),
          empresaTag: resolverEmpresaAtividade(it),
          projetoId: it.projeto_id || null
        });
      }
      const g = map.get(k);
      g.rows.push(it);
      if (!g.projetoId && it.projeto_id) g.projetoId = it.projeto_id;
      if (!g.empresaTag) {
        const er = resolverEmpresaAtividade(it);
        if (er) { g.empresaTag = er; g.presetEmpresa = er; }
      }
    }
    for (const g of map.values()) groups.push(g);
    groups.sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  }

  const cliListHtml = ativState.projetosCache.map(p => `<option value="${escapeHtml(p.cliente)}"></option>`).join("");
  const hojeStr = hojeISO();

  const groupsHtml = groups.length
    ? groups.map(g => {
        const collapsed = ativState.collapsedGroups.has(g.key);
        const grpEmpMeta = g.empresaTag ? getEmpresaTagMeta(g.empresaTag) : null;
        const rowsHtml = g.rows.map(it => {
          const st = STATUS_ATIV[it.status] || STATUS_ATIV.a_fazer;
          const pr = PRIO_META[it.prioridade] || PRIO_META.media;
          const empTxt = resolverEmpresaAtividade(it);
          const empMeta = getEmpresaTagMeta(empTxt);
          const isDone = it.status === "concluido";
          const atrasado = isPrazoAtrasado(it);
          const hoje = Boolean(it.prazo && !isDone && String(it.prazo).slice(0, 10) === hojeStr);
          return `
            <tr class="${isDone ? "is-done" : ""}">
              <td class="check-col">
                <input type="checkbox" class="ativ-done-chk" data-id="${escapeHtml(it.id)}" ${isDone ? "checked" : ""} title="${isDone ? "Reabrir tarefa" : "Marcar como concluída"}">
              </td>
              <td class="ativ-tit-col">
                <div class="ativ-tit">
                  ${ativState.groupBy !== "cliente" && it.cliente ? `<strong style="margin-right:6px;">${escapeHtml(it.cliente)} —</strong>` : ""}${escapeHtml(it.titulo)}
                </div>
                ${it.observacoes ? `<div class="sub-note">${escapeHtml(it.observacoes)}</div>` : ""}
              </td>
              ${ativState.groupBy !== "cliente" ? `
                <td class="nowrap">
                  ${it.cliente ? `<span class="pill-tag">${escapeHtml(it.cliente)}</span>` : `<span style="color:var(--text-muted);font-size:12px;">Geral</span>`}
                </td>` : ""}
              <td class="emp-col">
                <button type="button" class="monday-emp-pill ${empMeta ? "" : "is-empty"}" data-id="${escapeHtml(it.id)}" style="${empMeta ? `color:${empMeta.color};background:${empMeta.bg};border-color:${empMeta.border};` : ""}" title="Clique para alternar empresa">
                  ${empMeta ? escapeHtml(empMeta.label) : "—"}
                </button>
              </td>
              <td class="status-col">
                <button type="button" class="monday-status-pill" data-id="${escapeHtml(it.id)}" style="background:${st.bg};color:${st.color};border-color:${st.bar}55;" title="Clique para mudar o status">
                  ${st.label}
                </button>
              </td>
              <td class="prio-col">
                <button type="button" class="monday-prio-pill" data-id="${escapeHtml(it.id)}" style="background:${pr.bg};color:${pr.color};" title="Clique para mudar a prioridade">
                  ${pr.label}
                </button>
              </td>
              <td class="nowrap rec-col">
                ${(() => {
                  const recIso = resolverDataRecebimento(it);
                  if (!recIso) return `<span style="color:var(--text-muted);font-size:12px;">—</span>`;
                  const diasPass = !isDone ? diffDiasISO(recIso, hojeStr) : null;
                  const subRec = diasPass !== null && diasPass >= 0 ? (diasPass === 0 ? " • hoje" : ` • há ${diasPass}d`) : "";
                  const totPrazo = it.prazo ? diffDiasISO(recIso, String(it.prazo).slice(0, 10)) : null;
                  const tip = totPrazo !== null
                    ? `Recebido em ${fmtPrazoCurto(recIso)} • Prazo total: ${totPrazo} dia(s) (${fmtPrazoCurto(recIso)} → ${fmtPrazoCurto(it.prazo)})`
                    : `Recebido em ${fmtPrazoCurto(recIso)}`;
                  return `<span class="rec-badge" title="${escapeHtml(tip)}">${fmtPrazoCurto(recIso)}${subRec}</span>`;
                })()}
              </td>
              <td class="nowrap prazo-col">
                ${it.prazo
                  ? `<span class="prazo-badge ${atrasado ? "atrasado" : (hoje ? "hoje" : "")}">${iconSvg("calendar")} ${fmtPrazoCurto(it.prazo)}${fmtControlePrazoSub(it, hojeStr)}</span>`
                  : `<span style="color:var(--text-muted);font-size:12px;">—</span>`}
              </td>
              <td class="nowrap resp-col">${escapeHtml(it.responsavel || "—")}</td>
              <td class="nowrap act-col">
                <button type="button" class="btn-outline btn-xs ativ-edit-btn" data-id="${escapeHtml(it.id)}" title="Editar">${iconSvg("edit")}</button>
                <button type="button" class="btn-danger-outline btn-xs ativ-del-btn" data-id="${escapeHtml(it.id)}" title="Excluir">${iconSvg("trash")}</button>
              </td>
            </tr>`;
        }).join("");

        return `
          <div class="monday-group" style="--grp-color:${g.color};">
            <div class="monday-group-head" data-gkey="${escapeHtml(g.key)}">
              <div class="monday-group-title">
                <span class="grp-chev">${collapsed ? iconSvg("chevRight") : iconSvg("chevDown")}</span>
                <span class="grp-name" style="color:${g.color};">${escapeHtml(g.label)}</span>
                ${grpEmpMeta ? `<span class="emp-tag" style="color:${grpEmpMeta.color};background:${grpEmpMeta.bg};border-color:${grpEmpMeta.border};">${escapeHtml(grpEmpMeta.label)}</span>` : ""}
                <span class="pill-tag">${g.rows.length}</span>
              </div>
              <div style="display:flex;gap:6px;align-items:center;" onclick="event.stopPropagation();">
                ${g.projetoId && ativState.groupBy === "cliente"
                  ? `<a href="${state.cloudMode ? `/?projetoId=${encodeURIComponent(g.projetoId)}` : `/?projeto=${encodeURIComponent(g.projetoId)}`}" data-open-proj="${escapeHtml(g.projetoId)}" class="btn-outline btn-xs" style="text-decoration:none;">${iconSvg("externalLink")}<span>Abrir cliente</span></a>`
                  : ""}
                <button type="button" class="btn-outline btn-xs ativ-add-here" data-cli="${escapeHtml(g.presetCliente)}" data-emp="${escapeHtml(g.presetEmpresa || "")}" data-st="${escapeHtml(g.presetStatus)}">+ Tarefa</button>
              </div>
            </div>
            ${!collapsed ? `
              <div class="table-scroll">
                <table class="monday-table">
                  <thead>
                    <tr>
                      <th class="check-col"></th>
                      <th>Pendência</th>
                      ${ativState.groupBy !== "cliente" ? "<th>Cliente</th>" : ""}
                      <th class="emp-col">Empresa</th>
                      <th class="status-col">Status</th>
                      <th class="prio-col">Prioridade</th>
                      <th class="rec-col">Recebimento</th>
                      <th class="prazo-col">Entrega</th>
                      <th>Responsável</th>
                      <th class="num">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${rowsHtml || `<tr><td colspan="${ativState.groupBy !== "cliente" ? 10 : 9}" class="empty-cell">Nenhuma pendência neste grupo.</td></tr>`}
                  </tbody>
                </table>
              </div>` : ""}
          </div>`;
      }).join("")
    : `<div class="doc-card"><div class="empty-state">${iconSvg("checkSquare")}<span>Nenhuma pendência encontrada com este filtro. Use a barra acima para adicionar a primeira!</span></div></div>`;

  root.innerHTML = `
    <div class="doc-page-container">
      <section class="page-hero">
        <div class="hero-copy">
          <div class="hero-eyebrow">GESTÃO • ACOMPANHAMENTO DE CLIENTES</div>
          <h1 class="hero-title">Gerenciar Projetos</h1>
          <p class="hero-sub">Acompanhe tudo o que precisa ser feito para cada cliente — clique nas pílulas coloridas para atualizar status e prioridade em 1 toque.</p>
        </div>
        <div class="hero-actions">
          <button type="button" class="btn-primary btn-sm" id="ativ-btn-gerar-lista" title="Montar lista organizada de pendências pronta para copiar ou enviar no WhatsApp">${iconSvg("fileText")}<span>Gerar Lista / WhatsApp</span></button>
        </div>
      </section>

      <div class="gestao-kpis gestao-kpis-5">
        <button type="button" class="kpi-card kpi-btn ${ativState.kpiFilter === "abertas" || ativState.kpiFilter === "todas" ? "active" : ""}" data-kpi="todas">
          <div class="kpi-label">Abertas</div>
          <div class="kpi-value">${cntAbertas}</div>
        </button>
        <button type="button" class="kpi-card kpi-btn ${ativState.kpiFilter === "urgentes" ? "active" : ""}" data-kpi="urgentes">
          <div class="kpi-label">Urgentes / Alta</div>
          <div class="kpi-value" style="color:${cntUrg > 0 ? "#b91c1c" : "inherit"};">${cntUrg}</div>
        </button>
        <button type="button" class="kpi-card kpi-btn ${ativState.kpiFilter === "fazendo" ? "active" : ""}" data-kpi="fazendo">
          <div class="kpi-label">Em andamento</div>
          <div class="kpi-value" style="color:#1d4ed8;">${cntFazendo}</div>
        </button>
        <button type="button" class="kpi-card kpi-btn ${ativState.kpiFilter === "atrasadas" ? "active" : ""}" data-kpi="atrasadas">
          <div class="kpi-label">Hoje / Atrasadas</div>
          <div class="kpi-value" style="color:${cntAtrasadas > 0 ? "#b00a28" : "inherit"};">${cntAtrasadas}</div>
        </button>
        <button type="button" class="kpi-card kpi-btn ${ativState.kpiFilter === "concluidas" ? "active" : ""}" data-kpi="concluidas">
          <div class="kpi-label">Concluídas</div>
          <div class="kpi-value" style="color:#15803d;">${cntConcluidas}</div>
        </button>
      </div>

      <form class="doc-card monday-quick-add" id="ativ-quick-form">
        <button type="button" class="btn-mic" id="ativ-btn-mic" title="Falar pendência pelo microfone (ex.: 'fazer projeto da Ani urgente para amanhã')">
          ${iconSvg("mic")}<span>Falar</span>
        </button>
        <input type="text" id="ativ-q-titulo" placeholder="+ Nova pendência (ou clique em Falar)..." style="flex:2 1 220px;" required>
        <input type="text" id="ativ-q-cliente" list="ativ-q-cli-dl" value="${escapeHtml(ativState.quickCliente)}" placeholder="Cliente (opcional)" style="flex:1 1 150px;">
        <datalist id="ativ-q-cli-dl">${cliListHtml}</datalist>
        <select id="ativ-q-empresa" style="width:120px;" aria-label="Empresa">
          <option value="">Empresa</option>
          ${empOptsAtiv.map(o => `<option value="${escapeHtml(o)}" ${normKey(ativState.quickEmpresa) === normKey(o) ? "selected" : ""}>${escapeHtml(o)}</option>`).join("")}
        </select>
        <select id="ativ-q-status" style="width:130px;">
          ${STATUS_ORDER.filter(s => s !== "concluido").map(s => `<option value="${s}" ${ativState.quickStatus === s ? "selected" : ""}>${STATUS_ATIV[s].label}</option>`).join("")}
        </select>
        <select id="ativ-q-prio" style="width:105px;">
          ${PRIO_ORDER.map(p => `<option value="${p}" ${p === "media" ? "selected" : ""}>${PRIO_META[p].label}</option>`).join("")}
        </select>
        <label class="quick-date-field" title="Data de recebimento do projeto">
          <span>Receb.</span>
          <input type="date" id="ativ-q-recebimento" value="${hojeStr}" aria-label="Data de recebimento">
        </label>
        <label class="quick-date-field" title="Prazo de entrega">
          <span>Entrega</span>
          <input type="date" id="ativ-q-prazo" aria-label="Prazo de entrega">
        </label>
        <button type="submit" class="btn-primary btn-sm">+ Adicionar</button>
        <label class="voice-auto-lbl" title="Quando ligado, salva automaticamente assim que você terminar de falar">
          <input type="checkbox" id="ativ-voice-auto" ${ativState.voiceAutoSave ? "checked" : ""}>
          <span>Salvar ao falar</span>
        </label>
      </form>

      <div class="emp-filter-bar" id="ativ-emp-filter">
        <button type="button" class="emp-filter-btn ${ativState.filtroEmpresa === "todas" ? "active" : ""}" data-aemp="todas">Todas (${baseForEmpCount.length})</button>
        ${empOptsAtiv.map(opt => {
          const k = normKey(opt);
          const cnt = ativCountByEmp.get(k) || 0;
          const meta = getEmpresaTagMeta(opt);
          const act = ativState.filtroEmpresa === k;
          const st = act && meta ? `background:${meta.bg};color:${meta.color};border-color:${meta.border};` : "";
          return `<button type="button" class="emp-filter-btn ${act ? "active" : ""}" data-aemp="${escapeHtml(k)}" style="${st}">${escapeHtml(opt)} (${cnt})</button>`;
        }).join("")}
        ${ativCountSemEmp > 0 ? `<button type="button" class="emp-filter-btn ${ativState.filtroEmpresa === "__sem__" ? "active" : ""}" data-aemp="__sem__">Sem empresa (${ativCountSemEmp})</button>` : ""}
        <button type="button" class="emp-filter-btn emp-filter-edit" id="ativ-btn-empresas" style="border-style:dashed;gap:5px;" title="Adicionar, renomear ou remover empresas">${iconSvg("edit")}<span>Editar empresas</span></button>
      </div>

      <div class="ativ-controls-bar">
        <div class="search-wrap" style="flex:1 1 220px;max-width:340px;">
          ${iconSvg("search")}
          <input type="text" id="ativ-search" value="${escapeHtml(ativState.search)}" placeholder="Buscar por pendência, cliente, empresa ou responsável...">
        </div>
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--text-muted);cursor:pointer;">
            <input type="checkbox" id="ativ-show-done" ${ativState.showConcluidas ? "checked" : ""}>
            <span>Mostrar concluídas</span>
          </label>
          <div class="seg-toggle" role="tablist" aria-label="Modo de visualização">
            <button type="button" class="seg-btn ${ativState.viewMode === "cards" ? "active" : ""}" data-aview="cards" title="Ver como cards quadrados (estilo Notion)">${iconSvg("grid")}<span>Cards</span></button>
            <button type="button" class="seg-btn ${ativState.viewMode === "tabela" ? "active" : ""}" data-aview="tabela" title="Ver como tabela detalhada">${iconSvg("list")}<span>Tabela</span></button>
          </div>
          ${ativState.viewMode === "tabela" ? `
          <div class="seg-toggle">
            <button type="button" class="seg-btn ${ativState.groupBy === "cliente" ? "active" : ""}" data-grp="cliente">Por Cliente</button>
            <button type="button" class="seg-btn ${ativState.groupBy === "status" ? "active" : ""}" data-grp="status">Por Status</button>
            <button type="button" class="seg-btn ${ativState.groupBy === "empresa" ? "active" : ""}" data-grp="empresa">Por Empresa</button>
          </div>` : ""}
        </div>
      </div>

      ${ativState.viewMode === "cards"
        ? buildAtivCardsHtml(filtered, hojeStr)
        : `<div class="monday-groups-wrap">${groupsHtml}</div>`}
    </div>
    ${buildAtivEditModalHtml()}
    ${buildAtivListaModalHtml(empOptsAtiv)}`;

  wireAtividadesEvents(root);
}

function wireAtividadesEvents(root) {
  root.querySelectorAll(".kpi-btn[data-kpi]").forEach(btn => {
    btn.addEventListener("click", () => {
      ativState.kpiFilter = btn.dataset.kpi;
      if (ativState.kpiFilter === "concluidas") ativState.showConcluidas = true;
      renderAtividades();
    });
  });

  root.querySelector("#ativ-voice-auto")?.addEventListener("change", (e) => {
    ativState.voiceAutoSave = e.target.checked;
    try { localStorage.setItem("ed_voice_auto_save", e.target.checked ? "1" : "0"); } catch { /* ignore */ }
  });

  root.querySelector("#ativ-btn-mic")?.addEventListener("click", () => {
    if (ativState.isListening) {
      stopVoiceRecognition();
      return;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      emit("toast", { msg: "Seu navegador não suporta ditado por voz. Use Google Chrome ou Edge.", type: "warn" });
      return;
    }
    const btn = document.getElementById("ativ-btn-mic");
    const qTit = document.getElementById("ativ-q-titulo");
    const qCli = document.getElementById("ativ-q-cliente");
    const qEmp = document.getElementById("ativ-q-empresa");
    const qSt = document.getElementById("ativ-q-status");
    const qPr = document.getElementById("ativ-q-prio");
    const qRec = document.getElementById("ativ-q-recebimento");
    const qPz = document.getElementById("ativ-q-prazo");

    const rec = new SR();
    rec.lang = "pt-BR";
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let finalTxt = "";
    let lastTranscript = "";

    ativState.recognition = rec;
    ativState.isListening = true;
    if (btn) {
      btn.classList.add("recording");
      btn.innerHTML = `${iconSvg("mic")}<span>Ouvindo...</span>`;
    }

    rec.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        const t = res[0]?.transcript || "";
        if (res.isFinal) finalTxt += t + " ";
        else interim += t;
      }
      lastTranscript = (finalTxt + interim).trim();
      if (qTit) qTit.value = lastTranscript;
    };

    rec.onerror = (ev) => {
      stopVoiceRecognition();
      if (ev.error === "not-allowed") {
        emit("toast", { msg: "Permissão do microfone negada no navegador. Libere o microfone no ícone de cadeado da barra de endereço.", type: "err" });
      } else if (ev.error !== "no-speech" && ev.error !== "aborted") {
        emit("toast", { msg: "Erro no microfone: " + ev.error, type: "warn" });
      }
    };

    rec.onend = async () => {
      stopVoiceRecognition();
      const spoken = (finalTxt || lastTranscript).trim();
      if (!spoken) return;
      const parsed = parseComandoVozPendencia(spoken, ativState.projetosCache);

      // Pedido de lista por voz (ex.: "faça uma lista de coisas pendentes da df")
      if (parsed.acao === "listar") {
        if (qTit) qTit.value = "";
        if (parsed.empresa) {
          ativState.filtroEmpresa = normKey(parsed.empresa);
          ativState.listModalEmpresa = normKey(parsed.empresa);
        } else {
          ativState.listModalEmpresa = "todas";
        }
        ativState.listModalCliente = parsed.cliente || "";
        ativState.listModalUrgentes = !!parsed.somenteUrgentes;
        ativState.listModalOpen = true;
        emit("toast", { msg: "Lista pronta! Clique em Copiar texto para mandar no WhatsApp.", type: "ok" });
        renderAtividades();
        return;
      }

      if (qTit) qTit.value = parsed.titulo;
      if (qCli && parsed.cliente) qCli.value = parsed.cliente;
      if (qEmp && parsed.empresa) qEmp.value = parsed.empresa;
      if (qSt && parsed.status !== "concluido") qSt.value = parsed.status;
      if (qPr) qPr.value = parsed.prioridade;
      if (qRec && parsed.dataRecebimento) qRec.value = parsed.dataRecebimento;
      if (qPz && parsed.prazo) qPz.value = parsed.prazo;

      const resumoTags = [
        parsed.cliente ? `Cliente: ${parsed.cliente}` : "",
        parsed.empresa ? `Empresa: ${parsed.empresa}` : "",
        parsed.status !== "a_fazer" ? STATUS_ATIV[parsed.status].label : "",
        parsed.prazo ? `Entrega: ${fmtPrazoCurto(parsed.prazo)}` : ""
      ].filter(Boolean).join(" · ");

      if (ativState.voiceAutoSave) {
        try {
          const payload = {
            titulo: parsed.titulo,
            cliente: parsed.cliente,
            empresa: parsed.empresa || "",
            projeto_id: parsed.projetoId || null,
            status: parsed.status,
            prioridade: parsed.prioridade,
            data_recebimento: parsed.dataRecebimento || hojeISO(),
            prazo: parsed.prazo || null,
            responsavel: state.cloudMember?.nome || "",
            observacoes: "",
            ordem: getNextEndOrdem()
          };
          const saved = await salvarAtividadeAPI(payload);
          ativState.items.push(saved);
          updateSidebarGestaoBadges();
          emit("toast", { msg: `Pendência salva por voz!${resumoTags ? " " + resumoTags : ""}`, type: "ok" });
          renderAtividades();
        } catch (err) {
          emit("toast", { msg: "Erro ao salvar pendência por voz: " + err.message, type: "err" });
        }
      } else {
        emit("toast", { msg: `Voz entendida!${resumoTags ? " " + resumoTags + " ·" : ""} Confira e clique em + Adicionar.`, type: "ok" });
      }
    };

    try {
      rec.start();
    } catch (err) {
      stopVoiceRecognition();
      emit("toast", { msg: "Não foi possível iniciar o microfone: " + err.message, type: "err" });
    }
  });

  // Preenche automaticamente a empresa ao escolher um cliente existente no formulário rápido
  root.querySelector("#ativ-q-cliente")?.addEventListener("change", (e) => {
    const cliVal = String(e.target.value || "").trim();
    const matched = ativState.projetosCache.find(p => normKey(p.cliente) === normKey(cliVal));
    if (matched?.empresa) {
      const qEmp = root.querySelector("#ativ-q-empresa");
      if (qEmp) qEmp.value = matched.empresa;
    }
  });

  root.querySelectorAll("#ativ-emp-filter .emp-filter-btn[data-aemp]").forEach(btn => {
    btn.addEventListener("click", () => {
      ativState.filtroEmpresa = btn.dataset.aemp || "todas";
      renderAtividades();
    });
  });
  root.querySelector("#ativ-btn-empresas")?.addEventListener("click", () => {
    abrirModalEmpresas(() => renderAtividades());
  });

  root.querySelector("#ativ-btn-gerar-lista")?.addEventListener("click", () => {
    ativState.listModalEmpresa = ativState.filtroEmpresa || "todas";
    ativState.listModalCliente = "";
    ativState.listModalUrgentes = false;
    ativState.listModalOpen = true;
    renderAtividades();
  });

  if (ativState.listModalOpen) {
    const closeLs = () => { ativState.listModalOpen = false; renderAtividades(); };
    root.querySelector("#ativ-lista-close")?.addEventListener("click", closeLs);
    root.querySelector("#ativ-lista-modal")?.addEventListener("click", (e) => { if (e.target.id === "ativ-lista-modal") closeLs(); });
    root.querySelectorAll("#ativ-lista-emp-chips .emp-quick-chip").forEach(b => {
      b.addEventListener("click", () => {
        ativState.listModalEmpresa = b.dataset.lemp || "todas";
        renderAtividades();
      });
    });
    root.querySelector("#ativ-lista-urg")?.addEventListener("change", (e) => {
      ativState.listModalUrgentes = !!e.target.checked;
      renderAtividades();
    });
    root.querySelector("#ativ-lista-clear-cli")?.addEventListener("click", () => {
      ativState.listModalCliente = "";
      renderAtividades();
    });
    root.querySelector("#ativ-lista-copy")?.addEventListener("click", async () => {
      const ta = root.querySelector("#ativ-lista-txt");
      const txt = ta?.value || "";
      try {
        await navigator.clipboard.writeText(txt);
      } catch {
        if (ta) { ta.select(); document.execCommand("copy"); }
      }
      emit("toast", { msg: "Lista copiada! É só colar no WhatsApp.", type: "ok" });
    });
    root.querySelector("#ativ-lista-wa")?.addEventListener("click", () => {
      const txt = root.querySelector("#ativ-lista-txt")?.value || "";
      window.open(`https://wa.me/?text=${encodeURIComponent(txt)}`, "_blank", "noopener");
    });
  }

  root.querySelector("#ativ-quick-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const titulo = String(root.querySelector("#ativ-q-titulo")?.value || "").trim();
    if (!titulo) return;
    // Se digitou um pedido de lista no campo rápido, abre a lista em vez de criar tarefa
    const checkCmd = parseComandoVozPendencia(titulo, ativState.projetosCache);
    if (checkCmd.acao === "listar") {
      ativState.listModalEmpresa = checkCmd.empresa ? normKey(checkCmd.empresa) : "todas";
      ativState.listModalCliente = checkCmd.cliente || "";
      ativState.listModalUrgentes = !!checkCmd.somenteUrgentes;
      ativState.listModalOpen = true;
      if (checkCmd.empresa) ativState.filtroEmpresa = normKey(checkCmd.empresa);
      renderAtividades();
      return;
    }
    const cliente = String(root.querySelector("#ativ-q-cliente")?.value || "").trim();
    const matchedProj = ativState.projetosCache.find(p => normKey(p.cliente) === normKey(cliente));
    const empSel = String(root.querySelector("#ativ-q-empresa")?.value || "").trim();
    const empresa = empSel || String(matchedProj?.empresa || "").trim();
    const payload = {
      titulo,
      cliente,
      empresa,
      projeto_id: matchedProj ? (state.cloudMode ? matchedProj.id : (matchedProj.projetoId || null)) : null,
      status: root.querySelector("#ativ-q-status")?.value || "a_fazer",
      prioridade: root.querySelector("#ativ-q-prio")?.value || "media",
      data_recebimento: root.querySelector("#ativ-q-recebimento")?.value || hojeISO(),
      prazo: root.querySelector("#ativ-q-prazo")?.value || null,
      responsavel: state.cloudMember?.nome || "",
      observacoes: "",
      ordem: getNextEndOrdem()
    };
    try {
      const saved = await salvarAtividadeAPI(payload);
      ativState.items.push(saved);
      ativState.quickCliente = "";
      ativState.quickEmpresa = "";
      ativState.quickStatus = "a_fazer";
      updateSidebarGestaoBadges();
      emit("toast", { msg: "Pendência adicionada!", type: "ok" });
      renderAtividades();
      setTimeout(() => document.getElementById("ativ-q-titulo")?.focus(), 40);
    } catch (err) {
      emit("toast", { msg: "Erro ao criar pendência: " + err.message, type: "err" });
    }
  });

  root.querySelector("#ativ-search")?.addEventListener("input", (e) => {
    ativState.search = e.target.value;
    renderAtividades();
    const inp = document.getElementById("ativ-search");
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });

  root.querySelector("#ativ-show-done")?.addEventListener("change", (e) => {
    ativState.showConcluidas = e.target.checked;
    if (!e.target.checked && ativState.kpiFilter === "concluidas") ativState.kpiFilter = "todas";
    renderAtividades();
  });

  root.querySelectorAll("[data-aview]").forEach(btn => {
    btn.addEventListener("click", () => {
      ativState.viewMode = btn.dataset.aview === "tabela" ? "tabela" : "cards";
      try { localStorage.setItem("ed_ativ_view_mode", ativState.viewMode); } catch { /* ignore */ }
      renderAtividades();
    });
  });

  root.querySelector("#ativ-card-new-btn")?.addEventListener("click", () => {
    const form = document.getElementById("ativ-quick-form");
    form?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => document.getElementById("ativ-q-titulo")?.focus(), 180);
  });

  // Arrastar e soltar cards (mesmo sistema das colunas laterais)
  const cardEls = Array.from(root.querySelectorAll(".notion-card[draggable='true']"));
  if (cardEls.length) {
    let draggedId = null;
    const clearDragClasses = () => {
      cardEls.forEach(el => el.classList.remove("dragging", "drag-over-left", "drag-over-right"));
    };
    cardEls.forEach((card, visIdx) => {
      card.addEventListener("dragstart", (e) => {
        if (e.target && e.target.closest("input, button, a")) {
          e.preventDefault();
          return;
        }
        draggedId = card.dataset.id;
        card.classList.add("dragging");
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", draggedId);
        }
      });
      card.addEventListener("dragover", (e) => {
        if (!draggedId || card.dataset.id === draggedId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        const rect = card.getBoundingClientRect();
        const after = (e.clientX - rect.left) > rect.width / 2;
        cardEls.forEach(el => {
          if (el !== card) el.classList.remove("drag-over-left", "drag-over-right");
        });
        card.classList.toggle("drag-over-right", after);
        card.classList.toggle("drag-over-left", !after);
      });
      card.addEventListener("dragleave", () => {
        card.classList.remove("drag-over-left", "drag-over-right");
      });
      card.addEventListener("drop", (e) => {
        e.preventDefault();
        const fromId = draggedId || e.dataTransfer?.getData("text/plain");
        const toId = card.dataset.id;
        const rect = card.getBoundingClientRect();
        const after = (e.clientX - rect.left) > rect.width / 2;
        draggedId = null;
        clearDragClasses();
        if (fromId && toId && fromId !== toId) {
          reordenarAtividade(fromId, toId, after);
        }
      });
      card.addEventListener("dragend", () => {
        draggedId = null;
        clearDragClasses();
      });

      card.querySelector(".ativ-move-prev")?.addEventListener("click", () => {
        if (visIdx <= 0) return;
        const prevId = cardEls[visIdx - 1]?.dataset.id;
        if (prevId) reordenarAtividade(card.dataset.id, prevId, false);
      });
      card.querySelector(".ativ-move-next")?.addEventListener("click", () => {
        if (visIdx >= cardEls.length - 1) return;
        const nextId = cardEls[visIdx + 1]?.dataset.id;
        if (nextId) reordenarAtividade(card.dataset.id, nextId, true);
      });
    });
  }

  root.querySelectorAll("[data-grp]").forEach(btn => {
    btn.addEventListener("click", () => {
      ativState.groupBy = btn.dataset.grp;
      renderAtividades();
    });
  });

  root.querySelectorAll("[data-open-proj]").forEach(el => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pid = el.dataset.openProj;
      if (pid) emit("abrirCliente", { id: pid });
    });
  });

  root.querySelectorAll(".monday-group-head[data-gkey]").forEach(head => {
    head.addEventListener("click", () => {
      const k = head.dataset.gkey;
      if (ativState.collapsedGroups.has(k)) ativState.collapsedGroups.delete(k);
      else ativState.collapsedGroups.add(k);
      renderAtividades();
    });
  });

  root.querySelectorAll(".ativ-add-here").forEach(btn => {
    btn.addEventListener("click", () => {
      ativState.quickCliente = btn.dataset.cli || "";
      ativState.quickEmpresa = btn.dataset.emp || "";
      ativState.quickStatus = btn.dataset.st && btn.dataset.st !== "concluido" ? btn.dataset.st : "a_fazer";
      const qCli = document.getElementById("ativ-q-cliente");
      const qEmp = document.getElementById("ativ-q-empresa");
      const qSt = document.getElementById("ativ-q-status");
      const qTit = document.getElementById("ativ-q-titulo");
      if (qCli) qCli.value = ativState.quickCliente;
      if (qEmp) qEmp.value = ativState.quickEmpresa;
      if (qSt) qSt.value = ativState.quickStatus;
      qTit?.focus();
    });
  });

  // Clique na pílula Empresa -> alterna rapidamente entre as empresas do Controle de Comissões
  root.querySelectorAll(".monday-emp-pill").forEach(btn => {
    btn.addEventListener("click", async () => {
      const it = ativState.items.find(x => x.id === btn.dataset.id);
      if (!it) return;
      const cycle = [...getEmpresasOrigemOptions(state.config), ""];
      const curEmp = resolverEmpresaAtividade(it);
      const curIdx = cycle.findIndex(c => normKey(c) === normKey(curEmp));
      const nextEmp = cycle[(curIdx + 1) % cycle.length];
      try {
        const saved = await salvarAtividadeAPI({ ...it, empresa: nextEmp });
        const idx = ativState.items.findIndex(x => x.id === it.id);
        if (idx >= 0) ativState.items[idx] = saved || { ...it, empresa: nextEmp };
        renderAtividades();
      } catch (err) {
        emit("toast", { msg: "Erro ao mudar empresa: " + err.message, type: "err" });
      }
    });
  });

  // Checkbox concluir/reabrir
  root.querySelectorAll(".ativ-done-chk").forEach(chk => {
    chk.addEventListener("change", async () => {
      const it = ativState.items.find(x => x.id === chk.dataset.id);
      if (!it) return;
      const nextSt = chk.checked ? "concluido" : "a_fazer";
      try {
        const saved = await salvarAtividadeAPI({ ...it, status: nextSt });
        const idx = ativState.items.findIndex(x => x.id === it.id);
        if (idx >= 0) ativState.items[idx] = saved || { ...it, status: nextSt };
        updateSidebarGestaoBadges();
        renderAtividades();
      } catch (err) {
        emit("toast", { msg: "Erro ao atualizar: " + err.message, type: "err" });
      }
    });
  });

  // Clique na pílula Status -> alterna para o próximo status (estilo Monday)
  root.querySelectorAll(".monday-status-pill").forEach(btn => {
    btn.addEventListener("click", async () => {
      const it = ativState.items.find(x => x.id === btn.dataset.id);
      if (!it) return;
      const curIdx = STATUS_ORDER.indexOf(it.status);
      const nextSt = STATUS_ORDER[(curIdx + 1) % STATUS_ORDER.length];
      try {
        const saved = await salvarAtividadeAPI({ ...it, status: nextSt });
        const idx = ativState.items.findIndex(x => x.id === it.id);
        if (idx >= 0) ativState.items[idx] = saved || { ...it, status: nextSt };
        updateSidebarGestaoBadges();
        renderAtividades();
      } catch (err) {
        emit("toast", { msg: "Erro ao mudar status: " + err.message, type: "err" });
      }
    });
  });

  // Clique na pílula Prioridade -> alterna
  root.querySelectorAll(".monday-prio-pill").forEach(btn => {
    btn.addEventListener("click", async () => {
      const it = ativState.items.find(x => x.id === btn.dataset.id);
      if (!it) return;
      const curIdx = PRIO_ORDER.indexOf(it.prioridade);
      const nextPr = PRIO_ORDER[(curIdx + 1) % PRIO_ORDER.length];
      try {
        const saved = await salvarAtividadeAPI({ ...it, prioridade: nextPr });
        const idx = ativState.items.findIndex(x => x.id === it.id);
        if (idx >= 0) ativState.items[idx] = saved || { ...it, prioridade: nextPr };
        renderAtividades();
      } catch (err) {
        emit("toast", { msg: "Erro ao mudar prioridade: " + err.message, type: "err" });
      }
    });
  });

  root.querySelectorAll(".ativ-edit-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const it = ativState.items.find(x => x.id === btn.dataset.id);
      if (!it) return;
      ativState.editingItem = { ...it };
      renderAtividades();
    });
  });

  root.querySelectorAll(".ativ-del-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      emit("confirm", {
        title: "Excluir pendência?",
        msg: "Tem certeza que deseja excluir esta pendência?",
        okLabel: "Excluir",
        onOk: async () => {
          try {
            await excluirAtividadeAPI(btn.dataset.id);
            ativState.items = ativState.items.filter(x => x.id !== btn.dataset.id);
            updateSidebarGestaoBadges();
            emit("toast", { msg: "Pendência excluída.", type: "ok" });
            renderAtividades();
          } catch (err) {
            emit("toast", { msg: "Erro ao excluir: " + err.message, type: "err" });
          }
        }
      });
    });
  });

  if (ativState.editingItem) {
    const closeEd = () => { ativState.editingItem = null; renderAtividades(); };
    const empEdInp = root.querySelector("#ativ-e-empresa");
    const syncEdEmpChips = () => {
      const cur = normKey(empEdInp?.value || "");
      root.querySelectorAll("#ativ-e-emp-chips .emp-quick-chip").forEach(b => {
        const bv = normKey(b.dataset.emp || "");
        b.classList.toggle("active", Boolean(bv && bv === cur));
      });
    };
    root.querySelectorAll("#ativ-e-emp-chips .emp-quick-chip").forEach(b => {
      b.addEventListener("click", () => {
        if (empEdInp) empEdInp.value = b.dataset.emp || "";
        syncEdEmpChips();
      });
    });
    empEdInp?.addEventListener("input", syncEdEmpChips);
    root.querySelector("#ativ-e-cancel")?.addEventListener("click", closeEd);
    root.querySelector("#ativ-edit-modal")?.addEventListener("click", (e) => { if (e.target.id === "ativ-edit-modal") closeEd(); });
    root.querySelector("#ativ-e-save")?.addEventListener("click", async () => {
      const titulo = String(root.querySelector("#ativ-e-titulo")?.value || "").trim();
      if (!titulo) {
        emit("toast", { msg: "Informe o título da pendência.", type: "warn" });
        return;
      }
      const cliente = String(root.querySelector("#ativ-e-cliente")?.value || "").trim();
      const matchedProj = ativState.projetosCache.find(p => normKey(p.cliente) === normKey(cliente));
      const empresa = String(root.querySelector("#ativ-e-empresa")?.value || "").trim();
      const payload = {
        ...ativState.editingItem,
        titulo,
        cliente,
        empresa,
        projeto_id: matchedProj ? (state.cloudMode ? matchedProj.id : (matchedProj.projetoId || null)) : ativState.editingItem.projeto_id,
        responsavel: String(root.querySelector("#ativ-e-resp")?.value || "").trim(),
        status: root.querySelector("#ativ-e-status")?.value || "a_fazer",
        prioridade: root.querySelector("#ativ-e-prio")?.value || "media",
        data_recebimento: root.querySelector("#ativ-e-recebimento")?.value || null,
        prazo: root.querySelector("#ativ-e-prazo")?.value || null,
        observacoes: root.querySelector("#ativ-e-obs")?.value || ""
      };
      try {
        const saved = await salvarAtividadeAPI(payload);
        const idx = ativState.items.findIndex(x => x.id === ativState.editingItem.id);
        if (idx >= 0) ativState.items[idx] = saved || payload;
        ativState.editingItem = null;
        updateSidebarGestaoBadges();
        emit("toast", { msg: "Pendência atualizada.", type: "ok" });
        renderAtividades();
      } catch (err) {
        emit("toast", { msg: "Erro ao salvar: " + err.message, type: "err" });
      }
    });
  }
}
