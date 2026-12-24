/* Módulos Orçamento, Contrato (fonte única de itens) e Configurações do Sistema */

import { state, emit, setDirty, savePref } from "./estado.js";
import { escapeHtml, iconSvg, round2, uid } from "./utils.js";
import { openConfirmModal } from "./ui.js";
import { renderApresentacao } from "./apresentacao.js";
import { renderClientesHome } from "./clientes.js";
import { renderAtividades, renderComissoes } from "./gestao.js";
import {
  cloudListMembros,
  cloudListConvites,
  cloudConvidarEmail,
  cloudRemoverConvite,
  cloudRemoverMembro
} from "./cloud.js";
import {
  abrirCaminhoNoSistema,
  abrirPastaProjeto,
  carregarConfigAPI,
  criarPastaDriveAPI,
  gerarContratoAPI,
  gerarOrcamentoAPI,
  gerarOrcamentoIaAPI,
  importarOrcamentoArquivoAPI,
  openPdfPreviewModal,
  proximoPedidoAPI,
  salvarConfigAPI,
  salvarProjetoSilencioso,
  testarIaAPI,
  getProcessedLogoMeta,
  resolveImgUrl,
  resolveLogoProcessedUrl,
  uploadOrInlineAsset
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

const BR_UFS = new Set([
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG",
  "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO"
]);

function _parseMoneyBrToken(raw) {
  let s = String(raw || "").trim().toLowerCase();
  if (!s) return 0;
  const isMil = /\bmil\b/.test(s);
  s = s.replace(/r\$\s*/g, "").replace(/\bmil\b/g, "").replace(/\s+/g, "");
  if (!s) return 0;
  if (s.includes(",") && s.includes(".")) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (s.includes(",")) {
    s = s.replace(",", ".");
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, "");
  }
  const v = parseFloat(s);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return isMil && v < 1000 ? round2(v * 1000) : round2(v);
}

export function parseDadosWhatsAppContrato(rawText) {
  const out = {
    nome: "",
    cpf: "",
    rg: "",
    endereco: "",
    cidade: "",
    uf: "",
    cep: "",
    celular: "",
    dataNascimento: "",
    email: "",
    prazoEntrega: "",
    parcelas: []
  };
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map(ln => ln
      .replace(/[*_~`]+/g, "")
      .replace(/^[\s•\-\u2022\u25CF\u25AA\u2705\u2611\uD83D\uDCCD\uD83D\uDCDE\uD83D\uDC64\uD83C\uDFE0\uD83D\uDCB0\u27A1\uFE0F]+/u, "")
      .replace(/\s+/g, " ")
      .trim()
    )
    .filter(Boolean);

  const bairroExtra = [];
  const remaining = [];

  for (const origLine of lines) {
    let ln = origLine;
    let consumed = false;

    // 1) E-mail
    const mEmail = ln.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    if (mEmail && !out.email) {
      out.email = mEmail[0].trim();
      ln = ln.replace(mEmail[0], " ").replace(/^(?:e-?mail|mail)[:\s\-]*/i, "").trim();
      if (!ln) continue;
    }

    // 2) CPF
    const mCpfLbl = ln.match(/\bcpf[:\s\-]*([0-9.\-\s]{11,16})/i);
    const mCpfStd = !mCpfLbl ? ln.match(/\b(\d{3}\.\d{3}\.\d{3}-\d{2})\b/) : null;
    if ((mCpfLbl || mCpfStd) && !out.cpf) {
      const digits = (mCpfLbl ? mCpfLbl[1] : mCpfStd[1]).replace(/\D/g, "");
      if (digits.length === 11) {
        out.cpf = maskCPF(digits);
        consumed = true;
        if (mCpfLbl) ln = ln.replace(mCpfLbl[0], " ").trim();
        else ln = ln.replace(mCpfStd[0], " ").trim();
        if (!ln) continue;
      }
    }

    // 3) RG
    const mRg = ln.match(/\brg[:\s\-]*([0-9A-Za-z.\-\/ ]{5,18})/i);
    if (mRg && !out.rg) {
      out.rg = mRg[1].trim();
      consumed = true;
      ln = ln.replace(mRg[0], " ").trim();
      if (!ln) continue;
    }

    // 4) CEP (com rótulo, 00000-000 ou linha só com 8 dígitos)
    const mCepLbl = ln.match(/\bcep[:\s\-]*(\d{5}-?\d{3}|\d{8})/i);
    const mCepStd = !mCepLbl ? ln.match(/\b(\d{5}-\d{3})\b/) : null;
    const mCepOnly = (!mCepLbl && !mCepStd) ? ln.match(/^(\d{8})$/) : null;
    if ((mCepLbl || mCepStd || mCepOnly) && !out.cep) {
      const cepRaw = (mCepLbl ? mCepLbl[1] : (mCepStd ? mCepStd[1] : mCepOnly[1])).replace(/\D/g, "");
      if (cepRaw.length === 8) {
        out.cep = maskCEP(cepRaw);
        consumed = true;
        const tok = mCepLbl ? mCepLbl[0] : (mCepStd ? mCepStd[0] : mCepOnly[0]);
        ln = ln.replace(tok, " ").replace(/[\s,\-\/]+$/, "").trim();
        if (!ln) continue;
      }
    }

    // 5) Pagamento / Parcelas (ex.: "50.000 de entrada", "100.000 na entrega", "3x de 10.000")
    const hasPayWord = /\b(entrada|sinal|entrega|montagem|parcela|parcelas|pix|cart[aã]o|cheque|boleto|financiamento|\d+\s*x\s*(?:de)?)\b/i.test(ln);
    const hasMoney = /(?:r\$\s*)?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{4,}(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?\s*mil\b/i.test(ln);
    if (hasPayWord && hasMoney) {
      const segments = ln.split(/\s*(?:\/|\+|;| e )\s*(?=(?:r\$\s*)?\d|\b(?:entrada|sinal|entrega|parcela|pix|cart[aã]o|cheque|boleto)\b)/i);
      let addedAny = false;
      for (const seg of segments) {
        const sTrim = seg.trim();
        if (!sTrim) continue;
        const mNx = sTrim.match(/\b(\d{1,2})\s*(?:x|parcelas?)\s*(?:de\s*)?(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?(?:\s*mil)?)/i);
        if (mNx) {
          const n = Math.max(1, Math.min(36, parseInt(mNx[1], 10) || 1));
          const v = _parseMoneyBrToken(mNx[2]);
          if (v > 0) {
            let cond = "PARCELADO";
            if (/cart[aã]o/i.test(sTrim)) cond = "CARTÃO";
            else if (/cheque/i.test(sTrim)) cond = "CHEQUE";
            else if (/boleto/i.test(sTrim)) cond = "BOLETO";
            else if (/pix/i.test(sTrim)) cond = "PIX";
            for (let i = 0; i < n; i++) {
              out.parcelas.push({ parc: String(out.parcelas.length + 1), banco: "", condicao: cond, cheque: "", vencimento: "", valor: v });
            }
            addedAny = true;
            continue;
          }
        }
        const mVal = sTrim.match(/(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{4,}(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?\s*mil\b)/i);
        if (mVal) {
          const v = _parseMoneyBrToken(mVal[1]);
          if (v > 0) {
            let cond = "PARCELA";
            if (/\b(entrada|sinal)\b/i.test(sTrim)) cond = "ENTRADA";
            else if (/\b(entrega|montagem)\b/i.test(sTrim)) cond = "ENTREGA";
            else if (/\bpix\b/i.test(sTrim)) cond = "PIX";
            else if (/\bcart[aã]o\b/i.test(sTrim)) cond = "CARTÃO";
            else if (/\bcheque\b/i.test(sTrim)) cond = "CHEQUE";
            else if (/\bboleto\b/i.test(sTrim)) cond = "BOLETO";
            const mVenc = sTrim.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
            out.parcelas.push({
              parc: String(out.parcelas.length + 1),
              banco: "",
              condicao: cond,
              cheque: "",
              vencimento: mVenc ? mVenc[1] : "",
              valor: v
            });
            addedAny = true;
          }
        }
      }
      if (addedAny) continue;
    }

    // 6) Prazo de entrega ou Data de nascimento
    const mData = ln.match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
    if (mData) {
      if (/\b(prazo|entrega)\b/i.test(ln) && !out.prazoEntrega) {
        out.prazoEntrega = `Até ${mData[1]}`;
        continue;
      }
      if (/\b(nasc|nascimento|anivers)/i.test(ln) && !out.dataNascimento) {
        out.dataNascimento = mData[1];
        continue;
      }
      if (!out.dataNascimento && !/\b(venc|parcela|fechamento)\b/i.test(ln)) {
        out.dataNascimento = mData[1];
        consumed = true;
        ln = ln.replace(mData[0], " ").trim();
        if (!ln) continue;
      }
    }

    // 7) Celular / Telefone
    const mCelLbl = ln.match(/\b(?:cel|celular|tel|telefone|whats(?:app)?|zap|fone)[:\s\-]*([+\d()\s\-]{8,20})/i);
    const mCelStd = !mCelLbl ? ln.match(/(?:\+?55\s*)?(?:\(?\d{2}\)?\s*)9?\d{4}[-\s]?\d{4}\b/) : null;
    if ((mCelLbl || mCelStd) && !out.celular) {
      let digits = (mCelLbl ? mCelLbl[1] : mCelStd[0]).replace(/\D/g, "");
      if (digits.startsWith("55") && digits.length >= 12) digits = digits.slice(2);
      if (digits.length === 10 || digits.length === 11) {
        out.celular = maskCelular(digits);
        consumed = true;
        ln = ln.replace(mCelLbl ? mCelLbl[0] : mCelStd[0], " ").trim();
        if (!ln) continue;
      }
    }

    // 8) Labels explícitos de Nome / Endereço / Bairro / Cidade / UF
    const mNomeLbl = ln.match(/^(?:nome(?:\s+completo)?|cliente|contratante)[:\s\-]+(.+)$/i);
    if (mNomeLbl && !out.nome) {
      out.nome = mNomeLbl[1].trim();
      continue;
    }
    const mEndLbl = ln.match(/^(?:end|endere[çc]o|logradouro|resid[êe]ncia)[:\s\-]+(.+)$/i);
    if (mEndLbl && !out.endereco) {
      out.endereco = mEndLbl[1].trim();
      continue;
    }
    const mBairroLbl = ln.match(/^(?:bairro|complemento|condom[ií]nio|cond\.?)[:\s\-]+(.+)$/i);
    if (mBairroLbl) {
      bairroExtra.push(mBairroLbl[1].trim());
      continue;
    }
    const mUfLbl = ln.match(/^(?:uf|estado)[:\s\-]+([A-Za-z]{2})$/i);
    if (mUfLbl && BR_UFS.has(mUfLbl[1].toUpperCase())) {
      out.uf = mUfLbl[1].toUpperCase();
      continue;
    }

    // 9) Cidade + UF na mesma linha (ex.: "Rondonópolis MT", "Rondonópolis - MT", "Cidade: Cuiabá - MT")
    const mCidUf = ln.match(/^(?:cidade[:\s\-]+)?([A-Za-zÀ-ÿ\s'.-]{2,40}?)[\s,\-\/]+([A-Za-z]{2})$/i);
    if (mCidUf && BR_UFS.has(mCidUf[2].toUpperCase()) && !/\b(rua|av\.?|avenida|alameda|travessa|quadra|lote|n[°ºo]?)\b/i.test(mCidUf[1])) {
      if (!out.cidade) out.cidade = mCidUf[1].trim().replace(/[\s,\-\/]+$/, "");
      if (!out.uf) out.uf = mCidUf[2].toUpperCase();
      continue;
    }
    const mCidLbl = ln.match(/^cidade[:\s\-]+(.+)$/i);
    if (mCidLbl && !out.cidade) {
      out.cidade = mCidLbl[1].trim();
      continue;
    }

    // 10) Endereço por palavra-chave inicial
    if (!out.endereco && /^(?:rua|r\.|av\.?|avenida|alameda|travessa|rodovia|estrada|quadra|qd\.?|lote|lt\.?|condom[ií]nio|cond\.?|residencial|setor|jardim|jd\.?)\b/i.test(ln)) {
      out.endereco = ln;
      continue;
    }

    if (!consumed && ln) remaining.push(ln);
  }

  // Anexar bairro/complemento ao endereço quando vier separado
  if (bairroExtra.length) {
    out.endereco = [out.endereco, ...bairroExtra].filter(Boolean).join(", ");
  }

  // Nome provável: primeira linha restante só com letras (pelo menos 2 palavras)
  if (!out.nome) {
    for (const r of remaining) {
      if (!/\d/.test(r) && !/@/.test(r) && r.split(/\s+/).length >= 2 && r.length >= 5) {
        out.nome = r;
        break;
      }
    }
  }

  return out;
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

const FALLBACK_MODELO_ORC = "Armários: corpo 15mm padrão branco, portas e tamponamento 18mm padrão [cor].";
const CHIPS_DETALHES_ORC = [
  { label: "+ LED", texto: "com perfil de LED" },
  { label: "+ Vidro", texto: "portas em vidro incolor" },
  { label: "+ Espelho", texto: "portas em espelho" },
  { label: "+ Metalon", texto: "com estrutura em metalon" },
  { label: "+ Curvo", texto: "com detalhe curvo" },
  { label: "+ Prat. 30mm", texto: "prateleiras 30mm" },
  { label: "+ Frisado", texto: "com detalhe frisado" },
  { label: "+ Cava", texto: "com puxador cava" }
];

function normTextoSemAcento(t) {
  return String(t || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[_\-/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buscarModeloAmbienteOffline(nomeAmbiente) {
  const n = normTextoSemAcento(nomeAmbiente);
  if (!n) return FALLBACK_MODELO_ORC;
  const modelos = state.config?.orcamentoPadrao?.modelosAmbiente || [];
  let bestScore = 0;
  let bestTxt = "";
  for (const mod of modelos) {
    const texto = String(mod.texto || "").trim();
    if (!texto) continue;
    const pals = String(mod.palavrasChave || mod.titulo || "")
      .split(/[,;\n]+/)
      .map(x => normTextoSemAcento(x))
      .filter(Boolean);
    for (const p of pals) {
      if (p && n.includes(p) && p.length > bestScore) {
        bestScore = p.length;
        bestTxt = texto;
      }
    }
  }
  return bestTxt || FALLBACK_MODELO_ORC;
}

export function puxarAmbientesDaApresentacao(substituirTudo = false) {
  const paginas = state.projeto.apresentacao?.paginas || [];
  const mapa = new Map(); // normKey -> bonito

  const embelezarAmbiente = (raw) => {
    let s = String(raw || "").trim();
    s = s.replace(/\s*\([^)]*\)\s*$/, "").trim();
    if (!s) return "";
    // Converte ALL CAPS ("SALA INTEGRADA", "WC SUITE 1") para capitalização amigável
    const words = s.toLowerCase().split(/\s+/).map(w => {
      if (w === "wc" || w === "tv" || w === "led") return w.toUpperCase();
      if (w === "suite") return "Suíte";
      if (w === "circulacao") return "Circulação";
      if (w === "de" || w === "da" || w === "do" || w === "e") return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    });
    return words.join(" ");
  };

  for (const pag of paginas) {
    if (pag.modelo === "capa" || pag.modelo === "encerramento") continue;
    const faixa = (pag.blocos || []).find(b => b.tipo === "faixa_titulo" && String(b.texto || "").trim());
    const raw = faixa?.texto || pag.titulo || "";
    const bonito = embelezarAmbiente(raw);
    if (!bonito || /^apartamento$/i.test(bonito) || /^novo ambiente$/i.test(bonito)) continue;
    const key = bonito.toLowerCase();
    if (!mapa.has(key)) mapa.set(key, bonito);
  }

  ensureDocStructures();
  const orc = state.projeto.orcamento;
  let adicionados = 0;
  if (substituirTudo) {
    orc.itens = Array.from(mapa.values()).map(amb => ({
      id: uid("item"),
      ambiente: amb,
      titulo: amb,
      descricao: buscarModeloAmbienteOffline(amb),
      valor: "",
      quantidade: 1
    }));
    adicionados = orc.itens.length;
  } else {
    const porKey = new Map();
    for (const it of (orc.itens || [])) {
      const k = String(it.ambiente || it.titulo || "").trim().toLowerCase();
      if (k && !porKey.has(k)) porKey.set(k, it);
    }
    for (const [key, amb] of mapa.entries()) {
      const ex = porKey.get(key);
      if (!ex) {
        const novo = {
          id: uid("item"),
          ambiente: amb,
          titulo: amb,
          descricao: buscarModeloAmbienteOffline(amb),
          valor: "",
          quantidade: 1
        };
        orc.itens.push(novo);
        porKey.set(key, novo);
        adicionados++;
      } else if (!String(ex.descricao || "").trim()) {
        ex.descricao = buscarModeloAmbienteOffline(amb);
      }
    }
  }
  return { adicionados, totalUnicos: mapa.size };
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

export function syncDatasAutomaticasDoc() {
  const proj = state.projeto;
  if (!proj) return;
  const hoje = hojeDDMMYYYY();
  if (proj.orcamento && proj.orcamento.dataAuto !== false) {
    proj.orcamento.data = hoje;
  }
  if (proj.contrato && proj.contrato.dataAuto !== false) {
    proj.contrato.dataFechamento = hoje;
    proj.contrato.dataAssinatura = hoje;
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
      dataAuto: true,
      validadeDias: Number(cfg.orcamentoPadrao?.validadeDias || 7),
      itens: [],
      obsItens: cloneJson(cfg.orcamentoPadrao?.obsItens || [])
    };
  }
  const orc = proj.orcamento;
  if (orc.dataAuto === undefined) orc.dataAuto = true;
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
  if (!orc.margemPadrao || typeof orc.margemPadrao !== "object") {
    orc.margemPadrao = { pct1: 12, pct2: 12 };
  } else if (orc.margemPadrao.pct1 === undefined) {
    // Migração suave do formato antigo { etapas, pct }
    const et = parseInt(orc.margemPadrao.etapas, 10);
    const pc = parseNumBR(orc.margemPadrao.pct);
    const pBase = Number.isFinite(pc) && pc >= 0 ? pc : 12;
    if (et === 0) orc.margemPadrao = { pct1: 0, pct2: 0 };
    else if (et === 1) orc.margemPadrao = { pct1: pBase, pct2: 0 };
    else orc.margemPadrao = { pct1: pBase, pct2: pBase };
  } else {
    const p1 = parseNumBR(orc.margemPadrao.pct1);
    const p2 = parseNumBR(orc.margemPadrao.pct2);
    orc.margemPadrao.pct1 = Number.isFinite(p1) && p1 >= 0 ? p1 : 12;
    orc.margemPadrao.pct2 = Number.isFinite(p2) && p2 >= 0 ? p2 : 0;
  }
  if (!Array.isArray(orc.historico)) {
    orc.historico = [];
  }
  (orc.itens || []).forEach(it => {
    if (!it || typeof it !== "object") return;
    if (it.valor !== "" && it.valor !== null && it.valor !== undefined) {
      const nv = parseNumBR(it.valor);
      if (nv > 0) it.valor = arredondarRealInteiro(nv);
    }
    if (it.valorManual !== "" && it.valorManual !== null && it.valorManual !== undefined) {
      const nm = parseNumBR(it.valorManual);
      if (nm > 0) it.valorManual = arredondarRealInteiro(nm);
    }
  });
  if (!orc.formasPagamento || typeof orc.formasPagamento !== "object") {
    orc.formasPagamento = createDefaultFormasPagamento();
  } else if (!Array.isArray(orc.formasPagamento.opcoes)) {
    orc.formasPagamento.opcoes = createDefaultFormasPagamento().opcoes;
  }

  if (!proj.contrato) {
    proj.contrato = {
      pedidoNumero: "",
      dataFechamento: hojeDDMMYYYY(),
      dataAssinatura: hojeDDMMYYYY(),
      dataAuto: true,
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
  if (con.dataAuto === undefined) con.dataAuto = true;
  if (!con.nome) con.nome = orc.cliente || cliProj;
  if (!con.dataFechamento) con.dataFechamento = hojeDDMMYYYY();
  if (!con.dataAssinatura) con.dataAssinatura = con.dataFechamento || hojeDDMMYYYY();
  if (!con.localAssinatura) con.localAssinatura = String(cfg.contratoPadrao?.localAssinatura || "");
  if (!Array.isArray(con.parcelas)) con.parcelas = [];
  if (!Array.isArray(con.clausulas)) con.clausulas = cloneJson(cfg.contratoPadrao?.clausulas || []);
  if (!con.extras) con.extras = {};
  syncDatasAutomaticasDoc();
}

function arredondarRealInteiro(val) {
  const v = Number(val || 0);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.floor((Math.round(v * 100) + 50) / 100);
}

function calcTotalItensOrcamento() {
  const itens = state.projeto.orcamento?.itens || [];
  let sum = 0;
  for (const it of itens) sum += parseNumBR(it.valor);
  return round2(sum);
}

// =============================================================================
// Calculadora Interna de Acessórios e Extras (NÃO vaza no PDF/XLSX/Contrato)
// =============================================================================

const expandedAcessoriosIds = new Set();
let orcSubView = (() => {
  try {
    const sp = new URLSearchParams(window.location.search);
    const s = sp.get("sub");
    if (s === "custos" || s === "cliente") return s;
    const ss = sessionStorage.getItem("ed_orc_subview");
    if ((sp.get("aba") === "orcamento" || sessionStorage.getItem("ed_active_tab") === "orcamento") && (ss === "custos" || ss === "cliente")) {
      return ss;
    }
  } catch { /* ignore */ }
  return "cliente";
})(); // 'cliente' | 'custos'

function syncTabUrl(tab, sub = "") {
  try {
    const url = new URL(window.location.href);
    const hasProj = url.searchParams.has("projetoId") || url.searchParams.has("projeto");
    if (tab && (tab !== "clientes" || hasProj)) {
      url.searchParams.set("aba", tab);
    } else {
      url.searchParams.delete("aba");
    }
    if (tab === "orcamento" && sub === "custos") {
      url.searchParams.set("sub", "custos");
    } else {
      url.searchParams.delete("sub");
    }
    const qs = url.searchParams.toString();
    window.history.replaceState(null, "", url.pathname + (qs ? `?${qs}` : ""));
  } catch { /* ignore */ }
  try {
    if (tab) sessionStorage.setItem("ed_active_tab", tab);
    sessionStorage.setItem("ed_orc_subview", tab === "orcamento" ? (sub || "cliente") : "cliente");
  } catch { /* ignore */ }
}
let orcShowPreview = (() => {
  try { return localStorage.getItem("ed_orc_show_preview") === "1"; } catch { return false; }
})();

function autoResizeOrcTextarea(el) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.max(58, el.scrollHeight + 2) + "px";
}

function autoResizeAllOrcTextareas() {
  document.querySelectorAll(".orc-it-desc").forEach(autoResizeOrcTextarea);
}

function quebrarTextoPorItem(texto) {
  const s = String(texto || "").replace(/\r\n/g, "\n").trim();
  if (!s) return "";
  const linhas = s.split(/\n+/).map(ln => ln.trim()).filter(Boolean);
  const out = [];
  for (const ln of linhas) {
    const quebrada = ln.replace(
      /(?<!\b(?:Obs|Sr|Sra|Dr|Dra|Pag|Pág|Aprox|Etc|Ref|Art|Num|N))\.\s+(?=[A-ZÀ-ÖØ-Þ])/g,
      ".\n"
    );
    quebrada.split("\n").map(p => p.trim()).filter(Boolean).forEach(p => out.push(p));
  }
  return out.join("\n");
}

function getMargemPadraoOrc() {
  const mp = state.projeto?.orcamento?.margemPadrao;
  if (!mp || typeof mp !== "object") return { pct1: 12, pct2: 12 };
  if (mp.pct1 === undefined && mp.etapas !== undefined) {
    const et = parseInt(mp.etapas, 10);
    const pc = parseNumBR(mp.pct);
    const pBase = Number.isFinite(pc) && pc >= 0 ? pc : 12;
    if (et === 0) return { pct1: 0, pct2: 0 };
    if (et === 1) return { pct1: pBase, pct2: 0 };
    return { pct1: pBase, pct2: pBase };
  }
  const p1 = parseNumBR(mp.pct1);
  const p2 = parseNumBR(mp.pct2);
  return {
    pct1: Number.isFinite(p1) && p1 >= 0 ? p1 : 12,
    pct2: Number.isFinite(p2) && p2 >= 0 ? p2 : 0
  };
}

function calcMdfComMargem(bruto, pct1, pct2 = 0) {
  let v = Math.max(0, parseNumBR(bruto));
  const p1 = Math.max(0, parseNumBR(pct1));
  const p2 = Math.max(0, parseNumBR(pct2));
  if (p1 > 0) v = round2(v * (1 + p1 / 100));
  if (p2 > 0) v = round2(v * (1 + p2 / 100));
  return round2(v);
}

function calcFatorMargemInfo(pct1, pct2 = 0) {
  const p1 = Math.max(0, parseNumBR(pct1));
  const p2 = Math.max(0, parseNumBR(pct2));
  const fator = (1 + p1 / 100) * (1 + p2 / 100);
  const pctTotal = (fator - 1) * 100;
  return {
    fator,
    fatorStr: fator.toFixed(4).replace(".", ","),
    pctTotalStr: pctTotal.toFixed(2).replace(".", ",")
  };
}

function formatMargemLabel(pct1, pct2 = 0) {
  const p1 = Math.max(0, parseNumBR(pct1));
  const p2 = Math.max(0, parseNumBR(pct2));
  const fmt = (n) => Number.isInteger(n) ? String(n) : String(n).replace(".", ",");
  if (p1 === 0 && p2 === 0) return "Sem (0%)";
  if (p2 === 0) return `${fmt(p1)}%`;
  if (p1 === 0) return `${fmt(p2)}%`;
  return `${fmt(p1)}% + ${fmt(p2)}%`;
}

function getMargemItem(it) {
  const padrao = getMargemPadraoOrc();
  if (it && it.margemPct1 !== undefined && it.margemPct1 !== null && String(it.margemPct1).trim() !== "") {
    return {
      pct1: Math.max(0, parseNumBR(it.margemPct1)),
      pct2: Math.max(0, parseNumBR(it.margemPct2 || 0)),
      herdada: false
    };
  }
  if (it && it.margemEtapas !== undefined && it.margemEtapas !== null && String(it.margemEtapas).trim() !== "") {
    const et = Math.max(0, parseInt(it.margemEtapas, 10) || 0);
    const pc = (it.margemPct !== undefined && it.margemPct !== null && String(it.margemPct).trim() !== "")
      ? Math.max(0, parseNumBR(it.margemPct))
      : padrao.pct1;
    if (et === 0) return { pct1: 0, pct2: 0, herdada: false };
    if (et === 1) return { pct1: pc, pct2: 0, herdada: false };
    return { pct1: pc, pct2: pc, herdada: false };
  }
  return { pct1: padrao.pct1, pct2: padrao.pct2, herdada: true };
}

function agoraDataHoraBR() {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${dd}/${mm}/${d.getFullYear()} ${hh}:${mi}`;
}

function getValorLedMetroPadrao() {
  const v = parseNumBR(state.config?.orcamentoPadrao?.valorLedMetro);
  return v > 0 ? v : 500;
}

function getMultVidroPadrao() {
  return Number(state.config?.orcamentoPadrao?.multiplicadorVidroPadrao) === 1 ? 1 : 2;
}

function ensureAcessoriosObj(it) {
  if (!it.acessorios || typeof it.acessorios !== "object") {
    it.acessorios = {
      ledMetros: "",
      ledValorMetro: null,
      vidroLiquido: "",
      vidroMult: getMultVidroPadrao(),
      metalonValor: "",
      extras: []
    };
  }
  const ac = it.acessorios;
  if (!Array.isArray(ac.extras)) ac.extras = [];
  if (ac.vidroMult !== 1 && ac.vidroMult !== 2) ac.vidroMult = getMultVidroPadrao();
  if (it.valorMarcenaria === undefined) {
    it.valorMarcenaria = (it.valor === "" || it.valor === null || it.valor === undefined)
      ? ""
      : parseNumBR(it.valor);
  }
  return ac;
}

function calcAcessoriosItem(it) {
  const ac = it?.acessorios || {};
  const ledM = Math.max(0, parseNumBR(ac.ledMetros));
  const hasLedCustom = ac.ledValorMetro !== null && ac.ledValorMetro !== undefined && String(ac.ledValorMetro).trim() !== "";
  const ledUnit = hasLedCustom ? Math.max(0, parseNumBR(ac.ledValorMetro)) : getValorLedMetroPadrao();
  const ledTotal = round2(ledM * ledUnit);

  const vidroLiq = Math.max(0, parseNumBR(ac.vidroLiquido));
  const vidroMult = Number(ac.vidroMult) === 1 ? 1 : 2;
  const vidroTotal = round2(vidroLiq * vidroMult);

  const metalonTotal = round2(Math.max(0, parseNumBR(ac.metalonValor)));

  const extrasArr = Array.isArray(ac.extras) ? ac.extras : [];
  let extrasTotal = 0;
  for (const ex of extrasArr) {
    extrasTotal += Math.max(0, parseNumBR(ex?.valor));
  }
  extrasTotal = round2(extrasTotal);

  const totalAcessorios = round2(ledTotal + vidroTotal + metalonTotal + extrasTotal);
  const hasAny = totalAcessorios > 0 || ledM > 0 || vidroLiq > 0 || metalonTotal > 0 || extrasArr.length > 0;
  return {
    ledM,
    ledUnit,
    ledTotal,
    vidroLiq,
    vidroMult,
    vidroTotal,
    metalonTotal,
    extrasTotal,
    totalAcessorios,
    hasAny
  };
}

function recalcularValorItem(it) {
  const c = calcAcessoriosItem(it);
  const m = getMargemItem(it);
  const hasMdfBruto = it.valorMdfBruto !== undefined && it.valorMdfBruto !== null && String(it.valorMdfBruto).trim() !== "";
  const hasManual = it.valorManual !== undefined && it.valorManual !== null && String(it.valorManual).trim() !== "";

  if (!hasMdfBruto && !hasManual && it.valorMarcenaria === undefined && !c.hasAny) {
    const val = parseNumBR(it.valor);
    return {
      mdfBruto: null,
      mdf1x: null,
      mdfComMargem: val,
      base: val,
      totalCom1x: null,
      extraPctSobre1x: null,
      folgaPadraoReais: 0,
      folgaPadraoPct: 0,
      folga1xReais: null,
      folga1xPct: null,
      margem: m,
      ...c,
      valorCalculado: val,
      isManual: false,
      valorFinal: val
    };
  }

  let mdfBruto = null;
  let mdf1x = null;
  let mdfComMargem = 0;
  let mdfEmpty = false;

  if (hasMdfBruto) {
    mdfBruto = Math.max(0, parseNumBR(it.valorMdfBruto));
    mdf1x = calcMdfComMargem(mdfBruto, m.pct1, 0);
    mdfComMargem = calcMdfComMargem(mdfBruto, m.pct1, m.pct2);
    it.valorMarcenaria = mdfComMargem;
  } else {
    mdfEmpty = String(it.valorMarcenaria ?? "").trim() === "";
    mdfComMargem = Math.max(0, parseNumBR(it.valorMarcenaria));
  }

  const valorCalculado = arredondarRealInteiro(mdfComMargem + c.totalAcessorios);
  const totalCom1x = mdf1x !== null ? round2(mdf1x + c.totalAcessorios) : null;

  if (hasManual) {
    it.valor = arredondarRealInteiro(Math.max(0, parseNumBR(it.valorManual)));
  } else if (mdfBruto === null && mdfEmpty && c.totalAcessorios === 0) {
    it.valor = "";
  } else {
    it.valor = valorCalculado;
  }

  const valorFinal = parseNumBR(it.valor);
  const mdfAlvo = valorFinal - c.totalAcessorios;
  const extraPctSobre1x = (mdf1x !== null && mdf1x > 0 && valorFinal > 0)
    ? round2(((mdfAlvo / mdf1x) - 1) * 100)
    : null;
  const folgaPadraoReais = round2(valorFinal - valorCalculado);
  const folgaPadraoPct = valorFinal > 0 ? round2((folgaPadraoReais / valorFinal) * 100) : 0;
  const folga1xReais = totalCom1x !== null ? round2(valorFinal - totalCom1x) : null;
  const folga1xPct = (folga1xReais !== null && valorFinal > 0) ? round2((folga1xReais / valorFinal) * 100) : null;

  return {
    mdfBruto,
    mdf1x,
    mdfComMargem,
    base: mdfComMargem,
    totalCom1x,
    extraPctSobre1x,
    folgaPadraoReais,
    folgaPadraoPct,
    folga1xReais,
    folga1xPct,
    margem: m,
    ...c,
    valorCalculado,
    isManual: hasManual,
    valorFinal
  };
}

function calcResumoInternoOrcamento() {
  const itens = state.projeto.orcamento?.itens || [];
  const mp = getMargemPadraoOrc();
  let totalMdf = 0;
  let totalMdfBruto = 0;
  let totalMdf1x = 0;
  let totalMdfComMargem = 0;
  let totalLed = 0;
  let totalVidro = 0;
  let totalMetalon = 0;
  let totalExtras = 0;
  let totalAcessorios = 0;
  let totalCalculado = 0;
  let totalCom1x = 0;
  let totalGeral = 0;
  let temAcessorios = false;
  let temCustosInternos = false;
  let temMdfBruto = false;
  let qtdManuais = 0;
  let qtdACotar = 0;

  for (const it of itens) {
    const c = calcAcessoriosItem(it);
    const hasMdfBruto = it.valorMdfBruto !== undefined && it.valorMdfBruto !== null && String(it.valorMdfBruto).trim() !== "";
    const hasManual = it.valorManual !== undefined && it.valorManual !== null && String(it.valorManual).trim() !== "";
    if (c.totalAcessorios > 0) temAcessorios = true;
    if (hasMdfBruto || hasManual || c.totalAcessorios > 0) temCustosInternos = true;
    if (hasMdfBruto) temMdfBruto = true;
    if (hasManual) qtdManuais++;
    if (it.aCotar) qtdACotar++;

    const m = getMargemItem(it);
    const base = hasMdfBruto
      ? calcMdfComMargem(it.valorMdfBruto, m.pct1, m.pct2)
      : (it.valorMarcenaria !== undefined
        ? Math.max(0, parseNumBR(it.valorMarcenaria))
        : Math.max(0, parseNumBR(it.valor) - c.totalAcessorios));

    const brutoLine = hasMdfBruto ? Math.max(0, parseNumBR(it.valorMdfBruto)) : base;
    const mdf1xLine = hasMdfBruto ? calcMdfComMargem(it.valorMdfBruto, m.pct1, 0) : base;
    const calcLine = arredondarRealInteiro(base + c.totalAcessorios);
    const com1xLine = round2(mdf1xLine + c.totalAcessorios);
    const finalLine = arredondarRealInteiro(parseNumBR(it.valor));

    totalMdf += base;
    totalMdfBruto += brutoLine;
    totalMdf1x += mdf1xLine;
    totalMdfComMargem += base;
    totalLed += c.ledTotal;
    totalVidro += c.vidroTotal;
    totalMetalon += c.metalonTotal;
    totalExtras += c.extrasTotal;
    totalAcessorios += c.totalAcessorios;
    totalCalculado += calcLine;
    totalCom1x += com1xLine;
    totalGeral += finalLine;
  }

  const mdfAlvoGeral = totalGeral - totalAcessorios;
  const extraPctSobre1xGeral = (temMdfBruto && totalMdf1x > 0 && totalGeral > 0)
    ? round2(((mdfAlvoGeral / totalMdf1x) - 1) * 100)
    : null;
  const folgaPadraoReais = round2(totalGeral - totalCalculado);
  const folgaPadraoPct = totalGeral > 0 ? round2((folgaPadraoReais / totalGeral) * 100) : 0;
  const folga1xReais = temMdfBruto ? round2(totalGeral - totalCom1x) : null;
  const folga1xPct = (folga1xReais !== null && totalGeral > 0) ? round2((folga1xReais / totalGeral) * 100) : null;

  return {
    pctBase: mp.pct1,
    pct2Base: mp.pct2,
    margemLabel: formatMargemLabel(mp.pct1, mp.pct2),
    totalMdf: round2(totalMdf),
    totalMdfBruto: round2(totalMdfBruto),
    totalMdf1x: round2(totalMdf1x),
    totalMdfComMargem: round2(totalMdfComMargem),
    totalLed: round2(totalLed),
    totalVidro: round2(totalVidro),
    totalMetalon: round2(totalMetalon),
    totalExtras: round2(totalExtras),
    totalAcessorios: round2(totalAcessorios),
    totalCalculado: round2(totalCalculado),
    totalCom1x: round2(totalCom1x),
    totalGeral: round2(totalGeral),
    totalManualDiff: round2(totalGeral - totalCalculado),
    extraPctSobre1xGeral,
    folgaPadraoReais,
    folgaPadraoPct,
    folga1xReais,
    folga1xPct,
    qtdManuais,
    qtdACotar,
    temAcessorios,
    temCustosInternos,
    temMdfBruto
  };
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

// =============================================================================
// Troca rápida de cor / texto em todos os ambientes do Orçamento
// =============================================================================

const _CORES_MDF_CONHECIDAS = [
  "louro freijó", "freijó nacional", "cinza sagrado", "cinza cristal",
  "reflecta bronze", "reflecta fumê", "branco tx", "off white",
  "cromato", "grafito", "grafite", "arenza", "freijó", "branco",
  "nero", "preto", "gianduia", "fendi", "cinza", "carvalho",
  "nogueira", "champagne", "titânio", "cristallo", "areia",
  "linho", "nude", "bege", "bronze", "dourado", "cobre",
  "reflecta", "fumê", "incolor", "canelado", "ripado"
];

const _STOPWORDS_COR = new Set([
  "com", "em", "e", "de", "da", "do", "das", "dos", "para", "no", "na",
  "nas", "nos", "ou", "por", "portas", "porta", "corpo", "tamponamento",
  "frentes", "frente", "interno", "interna", "externo", "externa",
  "gavetas", "gaveta", "painel", "nichos", "nicho", "prateleiras", "prateleira",
  "mdf", "mm", "sem", "ate", "até", "mais", "tipo", "modelo", "aluminio", "alumínio"
]);

function _normalizarSemAcentoComMapa(str) {
  const s = String(str || "");
  let norm = "";
  const map = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const decomp = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    for (let j = 0; j < decomp.length; j++) {
      norm += decomp[j];
      map.push([i, i + 1]);
    }
  }
  return { norm, map };
}

function _ehLetraOuNumUnicode(ch) {
  if (!ch) return false;
  return /[\p{L}\p{N}]/u.test(ch);
}

function _encontrarOcorrenciasTermo(texto, termoDe) {
  const orig = String(texto || "");
  const termo = String(termoDe || "").trim();
  if (!orig || !termo) return [];
  const { norm: normTxt, map } = _normalizarSemAcentoComMapa(orig);
  const { norm: normTermo } = _normalizarSemAcentoComMapa(termo);
  if (!normTermo) return [];

  const hits = [];
  let pos = 0;
  while (pos <= normTxt.length - normTermo.length) {
    const idx = normTxt.indexOf(normTermo, pos);
    if (idx < 0) break;
    const endIdx = idx + normTermo.length;
    const origStart = map[idx][0];
    const origEnd = map[endIdx - 1][1];
    const prevCh = origStart > 0 ? orig[origStart - 1] : "";
    const nextCh = origEnd < orig.length ? orig[origEnd] : "";
    if (!_ehLetraOuNumUnicode(prevCh) && !_ehLetraOuNumUnicode(nextCh)) {
      hits.push([origStart, origEnd]);
      pos = endIdx;
    } else {
      pos = idx + 1;
    }
  }
  return hits;
}

function _aplicarCapitalizacao(origTrecho, termoPara) {
  const repl = String(termoPara ?? "");
  if (!origTrecho || !repl) return repl;
  const letras = origTrecho.match(/\p{L}/gu) || [];
  if (letras.length > 0 && origTrecho === origTrecho.toUpperCase() && origTrecho !== origTrecho.toLowerCase()) {
    return repl.toUpperCase();
  }
  if (origTrecho[0] === origTrecho[0].toUpperCase() && origTrecho[0] !== origTrecho[0].toLowerCase()) {
    return repl[0].toUpperCase() + repl.slice(1);
  }
  return repl;
}

export function detectarCoresNoOrcamento(itens) {
  const counts = new Map();
  const labels = new Map();
  const registrar = (candRaw) => {
    const limpo = String(candRaw || "").replace(/^[\s.,;:/\-()]+|[\s.,;:/\-()]+$/g, "").trim();
    if (!limpo || limpo.length < 3) return;
    const key = limpo.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (!key || _STOPWORDS_COR.has(key) || /^\d+$/.test(key)) return;
    counts.set(key, (counts.get(key) || 0) + 1);
    if (!labels.has(key)) labels.set(key, limpo);
  };

  for (const it of (itens || [])) {
    const fontes = [String(it?.descricao || ""), String(it?.ambiente || "")];
    for (const txt of fontes) {
      if (!txt) continue;
      // 1) Padrões explicitados após "padrão ..." ou "cor ..."
      const rePad = /\b(?:padr[aã]o|cor)\s+([\p{L}]+(?:\s+[\p{L}]+)?)/giu;
      let m;
      while ((m = rePad.exec(txt)) !== null) {
        const words = m[1].trim().split(/\s+/).filter(Boolean);
        while (words.length > 0) {
          const wLow = words[words.length - 1].normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
          if (_STOPWORDS_COR.has(wLow)) words.pop();
          else break;
        }
        if (words.length > 0) registrar(words.join(" "));
      }
      // 2) Vocabulário comum de cores/padrões MDF
      for (const cor of _CORES_MDF_CONHECIDAS) {
        const hits = _encontrarOcorrenciasTermo(txt, cor);
        if (hits.length > 0) {
          const trecho = txt.slice(hits[0][0], hits[0][1]);
          const key = cor.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
          if (!labels.has(key)) labels.set(key, trecho);
          counts.set(key, (counts.get(key) || 0) + hits.length);
        }
      }
    }
  }

  // Evita sugerir termos de 1 palavra já fortemente cobertos por uma frase composta com o mesmo peso
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([k]) => labels.get(k));
}

export function contarOcorrenciasTextoOrcamento(orc, termoDe, incluirObs = false) {
  const termo = String(termoDe || "").trim();
  if (!orc || !termo) return { totalOcorrencias: 0, totalAmbientes: 0, totalObs: 0 };
  let totalOcorrencias = 0;
  let totalAmbientes = 0;
  let totalObs = 0;

  for (const it of (orc.itens || [])) {
    const hits = _encontrarOcorrenciasTermo(it?.descricao || "", termo);
    if (hits.length > 0) {
      totalAmbientes += 1;
      totalOcorrencias += hits.length;
    }
  }
  if (incluirObs) {
    for (const ob of (orc.obsItens || [])) {
      const hits = _encontrarOcorrenciasTermo(ob?.texto || "", termo);
      if (hits.length > 0) {
        totalObs += 1;
        totalOcorrencias += hits.length;
      }
    }
  }
  return { totalOcorrencias, totalAmbientes, totalObs };
}

export function substituirTextoEmOrcamento(orc, termoDe, termoPara, incluirObs = false) {
  const termo = String(termoDe || "").trim();
  const para = String(termoPara ?? "");
  const backupItens = cloneJson(orc?.itens || []);
  const backupObs = cloneJson(orc?.obsItens || []);
  if (!orc || !termo) {
    return { totalOcorrencias: 0, totalAmbientes: 0, totalObs: 0, backupItens, backupObs };
  }

  const substituirStr = (txt) => {
    const orig = String(txt || "");
    const hits = _encontrarOcorrenciasTermo(orig, termo);
    if (!hits.length) return { texto: orig, count: 0 };
    let out = "";
    let cursor = 0;
    for (const [s, e] of hits) {
      out += orig.slice(cursor, s);
      out += _aplicarCapitalizacao(orig.slice(s, e), para);
      cursor = e;
    }
    out += orig.slice(cursor);
    return { texto: out, count: hits.length };
  };

  let totalOcorrencias = 0;
  let totalAmbientes = 0;
  let totalObs = 0;

  for (const it of (orc.itens || [])) {
    const res = substituirStr(it?.descricao || "");
    if (res.count > 0) {
      it.descricao = res.texto;
      totalAmbientes += 1;
      totalOcorrencias += res.count;
    }
  }
  if (incluirObs) {
    for (const ob of (orc.obsItens || [])) {
      const res = substituirStr(ob?.texto || "");
      if (res.count > 0) {
        ob.texto = res.texto;
        totalObs += 1;
        totalOcorrencias += res.count;
      }
    }
  }
  return { totalOcorrencias, totalAmbientes, totalObs, backupItens, backupObs };
}

export function createDefaultFormasPagamento() {
  return {
    ativo: false,
    titulo: "Formas de pagamentos",
    opcoes: [
      { id: uid("fp"), ativo: true, tipo: "parcelado", parcelas: 12, desc1: 0, desc2: 0 },
      { id: uid("fp"), ativo: true, tipo: "parcelado", parcelas: 8, desc1: 7, desc2: 0 },
      { id: uid("fp"), ativo: true, tipo: "avista", parcelas: 1, desc1: 5, desc2: 7 }
    ],
    nota: "Pagamento à vista: 50% no ato do contrato e 50% após a finalização da montagem dos móveis."
  };
}

// =============================================================================
// Revisão de Ortografia e Padrão (estilo Word)
// =============================================================================

const REV_WB_L = "(?<![A-Za-zÀ-ÖØ-öø-ÿ])";
const REV_WB_R = "(?![A-Za-zÀ-ÖØ-öø-ÿ])";

function _preservarCaixaRevisao(orig, sug, preserveExact = false) {
  if (preserveExact) return sug;
  if (!orig || !sug) return sug;
  if (/^[A-Za-zÀ-ÖØ-öø-ÿ0-9\s\-:.,]+$/.test(orig) && orig === orig.toUpperCase() && /[A-ZÀ-ÖØ-Þ]/.test(orig)) {
    return sug.toUpperCase();
  }
  const firstOrig = orig.charAt(0);
  if (firstOrig && firstOrig === firstOrig.toUpperCase() && firstOrig !== firstOrig.toLowerCase()) {
    return sug.charAt(0).toUpperCase() + sug.slice(1);
  }
  return sug;
}

const REGRAS_REVISAO_ORC = [
  // 1) Frases, crase e concordância (avaliadas antes das palavras isoladas)
  { re: new RegExp(`${REV_WB_L}pagamento\\s+[aàá]\\s+vista\\s+50%\\s+no\\s+ato\\s+do\\s+contrato\\s+50%${REV_WB_R}`, "gi"), sug: () => "Pagamento à vista: 50% no ato do contrato e 50%", motivo: "Pontuação", exact: true },
  { re: new RegExp(`${REV_WB_L}pagamento\\s+á\\s+vista${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "pagamento à vista"), motivo: "Crase" },
  { re: new RegExp(`${REV_WB_L}pist[aã]o\\s+à\\s+g[aá]s${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "pistão a gás"), motivo: "Crase" },
  { re: new RegExp(`${REV_WB_L}resistente\\s+a\\s+água${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "resistente à água"), motivo: "Crase" },
  { re: new RegExp(`${REV_WB_L}guarda\\s+corpo${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "guarda-corpo"), motivo: "Hífen" },
  { re: new RegExp(`${REV_WB_L}detalhes\\s+frisado${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "detalhes frisados"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}detalhes\\s+cl[aá]ssico${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "detalhes clássicos"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}detalhes\\s+arredondado${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "detalhes arredondados"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}detalhes\\s+ripado${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "detalhes ripados"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}detalhes\\s+curvo${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "detalhes curvos"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}nichos\\s+aberto${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "nichos abertos"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}nichos\\s+lateral${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "nichos laterais"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}nichos\\s+engrossado${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "nichos engrossados"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}nas\\s+ponta${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "nas pontas"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}divis[oó]rias\\s+de\\s+ambiente\\s+vazados${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "divisórias de ambiente vazadas"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}[aàá]rm[aá]rios\\s+superior${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "armários superiores"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}[aàá]rm[aá]rios\\s+inferior${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "armários inferiores"), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}prateleiras\\s+remov[ií](?:el|ve?l)${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, "prateleiras removíveis"), motivo: "Ortografia" },
  { re: new RegExp(`${REV_WB_L}garantia\\s+de\\s+0?1\\s+anos${REV_WB_R}`, "gi"), sug: (m) => _preservarCaixaRevisao(m, m.replace(/anos/i, "ano")), motivo: "Concordância" },
  { re: new RegExp(`${REV_WB_L}em\\s+mdf${REV_WB_R}`, "g"), sug: () => "em MDF", motivo: "Sigla", exact: true },
  { re: new RegExp(`${REV_WB_L}de\\s+(?:Tv|tv)${REV_WB_R}`, "g"), sug: () => "de TV", motivo: "Sigla", exact: true },

  // 2) Palavras isoladas (acentuação e erros comuns de marcenaria)
  ...([
    ["àrmarios|armarios", "armários", "Ortografia"],
    ["àrmario|armario", "armário", "Ortografia"],
    ["páinel", "painel", "Acentuação"],
    ["paíneis|paineis", "painéis", "Acentuação"],
    ["balção|balcao", "balcão", "Ortografia"],
    ["balcoes", "balcões", "Acentuação"],
    ["organica", "orgânica", "Acentuação"],
    ["organico", "orgânico", "Acentuação"],
    ["removiel|removivel", "removível", "Ortografia"],
    ["removiveis", "removíveis", "Acentuação"],
    ["beige", "bege", "Ortografia"],
    ["classico", "clássico", "Acentuação"],
    ["classicos", "clássicos", "Acentuação"],
    ["classica", "clássica", "Acentuação"],
    ["movel", "móvel", "Acentuação"],
    ["moveis", "móveis", "Acentuação"],
    ["comoda", "cômoda", "Acentuação"],
    ["escrivaniha", "escrivaninha", "Ortografia"],
    ["corredica", "corrediça", "Acentuação"],
    ["corredicas", "corrediças", "Acentuação"],
    ["dobradica", "dobradiça", "Acentuação"],
    ["dobradicas", "dobradiças", "Acentuação"],
    ["telescopica", "telescópica", "Acentuação"],
    ["invisivel", "invisível", "Acentuação"],
    ["pistao", "pistão", "Acentuação"],
    ["rodape", "rodapé", "Acentuação"],
    ["padrao", "padrão", "Acentuação"],
    ["pratileira", "prateleira", "Ortografia"],
    ["pratileiras", "prateleiras", "Ortografia"],
    ["tamponameto", "tamponamento", "Ortografia"],
    ["metalica", "metálica", "Acentuação"],
    ["metalicas", "metálicas", "Acentuação"],
    ["aerea", "aérea", "Acentuação"],
    ["aereo", "aéreo", "Acentuação"],
    ["aereos", "aéreos", "Acentuação"],
    ["suite", "suíte", "Acentuação"],
    ["suites", "suítes", "Acentuação"],
    ["bau", "baú", "Acentuação"],
    ["divisoria", "divisória", "Acentuação"],
    ["divisorias", "divisórias", "Acentuação"],
    ["eletrica", "elétrica", "Acentuação"],
    ["iluminacao", "iluminação", "Acentuação"],
    ["decoracao", "decoração", "Acentuação"],
    ["protecao", "proteção", "Acentuação"],
    ["instalacao", "instalação", "Acentuação"],
    ["fabricacao", "fabricação", "Acentuação"],
    ["finalizacao", "finalização", "Acentuação"],
    ["ajustavel", "ajustável", "Acentuação"],
    ["arvore", "árvore", "Acentuação"],
    ["espaco", "espaço", "Acentuação"],
    ["salao", "salão", "Acentuação"],
    ["conveniencia", "conveniência", "Acentuação"]
  ].map(([pat, fix, motivo]) => ({
    re: new RegExp(`${REV_WB_L}(?:${pat})${REV_WB_R}`, "gi"),
    sug: (m) => _preservarCaixaRevisao(m, fix),
    motivo
  }))),

  // 3) Pontuação e espaçamento
  { re: /(?<!\.)\.\.(?!\.)/g, sug: () => ".", motivo: "Pontuação", exact: true },
  { re: /[ \t]+([,.])/g, sug: (_m, g1) => g1, motivo: "Espaço", exact: true },
  { re: /,([A-Za-zÀ-ÖØ-öø-ÿ])/g, sug: (_m, g1) => `, ${g1}`, motivo: "Espaço", exact: true },
  { re: / {2,}/g, sug: () => " ", motivo: "Espaço", exact: true }
];

function _detectarProblemasNoTexto(texto, meta) {
  const s = String(texto || "");
  if (!s.trim()) return [];
  const ocupados = [];
  const achados = [];
  const colide = (st, en) => ocupados.some(([a, b]) => st < b && en > a);

  for (const regra of REGRAS_REVISAO_ORC) {
    regra.re.lastIndex = 0;
    let m;
    while ((m = regra.re.exec(s)) !== null) {
      const orig = m[0];
      const start = m.index;
      const end = start + orig.length;
      if (end <= start || colide(start, end)) continue;
      const novo = String(regra.sug(orig, m[1], m[2]));
      if (novo === orig) continue;
      ocupados.push([start, end]);
      const c0 = Math.max(0, start - 26);
      const c1 = Math.min(s.length, end + 26);
      achados.push({
        id: `${meta.key}:${start}-${end}`,
        ...meta,
        start,
        end,
        orig,
        novo,
        motivo: regra.motivo,
        pre: (c0 > 0 ? "…" : "") + s.slice(c0, start),
        post: s.slice(end, c1) + (c1 < s.length ? "…" : "")
      });
    }
  }
  achados.sort((a, b) => a.start - b.start);
  return achados;
}

export function analisarOrtografiaOrcamento() {
  const orc = state.projeto?.orcamento;
  if (!orc) return [];
  const out = [];
  (orc.itens || []).forEach((it, idx) => {
    const label = String(it.titulo || it.ambiente || `Item #${idx + 1}`).trim() || `Item #${idx + 1}`;
    out.push(..._detectarProblemasNoTexto(it.titulo || "", {
      key: `item-tit-${idx}`,
      target: "itemTitulo",
      idx,
      local: `${label} (título)`
    }));
    out.push(..._detectarProblemasNoTexto(it.descricao || "", {
      key: `item-desc-${idx}`,
      target: "itemDesc",
      idx,
      local: label
    }));
  });
  if (orc.formasPagamento?.ativo && orc.formasPagamento?.nota) {
    out.push(..._detectarProblemasNoTexto(orc.formasPagamento.nota, {
      key: "fp-nota",
      target: "fpNota",
      idx: 0,
      local: "Formas de pagamento"
    }));
  }
  (orc.obsItens || []).forEach((ob, idx) => {
    if (ob.ativo === false) return;
    out.push(..._detectarProblemasNoTexto(ob.texto || "", {
      key: `obs-${idx}`,
      target: "obs",
      idx,
      local: `Observação #${idx + 1}`
    }));
  });
  return out;
}

function _aplicarCorrecoesPorCampo(issues) {
  const orc = state.projeto?.orcamento;
  if (!orc || !issues.length) return 0;
  const grupos = new Map();
  for (const it of issues) {
    if (!grupos.has(it.key)) grupos.set(it.key, []);
    grupos.get(it.key).push(it);
  }
  let total = 0;
  for (const list of grupos.values()) {
    const sample = list[0];
    let str = "";
    if (sample.target === "itemTitulo") str = String(orc.itens[sample.idx]?.titulo || "");
    else if (sample.target === "itemDesc") str = String(orc.itens[sample.idx]?.descricao || "");
    else if (sample.target === "fpNota") str = String(orc.formasPagamento?.nota || "");
    else if (sample.target === "obs") str = String(orc.obsItens[sample.idx]?.texto || "");
    else continue;

    // Aplica do fim para o início para nunca deslocar índices
    list.sort((a, b) => b.start - a.start);
    for (const fix of list) {
      if (str.slice(fix.start, fix.end) === fix.orig) {
        str = str.slice(0, fix.start) + fix.novo + str.slice(fix.end);
        total++;
      }
    }

    if (sample.target === "itemTitulo") {
      orc.itens[sample.idx].titulo = str;
      orc.itens[sample.idx].ambiente = str;
    } else if (sample.target === "itemDesc") {
      orc.itens[sample.idx].descricao = str;
    } else if (sample.target === "fpNota") {
      orc.formasPagamento.nota = str;
    } else if (sample.target === "obs") {
      orc.obsItens[sample.idx].texto = str;
    }
  }
  return total;
}

export function calcularOpcaoFormaPagamento(totalBruto, op) {
  const tot = Math.max(0, Number(totalBruto || 0));
  const d1 = Math.max(0, Math.min(99.9, parseNumBR(op?.desc1)));
  const d2 = Math.max(0, Math.min(99.9, parseNumBR(op?.desc2)));
  const aposD1 = tot * (1 - d1 / 100);
  const totalLiquido = round2(aposD1 * (1 - d2 / 100));
  const isAvista = op?.tipo === "avista";
  const nParc = isAvista ? 1 : Math.max(1, parseInt(op?.parcelas || 1, 10) || 1);
  const valorExibido = isAvista ? totalLiquido : round2(totalLiquido / nParc);
  const label = isAvista ? "À vista:" : `${nParc}X de:`;
  const descEfetivoPct = tot > 0 ? round2((1 - totalLiquido / tot) * 100) : 0;
  return { label, valorExibido, totalLiquido, nParc, d1, d2, descEfetivoPct, isAvista };
}

function getBannerPreviewHtml(prefixoCnpj = false) {
  const emp = state.config?.empresa || {};
  const apPad = state.config?.apresentacaoPadrao || {};
  const customApLogo = String(emp.logoApresentacao || "").trim();
  const logoSrc = customApLogo || state.projeto.logo?.src || emp.logoPadrao || "";
  const modeLogo = customApLogo ? "logo_clean" : "logo_emblema";
  const onLogoReady = () => {
    try { updateOrcPreview(); } catch { /* ignore */ }
    try { updateContratoPreview(); } catch { /* ignore */ }
  };
  const logoUrl = logoSrc ? resolveLogoProcessedUrl(logoSrc, modeLogo, onLogoReady) : "";
  const meta = logoSrc ? getProcessedLogoMeta(logoSrc) : null;
  const isStacked = !customApLogo && (meta ? meta.isStacked : true);

  const tituloTop = String(apPad.tituloCapa || emp.nomeFantasia || "").trim().toUpperCase();
  let subtituloBot = String(apPad.subtituloCapa || "").trim().toUpperCase();
  if (tituloTop && tituloTop === subtituloBot) subtituloBot = "";

  let leftHtml = "";
  if (logoUrl && isStacked) {
    leftHtml = `
      <div class="paper-banner-brand-wrap">
        <img src="${escapeHtml(logoUrl)}" class="paper-banner-emblema" alt="Logo">
        <div class="paper-banner-brand">
          ${tituloTop ? `<div class="paper-banner-brand-top">${escapeHtml(tituloTop)}</div>` : ""}
          ${subtituloBot ? `<div class="paper-banner-brand-bot">${escapeHtml(subtituloBot)}</div>` : ""}
        </div>
      </div>`;
  } else if (logoUrl) {
    leftHtml = `<img src="${escapeHtml(logoUrl)}" class="paper-banner-logo" alt="Logo">`;
  } else {
    leftHtml = `<span class="paper-bold">${escapeHtml(emp.nomeFantasia || "")}</span>`;
  }

  const cnpj = (emp.cnpj || "").trim();
  const l1 = prefixoCnpj && cnpj && !/^CNPJ/i.test(cnpj) ? `CNPJ ${cnpj}` : cnpj;
  const cidade = emp.cidadeEstadoBanner || [emp.cidade, emp.uf].filter(Boolean).join("-");
  const linhas = [l1, emp.endereco, emp.bairro, cidade, emp.telefone].filter(Boolean);
  return `
    <div class="paper-banner">
      <div class="paper-banner-left">${leftHtml}</div>
      <div class="paper-banner-info">${linhas.map(l => `<div>${escapeHtml(l)}</div>`).join("")}</div>
    </div>`;
}

// =============================================================================
// Renderização da Aba Orçamento
// =============================================================================

let _orcSessionBase = null; // { key, total, margemPadrao, itens, sig, saved }

function calcAssinaturaOrc(itens, total) {
  const parts = (itens || []).map(it => `${it.titulo || it.ambiente || ""}:${parseNumBR(it.valor)}:${it.valorMdfBruto ?? ""}:${it.valorManual ?? ""}`);
  return `${round2(total)}|${parts.join(";")}`;
}

function registrarSnapshotInicialOrc() {
  const orc = state.projeto?.orcamento;
  if (!orc) return;
  const key = String(state.cloudProjectId || state.projectPath || state.projeto?.cliente || "local");
  if (_orcSessionBase && _orcSessionBase.key === key) return;
  const tot = calcTotalItensOrcamento();
  _orcSessionBase = {
    key,
    total: tot,
    margemPadrao: cloneJson(getMargemPadraoOrc()),
    itens: cloneJson(orc.itens || []),
    sig: calcAssinaturaOrc(orc.itens, tot),
    saved: false
  };
}

function salvarRevisaoAutomaticaSeMudou(motivo, snapItens = null, snapTotal = null, snapMargem = null) {
  const orc = state.projeto?.orcamento;
  if (!orc) return false;
  const itens = snapItens ? cloneJson(snapItens) : cloneJson(orc.itens || []);
  const total = snapTotal !== null ? round2(snapTotal) : calcTotalItensOrcamento();
  if (!itens.length || total <= 0) return false;
  const sig = calcAssinaturaOrc(itens, total);
  orc.historico = Array.isArray(orc.historico) ? orc.historico : [];
  if (orc.historico.length) {
    const top = orc.historico[0];
    if (calcAssinaturaOrc(top.itens, top.total) === sig) return false;
  }
  const proxNum = orc.historico.reduce((mx, h) => Math.max(mx, Number(h.numero) || 0), 0) + 1;
  orc.historico.unshift({
    id: uid("rev"),
    numero: proxNum,
    dataHora: agoraDataHoraBR(),
    nota: motivo,
    auto: true,
    total,
    margemPadrao: snapMargem ? cloneJson(snapMargem) : cloneJson(getMargemPadraoOrc()),
    itens
  });
  // Mantém no máximo 25 backups automáticos (nunca remove revisões manuais)
  let autoCount = 0;
  orc.historico = orc.historico.filter(h => {
    if (!h.auto) return true;
    autoCount++;
    return autoCount <= 25;
  });
  const cntEl = document.getElementById("orc-hist-count");
  if (cntEl) cntEl.textContent = String(orc.historico.length);
  return true;
}

function touchProjeto() {
  if (state.activeTab === "orcamento" && _orcSessionBase && !_orcSessionBase.saved) {
    const curSig = calcAssinaturaOrc(state.projeto?.orcamento?.itens, calcTotalItensOrcamento());
    if (curSig !== _orcSessionBase.sig) {
      _orcSessionBase.saved = true;
      salvarRevisaoAutomaticaSeMudou(
        `Auto (antes das alterações de ${hojeDDMMYYYY()})`,
        _orcSessionBase.itens,
        _orcSessionBase.total,
        _orcSessionBase.margemPadrao
      );
    }
  }
  setDirty(true);
  salvarProjetoSilencioso();
}

export function renderOrcamento() {
  ensureDocStructures();
  registrarSnapshotInicialOrc();
  const root = document.getElementById("view-orcamento");
  if (!root) return;
  const orc = state.projeto.orcamento;
  const resumoInit = calcResumoInternoOrcamento();
  const histCount = (orc.historico || []).length;

  const modeBarHtml = `
    <div class="orc-mode-bar">
      <div class="orc-mode-tabs" role="tablist" aria-label="Modo do orçamento">
        <button type="button" class="orc-mode-btn ${orcSubView === "cliente" ? "active" : ""}" data-orc-view="cliente">
          ${iconSvg("fileText")}<span>Orçamento do Cliente</span>
        </button>
        <button type="button" class="orc-mode-btn ${orcSubView === "custos" ? "active" : ""}" data-orc-view="custos">
          ${iconSvg("table")}<span>Planilha de Custos (Interno)</span>
          ${resumoInit.qtdACotar > 0 ? `<span class="orc-mode-badge">${resumoInit.qtdACotar} a cotar</span>` : ""}
        </button>
      </div>
      <div class="orc-mode-actions">
        ${orcSubView === "cliente" ? `<button type="button" class="btn-outline btn-sm ${orcShowPreview ? "is-active" : ""}" id="orc-btn-toggle-preview" title="Mostrar ou ocultar a pré-visualização A4 ao lado">${iconSvg("fileText")}<span>${orcShowPreview ? "Ocultar Prévia A4" : "Ver Prévia A4"}</span></button>` : ""}
        <button type="button" class="btn-outline btn-sm" id="orc-btn-salvar-rev" title="Salva uma foto deste orçamento com data e motivo">${iconSvg("save")}<span>Salvar Revisão</span></button>
        <button type="button" class="btn-outline btn-sm" id="orc-btn-historico" title="Ver, comparar e restaurar versões anteriores">${iconSvg("history")}<span>Histórico (<span id="orc-hist-count">${histCount}</span>)</span></button>
      </div>
    </div>`;

  const heroHtml = `
    <section class="page-hero">
      <div class="hero-copy">
        <div class="hero-eyebrow">ORÇAMENTO COMERCIAL</div>
        <h1 class="hero-title">Orçamento do Projeto</h1>
        <p class="hero-sub">Defina os valores por ambiente. Os itens e descrições alimentam automaticamente o Contrato.</p>
      </div>
      <div class="hero-actions">
        <button type="button" class="btn-outline btn-sm" id="orc-btn-puxar-ap" title="Puxa os ambientes da Apresentação já com o rascunho offline no padrão do estúdio">${iconSvg("presentation")}<span>Puxar da Apresentação</span></button>
        <button type="button" class="btn-outline btn-sm" id="orc-btn-ia" title="A IA analisa as fotos dos slides da Apresentação e escreve as descrições no seu padrão">${iconSvg("sparkles")}<span>Gerar pelas fotos (IA)</span></button>
        <button type="button" class="btn-outline btn-sm" id="orc-btn-puxar" title="Importar ambientes e textos OBS do detalhamento">${iconSvg("layers")}<span>Puxar das Pranchas</span></button>
        <button type="button" class="btn-outline btn-sm" id="orc-btn-importar-arq" title="Importar orçamento existente em Excel (.xlsx), Word (.docx) ou PDF">${iconSvg("upload")}<span>Importar (.xlsx/.docx/.pdf)</span></button>
        <input type="file" id="orc-file-importar-arq" accept=".xlsx,.docx,.pdf" style="display:none;">
        <button type="button" class="btn-outline btn-sm" id="orc-btn-tabela" title="Consultar ou cadastrar medidas e valores de referência (uso interno)">${iconSvg("search")}<span>Base de Preços</span></button>
        <button type="button" class="btn-outline btn-sm" id="orc-btn-xlsx">${iconSvg("fileText")}<span>Gerar Excel (.xlsx)</span></button>
        <button type="button" class="btn-primary" id="orc-btn-pdf">${iconSvg("fileDown")}<span>Gerar PDF</span></button>
      </div>
    </section>`;

  if (orcSubView === "custos") {
    renderPlanilhaCustos(root, orc, heroHtml, modeBarHtml);
    return;
  }

  root.innerHTML = `
    <div class="doc-page-container">
      ${heroHtml}
      ${modeBarHtml}

      <div class="doc-columns ${orcShowPreview ? "" : "doc-columns-full"}">
        <div class="doc-form-col">
          <div class="doc-card">
            <div class="doc-card-head"><span>Dados do Orçamento</span></div>
            <div class="doc-grid-3">
              <label class="fld" style="grid-column: span 2;">
                <span>Cliente</span>
                <input type="text" id="orc-cliente" value="${escapeHtml(orc.cliente)}" placeholder="Ex.: Antonio e Regina">
              </label>
              <label class="fld">
                <span>Data</span>
                <div class="date-auto-row">
                  <input type="text" id="orc-data" value="${escapeHtml(orc.data)}" placeholder="dd/mm/aaaa">
                  <button type="button" class="btn-outline btn-xs btn-date-auto ${orc.dataAuto !== false ? "is-active" : ""}" id="orc-btn-data-auto" title="${orc.dataAuto !== false ? "Data automática de hoje (clique para fixar manualmente)" : "Clique para voltar à data automática de hoje"}">${orc.dataAuto !== false ? "Auto" : "Hoje"}</button>
                </div>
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
              <span>Ambientes / Itens (<span id="orc-itens-count">${orc.itens.length}</span>) <span class="pill-tag pill-ok" style="margin-left:6px;text-transform:none;">Compartilhado com Contrato</span></span>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn-outline btn-xs" id="orc-btn-quebrar-linhas" title="Coloca cada móvel/frase em uma linha separada (igual ao modelo da Allana)">${iconSvg("list")}<span>Quebrar por item</span></button>
                <button type="button" class="btn-outline btn-xs" id="orc-btn-revisar" title="Revisar ortografia, acentuação, crase e pontuação (estilo Word)">${iconSvg("check")}<span>Revisar texto</span><span class="orc-rev-badge" id="orc-rev-badge" style="display:none;">0</span></button>
                <button type="button" class="btn-outline btn-xs" id="orc-btn-trocar-cor" title="Trocar rapidamente o nome de uma cor ou palavra em todos os ambientes">${iconSvg("sparkles")}<span>Trocar cor / texto</span></button>
                <button type="button" class="btn-outline btn-xs" id="orc-btn-add-extra" title="Adicionar linha de serviço avulso (ex.: Montagem e desmontagem)">${iconSvg("plus")}<span>Serviço Extra</span></button>
                <button type="button" class="btn-outline btn-xs" id="orc-btn-add-item">${iconSvg("plus")}<span>Adicionar Item</span></button>
              </div>
            </div>
            <div id="orc-trocar-box" class="orc-trocar-box" style="display:none;">
              <div class="orc-trocar-chips" id="orc-trocar-chips"></div>
              <div class="orc-trocar-grid">
                <label class="fld">
                  <span>De (cor ou texto atual)</span>
                  <input type="text" id="orc-trocar-de" placeholder="Ex.: cromato">
                </label>
                <label class="fld">
                  <span>Para (nova cor ou texto)</span>
                  <input type="text" id="orc-trocar-para" placeholder="Ex.: grafito">
                </label>
              </div>
              <div class="orc-trocar-foot">
                <label class="orc-trocar-obs-lbl">
                  <input type="checkbox" id="orc-trocar-obs">
                  <span>Incluir Observações (Obs:)</span>
                </label>
                <span id="orc-trocar-status" class="orc-trocar-status">Digite a cor ou texto que deseja trocar</span>
                <div class="orc-trocar-btns">
                  <button type="button" class="btn-outline btn-xs" id="orc-trocar-undo" style="display:none;">Desfazer</button>
                  <button type="button" class="btn-outline btn-xs" id="orc-trocar-close">Fechar</button>
                  <button type="button" class="btn-primary btn-xs" id="orc-trocar-apply">Trocar em tudo</button>
                </div>
              </div>
            </div>
            <div id="orc-itens-list" style="display:flex;flex-direction:column;gap:10px;"></div>
            <div class="doc-total-bar orc-total-bar-col">
              <div class="orc-total-main">
                <span>TOTAL DO ORÇAMENTO</span>
                <span class="doc-total-val" id="orc-total-display">${formatarBRL(calcTotalItensOrcamento())}</span>
              </div>
              <div id="orc-total-internal" class="orc-total-internal"></div>
            </div>
          </div>

          <div class="doc-card" id="orc-fp-card">
            <div class="doc-card-head">
              <span>Formas de Pagamento <span id="orc-fp-badge" class="pill-tag ${orc.formasPagamento?.ativo ? "pill-ok" : ""}" style="margin-left:6px;text-transform:none;">${orc.formasPagamento?.ativo ? "Ativo no orçamento" : "Opcional"}</span></span>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn-outline btn-xs" id="orc-fp-add" style="display:${orc.formasPagamento?.ativo ? "inline-flex" : "none"};">${iconSvg("plus")}<span>Opção</span></button>
                <button type="button" class="btn-outline btn-xs" id="orc-fp-reset" style="display:${orc.formasPagamento?.ativo ? "inline-flex" : "none"};">Restaurar padrão</button>
                <button type="button" class="${orc.formasPagamento?.ativo ? "btn-outline" : "btn-primary"} btn-xs" id="orc-fp-toggle">${orc.formasPagamento?.ativo ? "Ocultar do orçamento" : "+ Incluir formas de pagamento"}</button>
              </div>
            </div>
            <div id="orc-fp-body" style="display:${orc.formasPagamento?.ativo ? "flex" : "none"};flex-direction:column;gap:8px;">
              <div class="fp-hint">Os descontos são em cascata: aplica a 1ª % sobre o total e a 2ª % sobre o valor restante (ex.: 5% + 7%).</div>
              <div id="orc-fp-list" class="fp-list"></div>
              <label class="fld" style="margin-top:2px;">
                <span>Texto da faixa amarela inferior (condição à vista)</span>
                <input type="text" id="orc-fp-nota" spellcheck="true" lang="pt-BR" value="${escapeHtml(orc.formasPagamento?.nota ?? "")}" placeholder="Ex.: Pagamento à vista: 50% no ato do contrato e 50% após a finalização da montagem dos móveis.">
              </label>
            </div>
          </div>

          <div class="doc-card">
            <div class="doc-card-head">
              <span>Observações Padrão (Obs:)</span>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn-outline btn-xs" id="orc-btn-add-obs">${iconSvg("plus")}<span>Obs</span></button>
                <button type="button" class="btn-outline btn-xs" id="orc-btn-reset-obs">Restaurar padrão</button>
              </div>
            </div>
            <div id="orc-obs-list" class="doc-check-list"></div>
          </div>
        </div>

        <div class="doc-preview-col" style="display:${orcShowPreview ? "" : "none"};">
          <div class="doc-preview-card">
            <div class="doc-preview-head">
              <span>Pré-visualização A4</span>
              <span class="pill-tag">Atualização ao vivo</span>
            </div>
            <div class="doc-preview-well">
              <div class="paper-a4" id="orc-preview-paper"></div>
            </div>
          </div>
        </div>
      </div>
    </div>`;

  const updateTotalOrcUi = () => {
    const disp = document.getElementById("orc-total-display");
    if (disp) disp.textContent = formatarBRL(calcTotalItensOrcamento());
    const intEl = document.getElementById("orc-total-internal");
    if (intEl) {
      const r = calcResumoInternoOrcamento();
      if (r.temAcessorios) {
        intEl.style.display = "flex";
        intEl.innerHTML = `<span>Cálculo interno (não sai no PDF/Contrato):</span><span>Marcenaria <b>${formatarBRL(r.totalMdf)}</b> + Acessórios/Extras <b>${formatarBRL(r.totalAcessorios)}</b></span>`;
      } else {
        intEl.style.display = "none";
        intEl.innerHTML = "";
      }
    }
  };

  const renderItensList = () => {
    const cntEl = document.getElementById("orc-itens-count");
    if (cntEl) cntEl.textContent = String((orc.itens || []).length);
    const box = document.getElementById("orc-itens-list");
    if (!box) return;
    updateTotalOrcUi();
    if (!orc.itens.length) {
      box.innerHTML = `<div class="doc-alert warn">Nenhum item ainda. Clique em <b>Puxar da Apresentação</b>, <b>Puxar das Pranchas</b> ou <b>Adicionar Item</b>.</div>`;
      return;
    }
    const ledPadrao = getValorLedMetroPadrao();
    box.innerHTML = orc.itens.map((it, idx) => {
      const hasVal = parseNumBR(it.valor) > 0;
      const ac = calcAcessoriosItem(it);
      const hasAc = ac.totalAcessorios > 0;
      const isOpen = expandedAcessoriosIds.has(it.id);
      const mdfRaw = it.valorMarcenaria !== undefined ? it.valorMarcenaria : it.valor;
      const mdfValStr = (mdfRaw === "" || mdfRaw === null || mdfRaw === undefined) ? "" : String(mdfRaw);
      const mdfNum = Math.max(0, parseNumBR(mdfRaw));
      const acObj = it.acessorios || {};
      const ledMStr = (acObj.ledMetros === "" || acObj.ledMetros === null || acObj.ledMetros === undefined) ? "" : String(acObj.ledMetros);
      const ledUnitStr = (acObj.ledValorMetro !== null && acObj.ledValorMetro !== undefined && String(acObj.ledValorMetro).trim() !== "") ? String(acObj.ledValorMetro) : "";
      const vidroLiqStr = (acObj.vidroLiquido === "" || acObj.vidroLiquido === null || acObj.vidroLiquido === undefined) ? "" : String(acObj.vidroLiquido);
      const metalonStr = (acObj.metalonValor === "" || acObj.metalonValor === null || acObj.metalonValor === undefined) ? "" : String(acObj.metalonValor);
      const extrasArr = Array.isArray(acObj.extras) ? acObj.extras : [];
      const descTxt = String(it.descricao || "");
      const showLedCite = ac.ledM > 0 && !/\bled\b/i.test(descTxt);
      const showVidroCite = ac.vidroLiq > 0 && !/(vidro|espelho)/i.test(descTxt);
      const showMetalonCite = ac.metalonTotal > 0 && !/metalon/i.test(descTxt);

      return `
      <div class="doc-item-card" data-idx="${idx}">
        <div class="doc-item-head">
          <span class="doc-item-badge">#${idx + 1}</span>
          <span class="pill-tag ${hasVal ? "pill-ok" : "pill-warn"}">${hasVal ? "Valor informado" : "Sem valor"}</span>
          ${it.aCotar ? `<span class="pill-tag pill-warn" title="Marcado para cotação de complemento">A cotar</span>` : ""}
          ${(it.valorManual !== undefined && it.valorManual !== null && String(it.valorManual).trim() !== "") ? `<span class="orc-manual-badge" title="Valor ajustado manualmente na Planilha de Custos">Manual</span>` : ""}
          <input type="text" class="orc-it-titulo" spellcheck="true" lang="pt-BR" data-idx="${idx}" value="${escapeHtml(it.titulo || it.ambiente || "")}" placeholder="Nome do ambiente (ex.: Sala, Cozinha...)" style="flex:1 1 200px;min-width:150px;font-weight:600;">
          <div class="doc-item-tools">
            <button type="button" class="btn-outline btn-xs orc-it-up" data-idx="${idx}" title="Mover para cima" ${idx === 0 ? "disabled" : ""}>${iconSvg("arrowUp")}</button>
            <button type="button" class="btn-outline btn-xs orc-it-dn" data-idx="${idx}" title="Mover para baixo" ${idx === orc.itens.length - 1 ? "disabled" : ""}>${iconSvg("arrowDown")}</button>
            <button type="button" class="btn-outline btn-xs orc-it-split" data-idx="${idx}" title="Dividir em Superior / Inferior">Dividir</button>
            <button type="button" class="btn-danger-outline btn-xs orc-it-del" data-idx="${idx}" title="Excluir item">${iconSvg("trash")}</button>
          </div>
        </div>
        <div class="orc-it-body-split">
          <textarea class="orc-it-desc" spellcheck="true" lang="pt-BR" data-idx="${idx}" placeholder="Descrição dos móveis, espessuras e acabamentos...">${escapeHtml(it.descricao || "")}</textarea>
          <div class="orc-it-valor-col ${hasAc ? "is-calc" : ""}" data-idx="${idx}" ${hasAc ? 'title="Valor total embutido (Marcenaria + Acessórios). Clique para editar abaixo."' : ""}>
            <span class="orc-it-valor-lbl">Valor (R$)</span>
            <div class="orc-it-valor-wrap">
              <span class="orc-it-valor-prefix">R$</span>
              <input type="number" step="0.01" min="0" class="orc-it-valor ${hasAc ? "orc-it-valor-calc" : ""}" data-idx="${idx}" value="${it.valor === "" || it.valor === null || it.valor === undefined ? "" : escapeHtml(String(it.valor))}" placeholder="0,00" ${hasAc ? 'readonly title="Valor total embutido (Marcenaria + Acessórios). Clique para editar abaixo."' : ""}>
            </div>
            <span class="orc-it-valor-hint">${hasAc ? "Marcenaria + Acess." : (hasVal ? formatarBRL(parseNumBR(it.valor)) : "Sem valor")}</span>
          </div>
        </div>
        <div class="orc-quick-bar">
          <select class="orc-cor-sel" data-idx="${idx}" title="Trocar [cor] pela chapa de MDF">
            <option value="">Aplicar cor de MDF...</option>
            ${((state.config?.orcamentoPadrao?.acabamentosFrequentes) || []).map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}
          </select>
          ${CHIPS_DETALHES_ORC.map(ch => `<button type="button" class="orc-chip-btn" data-idx="${idx}" data-chip="${escapeHtml(ch.texto)}">${escapeHtml(ch.label)}</button>`).join("")}
          <button type="button" class="orc-chip-btn orc-btn-modelo" data-idx="${idx}" title="Preencher com o texto padrão offline deste ambiente">Modelo padrão</button>
        </div>
        <div class="orc-ac-bar">
          <button type="button" class="orc-ac-toggle ${isOpen ? "open" : ""}" data-idx="${idx}">
            ${iconSvg("sliders")}
            <span>Acessórios / Extras</span>
            ${hasAc ? `<span class="orc-ac-badge">+ ${formatarBRL(ac.totalAcessorios)}</span>` : ""}
          </button>
          <span class="orc-ac-mini" style="display:${hasAc ? "inline" : "none"};">MDF ${formatarBRL(mdfNum)} + Acess. ${formatarBRL(ac.totalAcessorios)}</span>
        </div>
        ${isOpen ? `
        <div class="orc-ac-panel" data-idx="${idx}">
          <div class="orc-ac-grid">
            <div class="orc-ac-cell">
              <div class="orc-ac-cell-top">
                <label class="orc-ac-lbl">Marcenaria MDF (R$)</label>
                <span class="orc-ac-sub" data-sub="mdf">= ${formatarBRL(mdfNum)}</span>
              </div>
              <div class="orc-ac-cell-inputs">
                <input type="number" step="0.01" min="0" class="orc-ac-mdf" data-idx="${idx}" value="${escapeHtml(mdfValStr)}" placeholder="0,00">
              </div>
            </div>
            <div class="orc-ac-cell">
              <div class="orc-ac-cell-top">
                <label class="orc-ac-lbl">LED (m × R$/m)</label>
                <span class="orc-ac-sub" data-sub="led">= ${formatarBRL(ac.ledTotal)}</span>
              </div>
              <div class="orc-ac-cell-inputs">
                <input type="number" step="0.1" min="0" class="orc-ac-led-m" data-idx="${idx}" value="${escapeHtml(ledMStr)}" placeholder="0,0 m">
                <span class="orc-ac-op">×</span>
                <input type="number" step="1" min="0" class="orc-ac-led-unit" data-idx="${idx}" value="${escapeHtml(ledUnitStr)}" placeholder="${escapeHtml(String(ledPadrao))}" title="Valor por metro (padrão ${formatarBRL(ledPadrao)})">
                <button type="button" class="orc-chip-btn orc-ac-mention" data-idx="${idx}" data-kind="led" data-text="com perfil de LED" style="display:${showLedCite ? "inline-flex" : "none"};">+ Citar LED</button>
              </div>
            </div>
            <div class="orc-ac-cell">
              <div class="orc-ac-cell-top">
                <label class="orc-ac-lbl">Vidro / Espelho (líq.) <button type="button" class="orc-ac-ref-btn" data-idx="${idx}" data-cat="vidro" title="Consultar / puxar da Base de Preços">${iconSvg("search")}</button></label>
                <span class="orc-ac-sub" data-sub="vidro">= ${formatarBRL(ac.vidroTotal)} (${ac.vidroMult === 2 ? "×2" : "líq."})</span>
              </div>
              <div class="orc-ac-cell-inputs">
                <input type="number" step="0.01" min="0" class="orc-ac-vidro-liq" data-idx="${idx}" value="${escapeHtml(vidroLiqStr)}" placeholder="Líquido R$">
                <div class="orc-ac-seg" role="group" aria-label="Multiplicador de vidro">
                  <button type="button" class="orc-ac-mult-btn ${ac.vidroMult === 2 ? "active" : ""}" data-idx="${idx}" data-mult="2">×2</button>
                  <button type="button" class="orc-ac-mult-btn ${ac.vidroMult === 1 ? "active" : ""}" data-idx="${idx}" data-mult="1">×1</button>
                </div>
                <button type="button" class="orc-chip-btn orc-ac-mention" data-idx="${idx}" data-kind="vidro" data-text="portas em vidro incolor" style="display:${showVidroCite ? "inline-flex" : "none"};">+ Citar Vidro</button>
              </div>
            </div>
            <div class="orc-ac-cell">
              <div class="orc-ac-cell-top">
                <label class="orc-ac-lbl">Metalon (valor final) <button type="button" class="orc-ac-ref-btn" data-idx="${idx}" data-cat="metalon" title="Consultar / puxar da Base de Preços">${iconSvg("search")}</button></label>
                <span class="orc-ac-sub" data-sub="metalon">= ${formatarBRL(ac.metalonTotal)}</span>
              </div>
              <div class="orc-ac-cell-inputs">
                <input type="number" step="0.01" min="0" class="orc-ac-metalon" data-idx="${idx}" value="${escapeHtml(metalonStr)}" placeholder="0,00">
                <button type="button" class="orc-chip-btn orc-ac-mention" data-idx="${idx}" data-kind="metalon" data-text="com estrutura em metalon" style="display:${showMetalonCite ? "inline-flex" : "none"};">+ Citar Metalon</button>
              </div>
            </div>
          </div>
          <div class="orc-ac-extras">
            <div class="orc-ac-extras-head">
              <span>Extras:</span>
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                <button type="button" class="orc-chip-btn orc-ac-add-ext" data-idx="${idx}" data-nome="Detalhe curvo">+ Curvo</button>
                <button type="button" class="orc-chip-btn orc-ac-add-ext" data-idx="${idx}" data-nome="Montagem e desmontagem">+ Montagem</button>
                <button type="button" class="orc-chip-btn orc-ac-add-ext" data-idx="${idx}" data-nome="">+ Outro</button>
                <button type="button" class="orc-chip-btn orc-ac-ref-btn" data-idx="${idx}" data-cat="extra" title="Consultar / puxar da Base de Preços">${iconSvg("search")}<span>Base</span></button>
              </div>
            </div>
            ${extrasArr.length ? extrasArr.map((ex, eIdx) => `
              <div class="orc-ac-extra-row">
                <input type="text" class="orc-ac-ext-desc" data-idx="${idx}" data-eidx="${eIdx}" value="${escapeHtml(ex.nome || "")}" placeholder="Ex.: Detalhe curvo, Desmontagem...">
                <input type="number" step="0.01" min="0" class="orc-ac-ext-val" data-idx="${idx}" data-eidx="${eIdx}" value="${ex.valor === "" || ex.valor === null || ex.valor === undefined ? "" : escapeHtml(String(ex.valor))}" placeholder="Valor R$">
                <button type="button" class="btn-danger-outline btn-xs orc-ac-ext-del" data-idx="${idx}" data-eidx="${eIdx}" title="Remover extra">${iconSvg("trash")}</button>
              </div>`).join("") : ""}
          </div>
          <div class="orc-ac-footer">
            <span class="orc-ac-lock">${iconSvg("lock")}<span>Uso interno (não sai no PDF/Contrato)</span></span>
            <span>MDF <b data-sum="mdf">${formatarBRL(mdfNum)}</b> + Acess. <b data-sum="ac">${formatarBRL(ac.totalAcessorios)}</b> = <b data-sum="tot">${formatarBRL(parseNumBR(it.valor))}</b></span>
          </div>
        </div>` : ""}
      </div>`;
    }).join("");

    const syncItemCalcDom = (card, i) => {
      const it = orc.itens[i];
      if (!it || !card) return;
      const res = recalcularValorItem(it);
      const valInp = card.querySelector(".orc-it-valor");
      const valCol = card.querySelector(".orc-it-valor-col");
      const valHint = card.querySelector(".orc-it-valor-hint");
      const hasAcNow = res.totalAcessorios > 0;
      if (valInp) {
        valInp.value = (it.valor === "" || it.valor === null || it.valor === undefined) ? "" : String(it.valor);
        valInp.readOnly = hasAcNow;
        valInp.classList.toggle("orc-it-valor-calc", hasAcNow);
        valInp.title = hasAcNow ? "Valor total embutido (Marcenaria + Acessórios). Clique para editar abaixo." : "";
      }
      if (valCol) {
        valCol.classList.toggle("is-calc", hasAcNow);
        valCol.title = hasAcNow ? "Valor total embutido (Marcenaria + Acessórios). Clique para editar abaixo." : "";
      }
      if (valHint) {
        valHint.textContent = hasAcNow
          ? "Marcenaria + Acess."
          : (res.valorFinal > 0 ? formatarBRL(res.valorFinal) : "Sem valor");
      }
      const pill = card.querySelector(".pill-tag");
      if (pill) {
        const ok = res.valorFinal > 0;
        pill.className = `pill-tag ${ok ? "pill-ok" : "pill-warn"}`;
        pill.textContent = ok ? "Valor informado" : "Sem valor";
      }
      const setSub = (k, txt) => {
        const el = card.querySelector(`.orc-ac-sub[data-sub="${k}"]`);
        if (el) el.textContent = txt;
      };
      setSub("mdf", `= ${formatarBRL(res.base)}`);
      setSub("led", `= ${formatarBRL(res.ledTotal)}`);
      setSub("vidro", `= ${formatarBRL(res.vidroTotal)} (${res.vidroMult === 2 ? "×2" : "líq."})`);
      setSub("metalon", `= ${formatarBRL(res.metalonTotal)}`);
      const setSum = (k, txt) => {
        const el = card.querySelector(`.orc-ac-footer [data-sum="${k}"]`);
        if (el) el.textContent = txt;
      };
      setSum("mdf", formatarBRL(res.base));
      setSum("ac", formatarBRL(res.totalAcessorios));
      setSum("tot", formatarBRL(res.valorFinal));

      const toggleBtn = card.querySelector(".orc-ac-toggle");
      if (toggleBtn) {
        let badge = toggleBtn.querySelector(".orc-ac-badge");
        if (res.totalAcessorios > 0) {
          if (!badge) {
            badge = document.createElement("span");
            badge.className = "orc-ac-badge";
            toggleBtn.appendChild(badge);
          }
          badge.textContent = `+ ${formatarBRL(res.totalAcessorios)}`;
        } else if (badge) {
          badge.remove();
        }
      }
      const mini = card.querySelector(".orc-ac-mini");
      if (mini) {
        if (res.totalAcessorios > 0) {
          mini.style.display = "inline";
          mini.textContent = `MDF ${formatarBRL(res.base)} + Acess. ${formatarBRL(res.totalAcessorios)}`;
        } else {
          mini.style.display = "none";
        }
      }
      const descTxt = String(it.descricao || "");
      const mLed = card.querySelector('.orc-ac-mention[data-kind="led"]');
      if (mLed) mLed.style.display = (res.ledM > 0 && !/\bled\b/i.test(descTxt)) ? "inline-flex" : "none";
      const mVid = card.querySelector('.orc-ac-mention[data-kind="vidro"]');
      if (mVid) mVid.style.display = (res.vidroLiq > 0 && !/(vidro|espelho)/i.test(descTxt)) ? "inline-flex" : "none";
      const mMet = card.querySelector('.orc-ac-mention[data-kind="metalon"]');
      if (mMet) mMet.style.display = (res.metalonTotal > 0 && !/metalon/i.test(descTxt)) ? "inline-flex" : "none";

      syncContratoTotalsFromOrcamento();
      updateTotalOrcUi();
      updateOrcPreview();
      touchProjeto();
    };

    box.querySelectorAll(".orc-it-titulo").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        orc.itens[i].titulo = el.value;
        orc.itens[i].ambiente = el.value;
        updateOrcPreview();
        touchProjeto();
      });
    });
    box.querySelectorAll(".orc-it-valor-col").forEach(col => {
      col.addEventListener("click", (e) => {
        if (e.target.closest(".orc-it-valor")) return;
        const i = Number(col.dataset.idx);
        const it = orc.itens[i];
        if (it && calcAcessoriosItem(it).totalAcessorios > 0 && !expandedAcessoriosIds.has(it.id)) {
          ensureAcessoriosObj(it);
          expandedAcessoriosIds.clear();
          expandedAcessoriosIds.add(it.id);
          renderItensList();
          const mdfInp = box.querySelector(`.orc-ac-mdf[data-idx="${i}"]`);
          mdfInp?.focus();
        } else {
          col.querySelector(".orc-it-valor")?.focus();
        }
      });
    });
    box.querySelectorAll(".orc-it-valor").forEach(el => {
      el.addEventListener("click", () => {
        const i = Number(el.dataset.idx);
        const it = orc.itens[i];
        if (it && calcAcessoriosItem(it).totalAcessorios > 0 && !expandedAcessoriosIds.has(it.id)) {
          ensureAcessoriosObj(it);
          expandedAcessoriosIds.clear();
          expandedAcessoriosIds.add(it.id);
          renderItensList();
          const mdfInp = box.querySelector(`.orc-ac-mdf[data-idx="${i}"]`);
          mdfInp?.focus();
        }
      });
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        const it = orc.itens[i];
        const v = el.value === "" ? "" : parseFloat(el.value);
        it.valor = v;
        const hasAcNow = calcAcessoriosItem(it).totalAcessorios > 0;
        if (!hasAcNow) {
          it.valorMarcenaria = v;
        }
        const card = el.closest(".doc-item-card");
        const pill = card?.querySelector(".pill-tag");
        if (pill) {
          const ok = parseNumBR(it.valor) > 0;
          pill.className = `pill-tag ${ok ? "pill-ok" : "pill-warn"}`;
          pill.textContent = ok ? "Valor informado" : "Sem valor";
        }
        const valHint = card?.querySelector(".orc-it-valor-hint");
        if (valHint && !hasAcNow) {
          const num = parseNumBR(it.valor);
          valHint.textContent = num > 0 ? formatarBRL(num) : "Sem valor";
        }
        syncContratoTotalsFromOrcamento();
        updateTotalOrcUi();
        updateOrcPreview();
        touchProjeto();
      });
      el.addEventListener("blur", () => {
        if (el.readOnly || el.value === "") return;
        const i = Number(el.dataset.idx);
        const it = orc.itens[i];
        const num = parseFloat(el.value);
        if (!Number.isFinite(num) || num <= 0) return;
        const arr = arredondarRealInteiro(num);
        if (arr === num) return;
        el.value = String(arr);
        it.valor = arr;
        if (calcAcessoriosItem(it).totalAcessorios === 0) it.valorMarcenaria = arr;
        const card = el.closest(".doc-item-card");
        const valHint = card?.querySelector(".orc-it-valor-hint");
        if (valHint) valHint.textContent = formatarBRL(arr);
        syncContratoTotalsFromOrcamento();
        updateTotalOrcUi();
        updateOrcPreview();
        touchProjeto();
      });
    });
    box.querySelectorAll(".orc-it-desc").forEach(el => {
      autoResizeOrcTextarea(el);
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        orc.itens[i].descricao = el.value;
        autoResizeOrcTextarea(el);
        updateOrcPreview();
        touchProjeto();
      });
    });
    requestAnimationFrame(() => autoResizeAllOrcTextareas());
    box.querySelectorAll(".orc-ac-toggle").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.idx);
        const it = orc.itens[i];
        if (!it) return;
        if (expandedAcessoriosIds.has(it.id)) {
          expandedAcessoriosIds.delete(it.id);
        } else {
          ensureAcessoriosObj(it);
          expandedAcessoriosIds.clear();
          expandedAcessoriosIds.add(it.id);
        }
        renderItensList();
      });
    });
    box.querySelectorAll(".orc-ac-mdf").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        const it = orc.itens[i];
        ensureAcessoriosObj(it);
        it.valorMarcenaria = el.value === "" ? "" : parseFloat(el.value);
        syncItemCalcDom(el.closest(".doc-item-card"), i);
      });
    });
    box.querySelectorAll(".orc-ac-led-m").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        const ac = ensureAcessoriosObj(orc.itens[i]);
        ac.ledMetros = el.value === "" ? "" : parseFloat(el.value);
        syncItemCalcDom(el.closest(".doc-item-card"), i);
      });
    });
    box.querySelectorAll(".orc-ac-led-unit").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        const ac = ensureAcessoriosObj(orc.itens[i]);
        ac.ledValorMetro = el.value === "" ? null : parseFloat(el.value);
        syncItemCalcDom(el.closest(".doc-item-card"), i);
      });
    });
    box.querySelectorAll(".orc-ac-vidro-liq").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        const ac = ensureAcessoriosObj(orc.itens[i]);
        ac.vidroLiquido = el.value === "" ? "" : parseFloat(el.value);
        syncItemCalcDom(el.closest(".doc-item-card"), i);
      });
    });
    box.querySelectorAll(".orc-ac-mult-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.idx);
        const mult = Number(btn.dataset.mult) === 1 ? 1 : 2;
        const ac = ensureAcessoriosObj(orc.itens[i]);
        ac.vidroMult = mult;
        recalcularValorItem(orc.itens[i]);
        syncContratoTotalsFromOrcamento();
        renderItensList();
        updateOrcPreview();
        touchProjeto();
      });
    });
    box.querySelectorAll(".orc-ac-metalon").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        const ac = ensureAcessoriosObj(orc.itens[i]);
        ac.metalonValor = el.value === "" ? "" : parseFloat(el.value);
        syncItemCalcDom(el.closest(".doc-item-card"), i);
      });
    });
    box.querySelectorAll(".orc-ac-ref-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.idx);
        const cat = btn.dataset.cat || "todas";
        openTabelaPrecosModal({ itemIdx: i, categoria: cat });
      });
    });
    box.querySelectorAll(".orc-ac-add-ext").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.idx);
        const nome = btn.dataset.nome || "";
        const ac = ensureAcessoriosObj(orc.itens[i]);
        ac.extras.push({ id: uid("ext"), nome, valor: "" });
        expandedAcessoriosIds.add(orc.itens[i].id);
        renderItensList();
        touchProjeto();
      });
    });
    box.querySelectorAll(".orc-ac-ext-desc").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        const ei = Number(el.dataset.eidx);
        const ac = ensureAcessoriosObj(orc.itens[i]);
        if (ac.extras[ei]) ac.extras[ei].nome = el.value;
        touchProjeto();
      });
    });
    box.querySelectorAll(".orc-ac-ext-val").forEach(el => {
      el.addEventListener("input", () => {
        const i = Number(el.dataset.idx);
        const ei = Number(el.dataset.eidx);
        const ac = ensureAcessoriosObj(orc.itens[i]);
        if (ac.extras[ei]) ac.extras[ei].valor = el.value === "" ? "" : parseFloat(el.value);
        syncItemCalcDom(el.closest(".doc-item-card"), i);
      });
    });
    box.querySelectorAll(".orc-ac-ext-del").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.idx);
        const ei = Number(btn.dataset.eidx);
        const ac = ensureAcessoriosObj(orc.itens[i]);
        ac.extras.splice(ei, 1);
        recalcularValorItem(orc.itens[i]);
        syncContratoTotalsFromOrcamento();
        renderItensList();
        updateOrcPreview();
        touchProjeto();
      });
    });
    box.querySelectorAll(".orc-ac-mention").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.idx);
        const txt = btn.dataset.text || "";
        if (!txt || !orc.itens[i]) return;
        let d = String(orc.itens[i].descricao || "").trim();
        if (!d.toLowerCase().includes(txt.toLowerCase())) {
          d = d ? `${d.replace(/[.,;\s]+$/, "")}, ${txt}.` : `${txt}.`;
          orc.itens[i].descricao = d;
          renderItensList();
          updateOrcPreview();
          touchProjeto();
        }
      });
    });
    box.querySelectorAll(".orc-cor-sel").forEach(sel => {
      sel.addEventListener("change", () => {
        const cor = sel.value;
        if (!cor) return;
        const i = Number(sel.dataset.idx);
        const corLower = cor.toLowerCase();
        let d = String(orc.itens[i].descricao || "").trim();
        if (!d) {
          d = buscarModeloAmbienteOffline(orc.itens[i].titulo || orc.itens[i].ambiente);
        }
        if (/\[[^\]]*\]/.test(d)) {
          d = d.replace(/\[[^\]]*\]/, corLower);
        } else {
          d = d.replace(/\.+$/, "") + `, padrão ${corLower}.`;
        }
        orc.itens[i].descricao = d;
        sel.value = "";
        renderItensList(); updateOrcPreview(); touchProjeto();
      });
    });
    box.querySelectorAll(".orc-chip-btn[data-chip]").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.idx);
        const chipTxt = btn.dataset.chip || "";
        if (!chipTxt) return;
        let d = String(orc.itens[i].descricao || "").trim();
        if (!d.toLowerCase().includes(chipTxt.toLowerCase())) {
          d = d ? `${d.replace(/[.,;\s]+$/, "")}, ${chipTxt}.` : `${chipTxt}.`;
          orc.itens[i].descricao = d;
          renderItensList(); updateOrcPreview(); touchProjeto();
        }
      });
    });
    box.querySelectorAll(".orc-btn-modelo").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.idx);
        orc.itens[i].descricao = buscarModeloAmbienteOffline(orc.itens[i].titulo || orc.itens[i].ambiente);
        renderItensList(); updateOrcPreview(); touchProjeto();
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
      const inf = { ...cloneJson(orig), id: uid("item"), titulo: `${baseTit} – Inferior`, ambiente: `${baseTit} – Inferior`, valor: "", valorMarcenaria: "" };
      delete inf.acessorios;
      orc.itens.splice(i, 1, sup, inf);
      syncContratoTotalsFromOrcamento();
      renderItensList();
      updateOrcPreview();
      touchProjeto();
    }));
    box.querySelectorAll(".orc-it-del").forEach(b => b.addEventListener("click", () => {
      const i = Number(b.dataset.idx);
      orc.itens.splice(i, 1);
      syncContratoTotalsFromOrcamento();
      renderItensList();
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
        <textarea class="orc-obs-txt" spellcheck="true" lang="pt-BR" data-idx="${idx}">${escapeHtml(ob.texto || "")}</textarea>
        <button type="button" class="btn-danger-outline btn-xs orc-obs-del" data-idx="${idx}" title="Remover observação">${iconSvg("trash")}</button>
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

  const ensureFp = () => {
    if (!orc.formasPagamento || typeof orc.formasPagamento !== "object") {
      orc.formasPagamento = createDefaultFormasPagamento();
    }
    if (!Array.isArray(orc.formasPagamento.opcoes)) {
      orc.formasPagamento.opcoes = createDefaultFormasPagamento().opcoes;
    }
    return orc.formasPagamento;
  };

  const updateFpCalculatedValues = () => {
    const fp = ensureFp();
    const total = calcTotalItensOrcamento();
    (fp.opcoes || []).forEach((op, idx) => {
      const elVal = document.querySelector(`.fp-calc-val[data-idx="${idx}"]`);
      const elSub = document.querySelector(`.fp-calc-sub[data-idx="${idx}"]`);
      if (!elVal) return;
      const calc = calcularOpcaoFormaPagamento(total, op);
      elVal.textContent = calc.isAvista ? `À vista ${formatarBRL(calc.valorExibido)}` : `${calc.nParc}X de ${formatarBRL(calc.valorExibido)}`;
      if (elSub) {
        const parts = [];
        if (calc.descEfetivoPct > 0) parts.push(`-${calc.descEfetivoPct.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`);
        if (!calc.isAvista && calc.descEfetivoPct > 0) parts.push(`total ${formatarBRL(calc.totalLiquido)}`);
        elSub.textContent = parts.join(" · ");
      }
    });
  };

  const renderFormasPagList = () => {
    const fp = ensureFp();
    const box = document.getElementById("orc-fp-list");
    if (!box) return;
    box.innerHTML = (fp.opcoes || []).map((op, idx) => {
      const isAv = op.tipo === "avista";
      return `
        <div class="fp-edit-row" data-idx="${idx}">
          <input type="checkbox" class="fp-chk" data-idx="${idx}" ${op.ativo !== false ? "checked" : ""} title="Exibir esta opção no orçamento">
          <select class="fp-tipo" data-idx="${idx}" aria-label="Tipo">
            <option value="parcelado" ${!isAv ? "selected" : ""}>Parcelado</option>
            <option value="avista" ${isAv ? "selected" : ""}>À vista</option>
          </select>
          <label class="fp-mini-fld ${isAv ? "is-disabled" : ""}">
            <span>Parc.</span>
            <input type="number" class="fp-parc" data-idx="${idx}" min="1" max="60" value="${escapeHtml(String(isAv ? 1 : (op.parcelas || 1)))}" ${isAv ? "disabled" : ""}>
          </label>
          <label class="fp-mini-fld">
            <span>1º %</span>
            <input type="text" class="fp-d1" data-idx="${idx}" value="${escapeHtml(String(op.desc1 ?? 0))}" placeholder="0">
          </label>
          <label class="fp-mini-fld">
            <span>2º %</span>
            <input type="text" class="fp-d2" data-idx="${idx}" value="${escapeHtml(String(op.desc2 ?? 0))}" placeholder="0">
          </label>
          <div class="fp-calc-wrap">
            <div class="fp-calc-val" data-idx="${idx}">—</div>
            <div class="fp-calc-sub" data-idx="${idx}"></div>
          </div>
          <button type="button" class="btn-danger-outline btn-xs fp-del" data-idx="${idx}" title="Remover opção">${iconSvg("trash")}</button>
        </div>`;
    }).join("");

    box.querySelectorAll(".fp-chk").forEach(chk => chk.addEventListener("change", () => {
      fp.opcoes[Number(chk.dataset.idx)].ativo = chk.checked;
      updateOrcPreview(); touchProjeto();
    }));
    box.querySelectorAll(".fp-tipo").forEach(sel => sel.addEventListener("change", () => {
      const it = fp.opcoes[Number(sel.dataset.idx)];
      it.tipo = sel.value === "avista" ? "avista" : "parcelado";
      if (it.tipo === "avista") it.parcelas = 1;
      else if (!it.parcelas || it.parcelas < 2) it.parcelas = 6;
      renderFormasPagList();
      updateOrcPreview();
      touchProjeto();
    }));
    box.querySelectorAll(".fp-parc").forEach(inp => inp.addEventListener("input", () => {
      fp.opcoes[Number(inp.dataset.idx)].parcelas = Math.max(1, parseInt(inp.value || "1", 10) || 1);
      updateFpCalculatedValues();
      updateOrcPreview();
      touchProjeto();
    }));
    box.querySelectorAll(".fp-d1").forEach(inp => inp.addEventListener("input", () => {
      fp.opcoes[Number(inp.dataset.idx)].desc1 = Math.max(0, Math.min(99.9, parseNumBR(inp.value)));
      updateFpCalculatedValues();
      updateOrcPreview();
      touchProjeto();
    }));
    box.querySelectorAll(".fp-d2").forEach(inp => inp.addEventListener("input", () => {
      fp.opcoes[Number(inp.dataset.idx)].desc2 = Math.max(0, Math.min(99.9, parseNumBR(inp.value)));
      updateFpCalculatedValues();
      updateOrcPreview();
      touchProjeto();
    }));
    box.querySelectorAll(".fp-del").forEach(btn => btn.addEventListener("click", () => {
      fp.opcoes.splice(Number(btn.dataset.idx), 1);
      renderFormasPagList();
      updateOrcPreview();
      touchProjeto();
    }));
    updateFpCalculatedValues();
  };

  const syncFpUiVisibility = () => {
    const fp = ensureFp();
    const body = document.getElementById("orc-fp-body");
    const badge = document.getElementById("orc-fp-badge");
    const btnTog = document.getElementById("orc-fp-toggle");
    const btnAdd = document.getElementById("orc-fp-add");
    const btnRes = document.getElementById("orc-fp-reset");
    if (body) body.style.display = fp.ativo ? "flex" : "none";
    if (badge) {
      badge.textContent = fp.ativo ? "Ativo no orçamento" : "Opcional";
      badge.className = fp.ativo ? "pill-tag pill-ok" : "pill-tag";
    }
    if (btnTog) {
      btnTog.textContent = fp.ativo ? "Ocultar do orçamento" : "+ Incluir formas de pagamento";
      btnTog.className = fp.ativo ? "btn-outline btn-xs" : "btn-primary btn-xs";
    }
    if (btnAdd) btnAdd.style.display = fp.ativo ? "inline-flex" : "none";
    if (btnRes) btnRes.style.display = fp.ativo ? "inline-flex" : "none";
  };

  document.getElementById("orc-fp-toggle")?.addEventListener("click", () => {
    const fp = ensureFp();
    fp.ativo = !fp.ativo;
    if (fp.ativo && !(fp.opcoes || []).length) {
      fp.opcoes = createDefaultFormasPagamento().opcoes;
    }
    syncFpUiVisibility();
    renderFormasPagList();
    updateOrcPreview();
    touchProjeto();
  });
  document.getElementById("orc-fp-add")?.addEventListener("click", () => {
    const fp = ensureFp();
    fp.opcoes.push({ id: uid("fp"), ativo: true, tipo: "parcelado", parcelas: 10, desc1: 0, desc2: 0 });
    renderFormasPagList();
    updateOrcPreview();
    touchProjeto();
  });
  document.getElementById("orc-fp-reset")?.addEventListener("click", () => {
    const def = createDefaultFormasPagamento();
    def.ativo = true;
    orc.formasPagamento = def;
    const notaInp = document.getElementById("orc-fp-nota");
    if (notaInp) notaInp.value = def.nota;
    renderFormasPagList();
    updateOrcPreview();
    touchProjeto();
    emit("toast", { msg: "Formas de pagamento restauradas para o padrão (12X, 8X e À vista).", type: "ok" });
  });
  document.getElementById("orc-fp-nota")?.addEventListener("input", (e) => {
    ensureFp().nota = e.target.value;
    updateOrcPreview();
    updateRevBadge();
    touchProjeto();
  });

  const updateRevBadge = () => {
    const badge = document.getElementById("orc-rev-badge");
    if (!badge) return;
    const count = analisarOrtografiaOrcamento().length;
    badge.style.display = "inline-flex";
    badge.textContent = String(count);
    badge.classList.toggle("is-ok", count === 0);
    const btn = document.getElementById("orc-btn-revisar");
    if (btn) btn.title = count > 0 ? `${count} sugestão(ões) de revisão encontrada(s)` : "Nenhum erro encontrado na revisão rápida";
  };

  const abrirModalRevisaoTexto = () => {
    const backdrop = document.getElementById("modal-revisar-texto");
    const listEl = document.getElementById("rev-list");
    const pillEl = document.getElementById("rev-count-pill");
    const btnApplyAll = document.getElementById("btn-rev-apply-all");
    const btnAll = document.getElementById("btn-rev-all");
    const btnNone = document.getElementById("btn-rev-none");
    const btnClose = document.getElementById("btn-rev-close");
    if (!backdrop || !listEl || !btnApplyAll) return;

    let issues = [];
    const selectedIds = new Set();

    const syncApplyCount = () => {
      const n = selectedIds.size;
      btnApplyAll.textContent = `Corrigir selecionados (${n})`;
      btnApplyAll.disabled = n === 0;
    };

    const syncAfterEdit = () => {
      renderItensList();
      renderFormasPagList();
      renderObsList();
      const notaInp = document.getElementById("orc-fp-nota");
      if (notaInp) notaInp.value = orc.formasPagamento?.nota || "";
      updateOrcPreview();
      updateRevBadge();
      touchProjeto();
    };

    const renderList = (resetSel = false) => {
      issues = analisarOrtografiaOrcamento();
      if (resetSel) {
        selectedIds.clear();
        issues.forEach(it => selectedIds.add(it.id));
      } else {
        const valid = new Set(issues.map(it => it.id));
        for (const id of Array.from(selectedIds)) {
          if (!valid.has(id)) selectedIds.delete(id);
        }
      }
      if (pillEl) {
        pillEl.textContent = issues.length === 0 ? "Tudo certo" : `${issues.length} sugestão(ões)`;
        pillEl.className = `pill-tag ${issues.length === 0 ? "pill-ok" : "pill-warn"}`;
      }
      if (!issues.length) {
        listEl.innerHTML = `<div class="rev-empty">Tudo certo! Nenhum erro de ortografia, crase ou pontuação encontrado.</div>`;
        syncApplyCount();
        return;
      }
      listEl.innerHTML = issues.map(it => `
        <div class="rev-item" data-id="${escapeHtml(it.id)}">
          <input type="checkbox" class="rev-chk" data-id="${escapeHtml(it.id)}" ${selectedIds.has(it.id) ? "checked" : ""}>
          <div class="rev-item-body">
            <div class="rev-item-meta">
              <span class="rev-loc">${escapeHtml(it.local)}</span>
              <span class="rev-reason">${escapeHtml(it.motivo)}</span>
            </div>
            <div class="rev-snippet">${escapeHtml(it.pre)}<del class="rev-del">${escapeHtml(it.orig)}</del> → <ins class="rev-ins">${escapeHtml(it.novo)}</ins>${escapeHtml(it.post)}</div>
          </div>
          <button type="button" class="btn-outline btn-xs rev-single-btn" data-id="${escapeHtml(it.id)}">Aplicar</button>
        </div>`).join("");

      listEl.querySelectorAll(".rev-chk").forEach(chk => {
        chk.addEventListener("change", () => {
          if (chk.checked) selectedIds.add(chk.dataset.id);
          else selectedIds.delete(chk.dataset.id);
          syncApplyCount();
        });
      });
      listEl.querySelectorAll(".rev-single-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          const target = issues.find(x => x.id === btn.dataset.id);
          if (!target) return;
          salvarRevisaoAutomaticaSeMudou("Antes da revisão de texto");
          const applied = _aplicarCorrecoesPorCampo([target]);
          if (applied > 0) {
            syncAfterEdit();
            renderList(false);
            emit("toast", { msg: "Correção aplicada!", type: "ok" });
          }
        });
      });
      syncApplyCount();
    };

    if (btnAll) btnAll.onclick = () => { issues.forEach(i => selectedIds.add(i.id)); renderList(false); };
    if (btnNone) btnNone.onclick = () => { selectedIds.clear(); renderList(false); };
    if (btnClose) btnClose.onclick = () => backdrop.classList.remove("open");
    backdrop.onclick = (e) => { if (e.target === backdrop) backdrop.classList.remove("open"); };
    btnApplyAll.onclick = () => {
      const escolhidos = issues.filter(i => selectedIds.has(i.id));
      if (!escolhidos.length) return;
      salvarRevisaoAutomaticaSeMudou("Antes da revisão de texto");
      const n = _aplicarCorrecoesPorCampo(escolhidos);
      syncAfterEdit();
      renderList(true);
      emit("toast", { msg: `${n} correção(ões) aplicada(s)!`, type: "ok" });
    };

    renderList(true);
    backdrop.classList.add("open");
  };

  document.getElementById("orc-btn-revisar")?.addEventListener("click", abrirModalRevisaoTexto);
  document.getElementById("orc-btn-quebrar-linhas")?.addEventListener("click", () => {
    let mudados = 0;
    const novos = (orc.itens || []).map(it => {
      const orig = String(it.descricao || "");
      const novo = quebrarTextoPorItem(orig);
      if (novo !== orig) mudados++;
      return { it, novo };
    });
    if (!mudados) {
      emit("toast", { msg: "Os ambientes já estão separados por linha.", type: "ok" });
      return;
    }
    salvarRevisaoAutomaticaSeMudou("Antes de separar por item");
    novos.forEach(({ it, novo }) => { it.descricao = novo; });
    renderItensList();
    updateOrcPreview();
    updateRevBadge();
    touchProjeto();
    emit("toast", { msg: `${mudados} ambiente(s) organizado(s) com cada móvel em uma linha!`, type: "ok" });
  });
  document.getElementById("orc-btn-toggle-preview")?.addEventListener("click", () => {
    orcShowPreview = !orcShowPreview;
    try { localStorage.setItem("ed_orc_show_preview", orcShowPreview ? "1" : "0"); } catch { /* ignore */ }
    const cols = root.querySelector(".doc-columns");
    const prevCol = root.querySelector(".doc-preview-col");
    const btn = document.getElementById("orc-btn-toggle-preview");
    if (cols) cols.classList.toggle("doc-columns-full", !orcShowPreview);
    if (prevCol) prevCol.style.display = orcShowPreview ? "" : "none";
    if (btn) {
      btn.classList.toggle("is-active", orcShowPreview);
      const sp = btn.querySelector("span");
      if (sp) sp.textContent = orcShowPreview ? "Ocultar Prévia A4" : "Ver Prévia A4";
    }
    if (orcShowPreview) updateOrcPreview();
    requestAnimationFrame(() => autoResizeAllOrcTextareas());
  });

  renderItensList();
  renderFormasPagList();
  renderObsList();
  updateOrcPreview();
  updateRevBadge();

  document.getElementById("orc-cliente")?.addEventListener("input", (e) => {
    const oldCli = orc.cliente;
    orc.cliente = e.target.value;
    if (!state.projeto.cliente || state.projeto.cliente === oldCli) {
      state.projeto.cliente = orc.cliente;
    }
    if (state.projeto.contrato && (!state.projeto.contrato.nome || state.projeto.contrato.nome === oldCli)) {
      state.projeto.contrato.nome = orc.cliente;
    }
    if (state.hasProject) {
      document.title = `${orc.cliente.trim() || state.projeto.cliente || "Cliente"} — StudioPlano`;
    }
    emit("statusChanged");
    updateOrcPreview();
    touchProjeto();
  });
  document.getElementById("orc-data")?.addEventListener("input", (e) => {
    e.target.value = maskData(e.target.value);
    orc.data = e.target.value;
    orc.dataAuto = false;
    const btn = document.getElementById("orc-btn-data-auto");
    if (btn) {
      btn.classList.remove("is-active");
      btn.textContent = "Hoje";
      btn.title = "Clique para voltar à data automática de hoje";
    }
    updateOrcPreview();
    touchProjeto();
  });
  document.getElementById("orc-btn-data-auto")?.addEventListener("click", () => {
    const inp = document.getElementById("orc-data");
    const btn = document.getElementById("orc-btn-data-auto");
    if (orc.dataAuto === false) {
      orc.dataAuto = true;
      orc.data = hojeDDMMYYYY();
      if (inp) inp.value = orc.data;
      if (btn) {
        btn.classList.add("is-active");
        btn.textContent = "Auto";
        btn.title = "Data automática de hoje (clique para fixar manualmente)";
      }
      updateOrcPreview();
      touchProjeto();
    } else {
      orc.dataAuto = false;
      if (btn) {
        btn.classList.remove("is-active");
        btn.textContent = "Hoje";
        btn.title = "Clique para voltar à data automática de hoje";
      }
      inp?.focus();
      touchProjeto();
    }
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
  document.getElementById("orc-btn-add-extra")?.addEventListener("click", () => {
    orc.itens.push({
      id: uid("item"),
      ambiente: "Serviços Extras",
      titulo: "Serviços Extras",
      descricao: "Montagem e desmontagem de móveis existentes.",
      valor: "",
      quantidade: 1
    });
    renderItensList(); updateOrcPreview(); touchProjeto();
  });

  // Troca rápida de cor / texto em todos os ambientes do orçamento
  const trocarBox = document.getElementById("orc-trocar-box");
  const trocarChips = document.getElementById("orc-trocar-chips");
  const trocarDe = document.getElementById("orc-trocar-de");
  const trocarPara = document.getElementById("orc-trocar-para");
  const trocarObs = document.getElementById("orc-trocar-obs");
  const trocarStatus = document.getElementById("orc-trocar-status");
  const trocarUndo = document.getElementById("orc-trocar-undo");
  let lastReplaceBackup = null;

  const updateTrocarStatus = () => {
    if (!trocarStatus) return;
    const de = (trocarDe?.value || "").trim();
    if (!de) {
      trocarStatus.textContent = "Digite a cor ou texto que deseja trocar";
      trocarStatus.classList.remove("is-found", "is-empty");
      return;
    }
    const { totalOcorrencias, totalAmbientes, totalObs } = contarOcorrenciasTextoOrcamento(orc, de, !!trocarObs?.checked);
    if (totalOcorrencias === 0) {
      trocarStatus.textContent = `Não encontrado "${de}" no orçamento`;
      trocarStatus.classList.remove("is-found");
      trocarStatus.classList.add("is-empty");
      return;
    }
    const partes = [];
    if (totalAmbientes > 0) partes.push(`${totalAmbientes} ${totalAmbientes === 1 ? "ambiente" : "ambientes"}`);
    if (totalObs > 0) partes.push(`${totalObs} obs.`);
    trocarStatus.textContent = `Encontrado em ${partes.join(" e ")} (${totalOcorrencias} ${totalOcorrencias === 1 ? "ocorrência" : "ocorrências"})`;
    trocarStatus.classList.add("is-found");
    trocarStatus.classList.remove("is-empty");
  };

  const renderTrocarChips = () => {
    if (!trocarChips) return;
    const cores = detectarCoresNoOrcamento(orc.itens);
    if (!cores.length) {
      trocarChips.style.display = "none";
      trocarChips.innerHTML = "";
      return;
    }
    trocarChips.style.display = "flex";
    trocarChips.innerHTML = `<span class="orc-trocar-chips-lbl">Cores no orçamento:</span>` +
      cores.map(c => `<button type="button" class="orc-trocar-chip" data-cor="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("");
    trocarChips.querySelectorAll(".orc-trocar-chip").forEach(btn => {
      btn.addEventListener("click", () => {
        if (trocarDe) trocarDe.value = btn.dataset.cor || "";
        updateTrocarStatus();
        trocarPara?.focus();
      });
    });
  };

  const executarTrocaCor = () => {
    const de = (trocarDe?.value || "").trim();
    const para = (trocarPara?.value ?? "").trim();
    const inclObs = !!trocarObs?.checked;
    if (!de) {
      emit("toast", { msg: "Digite a cor ou texto atual que deseja trocar.", type: "warn" });
      trocarDe?.focus();
      return;
    }
    const prev = contarOcorrenciasTextoOrcamento(orc, de, inclObs);
    if (prev.totalOcorrencias === 0) {
      emit("toast", { msg: `Não encontrei "${de}" no orçamento.`, type: "warn" });
      updateTrocarStatus();
      return;
    }
    salvarRevisaoAutomaticaSeMudou(`Antes de trocar "${de}" → "${para}"`);
    const res = substituirTextoEmOrcamento(orc, de, para, inclObs);
    lastReplaceBackup = { itens: res.backupItens, obsItens: res.backupObs, de, para };
    if (trocarUndo) trocarUndo.style.display = "inline-flex";
    renderItensList();
    renderObsList();
    updateOrcPreview();
    renderTrocarChips();
    updateTrocarStatus();
    touchProjeto();
    const locMsg = res.totalAmbientes > 0
      ? `${res.totalAmbientes} ${res.totalAmbientes === 1 ? "ambiente" : "ambientes"}`
      : `${res.totalObs} obs.`;
    emit("toast", {
      msg: `Trocado "${de}" → "${para}" em ${locMsg} (${res.totalOcorrencias} ${res.totalOcorrencias === 1 ? "ocorrência" : "ocorrências"}). O Contrato também foi atualizado.`,
      type: "ok"
    });
  };

  document.getElementById("orc-btn-trocar-cor")?.addEventListener("click", () => {
    if (!trocarBox) return;
    const aberto = trocarBox.style.display !== "none";
    if (aberto) {
      trocarBox.style.display = "none";
    } else {
      trocarBox.style.display = "flex";
      renderTrocarChips();
      updateTrocarStatus();
      trocarDe?.focus();
    }
  });
  document.getElementById("orc-trocar-close")?.addEventListener("click", () => {
    if (trocarBox) trocarBox.style.display = "none";
  });
  trocarDe?.addEventListener("input", updateTrocarStatus);
  trocarObs?.addEventListener("change", updateTrocarStatus);
  trocarPara?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      executarTrocaCor();
    }
  });
  document.getElementById("orc-trocar-apply")?.addEventListener("click", executarTrocaCor);
  trocarUndo?.addEventListener("click", () => {
    if (!lastReplaceBackup) return;
    orc.itens = cloneJson(lastReplaceBackup.itens);
    orc.obsItens = cloneJson(lastReplaceBackup.obsItens);
    const { de, para } = lastReplaceBackup;
    lastReplaceBackup = null;
    trocarUndo.style.display = "none";
    renderItensList();
    renderObsList();
    updateOrcPreview();
    renderTrocarChips();
    updateTrocarStatus();
    touchProjeto();
    emit("toast", { msg: `Troca "${de}" → "${para}" desfeita.`, type: "ok" });
  });
  document.getElementById("orc-btn-puxar-ap")?.addEventListener("click", () => {
    const res = puxarAmbientesDaApresentacao(false);
    renderItensList();
    document.getElementById("orc-total-display").textContent = formatarBRL(calcTotalItensOrcamento());
    updateOrcPreview();
    touchProjeto();
    if (!res.totalUnicos) {
      emit("toast", { msg: "Nenhum slide de ambiente encontrado na Apresentação ainda.", type: "warn" });
    } else if (res.adicionados > 0) {
      emit("toast", { msg: `${res.adicionados} ambiente(s) puxado(s) com rascunho automático no seu padrão.`, type: "ok" });
    } else {
      emit("toast", { msg: "Todos os ambientes da Apresentação já estão no Orçamento.", type: "ok" });
    }
  });
  document.getElementById("orc-btn-ia")?.addEventListener("click", async () => {
    if (!state.serverMode && !state.cloudMode) {
      emit("toast", { msg: "Disponível apenas com o servidor ativo.", type: "warn" });
      return;
    }
    const apiKey = String(state.config?.ia?.apiKey || "").trim();
    if (!apiKey) {
      emit("toast", { msg: "Configure sua chave gratuita do Google Gemini para a IA ler as fotos.", type: "warn" });
      await openConfigModal("ia");
      return;
    }
    const btnIa = document.getElementById("orc-btn-ia");
    const oldHtml = btnIa?.innerHTML || "";
    if (btnIa) {
      btnIa.disabled = true;
      btnIa.innerHTML = `${iconSvg("sparkles")}<span>Analisando fotos...</span>`;
    }
    try {
      const res = await gerarOrcamentoIaAPI(state.projeto);
      if (!res.ok) {
        if (res.code === "NO_API_KEY") {
          emit("toast", { msg: res.error, type: "warn" });
          await openConfigModal("ia");
        } else {
          emit("toast", { msg: res.error || "Falha ao analisar imagens com IA.", type: "err" });
        }
        return;
      }
      const itensIa = res.itens || [];
      const porKey = new Map();
      (orc.itens || []).forEach(it => {
        const k = normTextoSemAcento(it.ambiente || it.titulo || "");
        if (k && !porKey.has(k)) porKey.set(k, it);
      });
      const conflitos = itensIa.some(row => {
        const ex = porKey.get(normTextoSemAcento(row.ambiente));
        return ex && String(ex.descricao || "").trim() !== "";
      });
      const aplicarIa = (sobrescrever) => {
        let atualizados = 0;
        let criados = 0;
        for (const row of itensIa) {
          const k = normTextoSemAcento(row.ambiente);
          const ex = porKey.get(k);
          if (ex) {
            if (sobrescrever || !String(ex.descricao || "").trim()) {
              ex.descricao = row.descricao;
              atualizados++;
            }
          } else {
            const novo = {
              id: uid("item"),
              ambiente: row.ambiente,
              titulo: row.ambiente,
              descricao: row.descricao,
              valor: "",
              quantidade: 1
            };
            orc.itens.push(novo);
            porKey.set(k, novo);
            criados++;
          }
        }
        renderItensList();
        document.getElementById("orc-total-display").textContent = formatarBRL(calcTotalItensOrcamento());
        updateOrcPreview();
        touchProjeto();
        emit("toast", {
          msg: `IA analisou ${res.totalFotosAnalisadas || 0} foto(s): ${criados} criado(s), ${atualizados} atualizado(s).`,
          type: "ok"
        });
      };

      if (conflitos) {
        openConfirmModal({
          title: "Atualizar descrições com a IA?",
          msg: "Alguns ambientes já possuem texto preenchido. Deseja substituir as descrições existentes pelo texto gerado a partir das fotos (todos os valores em R$ serão mantidos)?",
          onOk: () => aplicarIa(true)
        });
      } else {
        aplicarIa(true);
      }
    } catch (err) {
      emit("toast", { msg: "Erro ao chamar IA: " + err.message, type: "err" });
    } finally {
      if (btnIa) {
        btnIa.disabled = false;
        btnIa.innerHTML = oldHtml;
      }
    }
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
  document.getElementById("orc-btn-tabela")?.addEventListener("click", () => openTabelaPrecosModal());
  wireOrcModeAndHistButtons(root);
}

function wireOrcModeAndHistButtons(root) {
  root.querySelectorAll("[data-orc-view]").forEach(btn => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.orcView === "custos" ? "custos" : "cliente";
      if (next !== orcSubView) {
        orcSubView = next;
        syncTabUrl("orcamento", orcSubView);
        renderOrcamento();
      }
    });
  });
  root.querySelector("#orc-btn-salvar-rev")?.addEventListener("click", abrirModalSalvarRevisao);
  root.querySelector("#orc-btn-historico")?.addEventListener("click", abrirModalHistoricoOrcamento);
  const btnImpArq = root.querySelector("#orc-btn-importar-arq");
  const fileImpArq = root.querySelector("#orc-file-importar-arq");
  if (btnImpArq && fileImpArq && !btnImpArq.dataset.boundImp) {
    btnImpArq.dataset.boundImp = "1";
    btnImpArq.addEventListener("click", () => fileImpArq.click());
    fileImpArq.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (f) await handleImportarArquivoOrcamento(f, btnImpArq);
    });
  }
}

async function handleImportarArquivoOrcamento(file, btnEl) {
  const oldHtml = btnEl?.innerHTML || "";
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.innerHTML = `${iconSvg("upload")}<span>Lendo arquivo...</span>`;
  }
  try {
    const res = await importarOrcamentoArquivoAPI(file);
    if (!res.ok) {
      emit("toast", { msg: res.error || "Não foi possível ler este arquivo.", type: "err" });
      return;
    }
    const importados = Array.isArray(res.itens) ? res.itens : [];
    if (!importados.length) {
      const av = (res.avisos || []).join(" ") || "Nenhum ambiente foi encontrado neste arquivo.";
      emit("toast", { msg: av, type: "warn" });
      return;
    }

    const orc = state.projeto.orcamento;
    const aplicarImportacao = (modo) => {
      if (modo === "substituir" && (orc.itens || []).length > 0) {
        const nextNum = (orc.historico || []).reduce((mx, h) => Math.max(mx, Number(h.numero) || 0), 0) + 1;
        orc.historico = Array.isArray(orc.historico) ? orc.historico : [];
        orc.historico.unshift({
          id: uid("rev"),
          numero: nextNum,
          dataHora: agoraDataHoraBR(),
          nota: `Backup automático antes de importar ${res.filename || "arquivo"}`,
          total: calcTotalItensOrcamento(),
          margemPadrao: cloneJson(getMargemPadraoOrc()),
          itens: cloneJson(orc.itens || [])
        });
      }

      if (!String(orc.cliente || "").trim() && res.cliente) {
        orc.cliente = res.cliente;
        if (state.projeto.contrato && !String(state.projeto.contrato.nome || "").trim()) {
          state.projeto.contrato.nome = res.cliente;
        }
      }
      if (!String(orc.data || "").trim() && res.data) orc.data = res.data;
      if (res.validadeDias && (!orc.validadeDias || modo === "substituir")) {
        orc.validadeDias = Number(res.validadeDias) || 7;
      }

      const novosItens = importados.map(it => {
        const vNum = round2(parseNumBR(it.valor));
        return {
          id: uid("item"),
          ambiente: it.ambiente || it.titulo || "Ambiente",
          titulo: it.titulo || it.ambiente || "Ambiente",
          descricao: it.descricao || "",
          valor: vNum > 0 ? vNum : "",
          valorMarcenaria: vNum > 0 ? vNum : 0,
          aCotar: vNum <= 0 || !!it.aCotar,
          quantidade: Math.max(1, parseInt(it.quantidade || 1, 10) || 1)
        };
      });

      if (modo === "adicionar") {
        orc.itens = [...(orc.itens || []), ...novosItens];
      } else {
        orc.itens = novosItens;
      }

      syncContratoTotalsFromOrcamento();
      touchProjeto();
      renderOrcamento();
      emit("toast", {
        msg: Number(res.total || 0) > 0
          ? `${novosItens.length} ambiente(s) importado(s) de ${res.filename} (${formatarBRL(res.total)}).`
          : `${novosItens.length} ambiente(s) importado(s) de ${res.filename} (sem valores — prontos para precificar).`,
        type: "ok"
      });
    };

    if (!(orc.itens || []).length) {
      aplicarImportacao("substituir");
      return;
    }

    // Já existem itens: mostra prévia e pergunta se adiciona ou substitui
    const oldModal = document.getElementById("modal-orc-import-prev");
    if (oldModal) oldModal.remove();
    const bd = document.createElement("div");
    bd.id = "modal-orc-import-prev";
    bd.className = "modal-backdrop open";
    bd.innerHTML = `
      <div class="modal-box modal-lg">
        <div class="modal-head-row">
          <div>
            <div class="hero-eyebrow" style="margin-bottom:2px;">IMPORTAÇÃO DE ORÇAMENTO (${escapeHtml((res.origem || "").toUpperCase())})</div>
            <div class="modal-title">${escapeHtml(res.filename)}</div>
          </div>
          <button type="button" class="btn-outline btn-sm" id="imp-prev-close">Fechar</button>
        </div>
        <div class="modal-msg" style="margin:6px 0 10px;">
          Encontramos <b>${importados.length} ambiente(s)</b> ${Number(res.total || 0) > 0 ? `totalizando <b>${formatarBRL(res.total)}</b>` : `(sem valores preenchidos ainda)`}${res.cliente ? ` · Cliente no arquivo: <b>${escapeHtml(res.cliente)}</b>` : ""}.
        </div>
        <div class="orc-import-preview-wrap">
          <table class="orc-rev-items-table">
            <thead><tr><th>Ambiente</th><th>Descrição</th><th class="num">Valor</th></tr></thead>
            <tbody>
              ${importados.map(it => `
                <tr>
                  <td style="white-space:nowrap;"><b>${escapeHtml(it.titulo || it.ambiente || "")}</b></td>
                  <td style="color:var(--text-muted);max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(it.descricao || "—")}</td>
                  <td class="num" style="white-space:nowrap;">${Number(it.valor || 0) > 0 ? `<b>${formatarBRL(it.valor)}</b>` : `<span class="pill-tag pill-warn">Sem valor</span>`}</td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div class="modal-actions" style="margin-top:14px;flex-wrap:wrap;gap:8px;justify-content:space-between;">
          <span style="font-size:11.5px;color:var(--text-muted);">Ao substituir, salvamos automaticamente um backup no Histórico.</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn-outline btn-sm" id="imp-prev-add">Adicionar aos atuais</button>
            <button type="button" class="btn-primary btn-sm" id="imp-prev-replace">Substituir itens atuais</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(bd);
    const close = () => bd.remove();
    bd.addEventListener("click", (e) => { if (e.target === bd) close(); });
    bd.querySelector("#imp-prev-close")?.addEventListener("click", close);
    bd.querySelector("#imp-prev-add")?.addEventListener("click", () => { close(); aplicarImportacao("adicionar"); });
    bd.querySelector("#imp-prev-replace")?.addEventListener("click", () => { close(); aplicarImportacao("substituir"); });
  } catch (err) {
    emit("toast", { msg: "Erro ao importar arquivo: " + (err?.message || err), type: "err" });
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.innerHTML = oldHtml;
    }
  }
}

function formatPctBR(v, dec = 1) {
  return Number(v || 0).toFixed(dec).replace(".", ",");
}

function buildFinalCellSubInfo(res) {
  const p1Str = formatPctBR(res.margem.pct1, 0);
  if (!res.isManual) {
    if (res.mdfBruto !== null && res.folga1xReais !== null && res.valorFinal > 0) {
      return {
        cls: "orc-cell-sub",
        html: res.margem.pct2 > 0
          ? `Auto · Desc. até ${p1Str}%: ${formatPctBR(res.folga1xPct)}%`
          : `Auto (${formatMargemLabel(res.margem.pct1, res.margem.pct2)})`
      };
    }
    return { cls: "orc-cell-sub", html: "Automático" };
  }
  if (res.extraPctSobre1x !== null) {
    const abaixoPadrao = res.folgaPadraoReais < -0.01;
    const eqTxt = `${p1Str}% + ${formatPctBR(res.extraPctSobre1x)}%`;
    const folgaTxt = abaixoPadrao
      ? `Abaixo padrão: ${formatarBRL(res.folgaPadraoReais)}`
      : `Folga padrão: ${formatarBRL(res.folgaPadraoReais)} (${formatPctBR(res.folgaPadraoPct)}%)`;
    return {
      cls: `orc-cell-sub ${abaixoPadrao ? "below" : "manual"}`,
      html: `Manual · <b>${eqTxt}</b><br><span style="font-weight:500;">${folgaTxt} · até ${p1Str}%: ${formatPctBR(res.folga1xPct)}%</span>`
    };
  }
  const diffReais = round2(res.valorFinal - res.valorCalculado);
  const diffPct = res.valorCalculado > 0 ? round2((diffReais / res.valorCalculado) * 100) : 0;
  return {
    cls: `orc-cell-sub ${diffReais < -0.01 ? "below" : "manual"}`,
    html: `Manual · Calc: ${formatarBRL(res.valorCalculado)}${Math.abs(diffReais) > 0.01 ? `<br><span style="font-weight:500;">${diffReais > 0 ? "+" : ""}${formatPctBR(diffPct)}% (${diffReais > 0 ? "+" : ""}${formatarBRL(diffReais)})</span>` : ""}`
  };
}

function buildDescMeterHtml(r) {
  if (!r.temMdfBruto && r.qtdManuais === 0) return "";
  const pctStr = formatPctBR(r.pctBase, 0);
  const eqHtml = r.extraPctSobre1xGeral !== null
    ? `${pctStr}% + ${formatPctBR(r.extraPctSobre1xGeral)}%`
    : "—";
  const padNeg = r.folgaPadraoReais < -0.01;
  const x1Neg = r.folga1xReais !== null && r.folga1xReais < -0.01;
  return `
    <div class="orc-desc-meter" id="oc-desc-meter">
      <div class="orc-desc-item">
        <span>Equivalente no MDF</span>
        <strong id="oc-dm-eq">${eqHtml}</strong>
      </div>
      <div class="orc-desc-item ${padNeg ? "is-neg" : ""}">
        <span>Folga até o padrão (${r.margemLabel})</span>
        <strong id="oc-dm-padrao">${formatarBRL(r.folgaPadraoReais)} (${formatPctBR(r.folgaPadraoPct)}%)</strong>
      </div>
      ${r.folga1xReais !== null ? `
      <div class="orc-desc-item ${x1Neg ? "is-neg" : "is-ok"}">
        <span>Desconto limite até ${pctStr}%</span>
        <strong id="oc-dm-1x">${formatarBRL(r.folga1xReais)} (${formatPctBR(r.folga1xPct)}%)</strong>
      </div>` : ""}
    </div>`;
}

function renderPlanilhaCustos(root, orc, heroHtml, modeBarHtml) {
  const mp = getMargemPadraoOrc();
  const fInfo = calcFatorMargemInfo(mp.pct1, mp.pct2);
  const resumo = calcResumoInternoOrcamento();
  const ledPadrao = getValorLedMetroPadrao();

  const buildRowsHtml = () => {
    if (!(orc.itens || []).length) {
      return `<tr><td colspan="9" class="empty-cell">Nenhum ambiente ainda. Clique em <b>+ Novo Ambiente</b> ou <b>Puxar da Apresentação</b>.</td></tr>`;
    }
    return orc.itens.map((it, idx) => {
      const ac = calcAcessoriosItem(it);
      const acObj = it.acessorios || {};
      const m = getMargemItem(it);
      const hasBruto = it.valorMdfBruto !== undefined && it.valorMdfBruto !== null && String(it.valorMdfBruto).trim() !== "";
      const mdfBrutoStr = hasBruto ? String(it.valorMdfBruto) : "";
      const mdfAtualHint = !hasBruto && parseNumBR(it.valorMarcenaria !== undefined ? it.valorMarcenaria : it.valor) > 0
        ? `atual: ${formatarBRL(parseNumBR(it.valorMarcenaria !== undefined ? it.valorMarcenaria : it.valor))}`
        : "";
      const mdfComM = hasBruto ? calcMdfComMargem(it.valorMdfBruto, m.pct1, m.pct2) : Math.max(0, parseNumBR(it.valorMarcenaria !== undefined ? it.valorMarcenaria : it.valor) - (it.valorMarcenaria !== undefined ? 0 : ac.totalAcessorios));
      const mdf1x = hasBruto ? calcMdfComMargem(it.valorMdfBruto, m.pct1, 0) : null;
      const calcTotal = round2(mdfComM + ac.totalAcessorios);
      const totalCom1x = mdf1x !== null ? round2(mdf1x + ac.totalAcessorios) : null;
      const isManual = it.valorManual !== undefined && it.valorManual !== null && String(it.valorManual).trim() !== "";
      const finalValStr = isManual
        ? String(it.valorManual)
        : ((it.valor === "" || it.valor === null || it.valor === undefined) ? "" : String(it.valor));
      const finalNum = parseNumBR(finalValStr);
      const mdfAlvo = finalNum - ac.totalAcessorios;
      const subInfo = buildFinalCellSubInfo({
        mdfBruto: hasBruto ? parseNumBR(it.valorMdfBruto) : null,
        mdf1x,
        mdfComMargem: mdfComM,
        totalCom1x,
        extraPctSobre1x: (mdf1x !== null && mdf1x > 0 && finalNum > 0) ? round2(((mdfAlvo / mdf1x) - 1) * 100) : null,
        folgaPadraoReais: round2(finalNum - calcTotal),
        folgaPadraoPct: finalNum > 0 ? round2(((finalNum - calcTotal) / finalNum) * 100) : 0,
        folga1xReais: totalCom1x !== null ? round2(finalNum - totalCom1x) : null,
        folga1xPct: (totalCom1x !== null && finalNum > 0) ? round2(((finalNum - totalCom1x) / finalNum) * 100) : null,
        margem: m,
        valorCalculado: calcTotal,
        isManual,
        valorFinal: finalNum
      });
      const selVal = m.herdada ? "padrao" : `${m.pct1}|${m.pct2}`;
      const padLbl = formatMargemLabel(mp.pct1, mp.pct2);
      const extrasArr = Array.isArray(acObj.extras) ? acObj.extras : [];
      const extraSingleStr = extrasArr.length === 1 && extrasArr[0].valor !== "" && extrasArr[0].valor !== null && extrasArr[0].valor !== undefined
        ? String(extrasArr[0].valor)
        : (extrasArr.length === 0 ? "" : String(ac.extrasTotal));

      return `
        <tr data-cidx="${idx}" class="${it.aCotar ? "row-acotar" : ""} ${isManual ? "row-manual" : ""}">
          <td style="min-width:165px;">
            <input type="text" class="orc-c-inp oc-tit" data-idx="${idx}" value="${escapeHtml(it.titulo || it.ambiente || "")}" placeholder="Nome do ambiente">
            <div class="orc-c-amb-actions">
              <button type="button" class="orc-acotar-btn ${it.aCotar ? "active" : ""}" data-idx="${idx}" title="Marcar ambiente com cotação pendente">${it.aCotar ? "● A cotar" : "A cotar"}</button>
              <button type="button" class="btn-danger-outline btn-xs oc-del" data-idx="${idx}" title="Remover ambiente" style="padding:2px 5px;">${iconSvg("trash")}</button>
            </div>
          </td>
          <td style="min-width:118px;">
            <input type="number" step="0.01" min="0" class="orc-c-inp num oc-mdf-bruto" data-idx="${idx}" value="${escapeHtml(mdfBrutoStr)}" placeholder="0,00">
            <div class="orc-cell-sub ${hasBruto ? "ok" : ""}" data-sub="mdf">${hasBruto ? `c/ margem: ${formatarBRL(mdfComM)}` : escapeHtml(mdfAtualHint || "Promob bruto")}</div>
          </td>
          <td style="min-width:122px;">
            <select class="orc-c-sel oc-margem-sel" data-idx="${idx}" title="Margem composta sobre o MDF deste ambiente">
              <option value="padrao" ${selVal === "padrao" ? "selected" : ""}>Padrão (${escapeHtml(padLbl)})</option>
              <option value="12|0" ${selVal === "12|0" ? "selected" : ""}>Só 12%</option>
              <option value="12|10" ${selVal === "12|10" ? "selected" : ""}>12% + 10%</option>
              <option value="12|12" ${selVal === "12|12" ? "selected" : ""}>12% + 12%</option>
              <option value="0|0" ${selVal === "0|0" ? "selected" : ""}>Sem (0%)</option>
            </select>
          </td>
          <td style="min-width:96px;">
            <input type="number" step="0.1" min="0" class="orc-c-inp num oc-led-m" data-idx="${idx}" value="${acObj.ledMetros === "" || acObj.ledMetros === null || acObj.ledMetros === undefined ? "" : escapeHtml(String(acObj.ledMetros))}" placeholder="0,0 m" title="Metros × ${formatarBRL(ac.ledUnit)}/m">
            <div class="orc-cell-sub" data-sub="led">= ${formatarBRL(ac.ledTotal)}</div>
          </td>
          <td style="min-width:138px;">
            <div class="orc-c-inline">
              <input type="number" step="0.01" min="0" class="orc-c-inp num oc-vidro" data-idx="${idx}" value="${acObj.vidroLiquido === "" || acObj.vidroLiquido === null || acObj.vidroLiquido === undefined ? "" : escapeHtml(String(acObj.vidroLiquido))}" placeholder="Líq. R$">
              <button type="button" class="orc-c-mini-btn ${ac.vidroMult === 2 ? "active" : ""} oc-vmult" data-idx="${idx}" title="Alternar ×2 ou ×1 (líquido)">${ac.vidroMult === 2 ? "×2" : "×1"}</button>
              <button type="button" class="orc-c-mini-btn oc-ref" data-idx="${idx}" data-cat="vidro" title="Base de Preços">${iconSvg("search")}</button>
            </div>
            <div class="orc-cell-sub" data-sub="vidro">= ${formatarBRL(ac.vidroTotal)}</div>
          </td>
          <td style="min-width:116px;">
            <div class="orc-c-inline">
              <input type="number" step="0.01" min="0" class="orc-c-inp num oc-metalon" data-idx="${idx}" value="${acObj.metalonValor === "" || acObj.metalonValor === null || acObj.metalonValor === undefined ? "" : escapeHtml(String(acObj.metalonValor))}" placeholder="0,00">
              <button type="button" class="orc-c-mini-btn oc-ref" data-idx="${idx}" data-cat="metalon" title="Base de Preços">${iconSvg("search")}</button>
            </div>
            <div class="orc-cell-sub" data-sub="metalon">${ac.metalonTotal > 0 ? `= ${formatarBRL(ac.metalonTotal)}` : "—"}</div>
          </td>
          <td style="min-width:104px;">
            <input type="number" step="0.01" min="0" class="orc-c-inp num oc-extra" data-idx="${idx}" value="${escapeHtml(extraSingleStr)}" placeholder="0,00" ${extrasArr.length > 1 ? 'readonly title="Múltiplos extras cadastrados — edite no modo Orçamento do Cliente"' : ""}>
            <div class="orc-cell-sub" data-sub="extra">${extrasArr.length > 1 ? `${extrasArr.length} itens` : (ac.extrasTotal > 0 ? `= ${formatarBRL(ac.extrasTotal)}` : "—")}</div>
          </td>
          <td style="min-width:168px;">
            <div class="orc-c-inline">
              <input type="number" step="0.01" min="0" class="orc-c-inp num final oc-final ${isManual ? "manual" : ""}" data-idx="${idx}" value="${escapeHtml(finalValStr)}" placeholder="0,00" title="Digite aqui para colocar um valor manual (chutado)">
              ${isManual ? `<button type="button" class="orc-reset-manual-btn oc-reset-manual" data-idx="${idx}" title="Voltar para o valor calculado (${formatarBRL(calcTotal)})">↺</button>` : ""}
            </div>
            <div class="${subInfo.cls}" data-sub="final">${subInfo.html}</div>
          </td>
        </tr>`;
    }).join("");
  };

  root.innerHTML = `
    <div class="doc-page-container">
      ${heroHtml}
      ${modeBarHtml}

      <div class="doc-card orc-custos-top-card">
        <div class="orc-margem-bar">
          <div class="orc-margem-box">
            <span>1ª Margem:</span>
            <input type="number" min="0" max="100" step="0.5" id="oc-mp-pct1" value="${mp.pct1}" aria-label="Primeira margem">
            <span>%</span>
            <span style="margin-left:2px;">+ 2ª Margem:</span>
            <input type="number" min="0" max="100" step="0.5" id="oc-mp-pct2" value="${mp.pct2}" aria-label="Segunda margem">
            <span>%</span>
            <span class="orc-margem-factor" id="oc-mp-factor">= ×${fInfo.fatorStr} (+${fInfo.pctTotalStr}%)</span>
            <button type="button" class="btn-outline btn-xs" id="oc-btn-print-custos" style="margin-left:6px;" title="Gerar PDF interno da Planilha de Custos (não envia ao cliente)">${iconSvg("pdf")}<span>Imprimir Custos (PDF)</span></button>
          </div>
          <div class="orc-margem-presets">
            <button type="button" class="orc-margem-preset ${mp.pct1 === 12 && mp.pct2 === 0 ? "active" : ""}" data-p1="12" data-p2="0">Só 12%</button>
            <button type="button" class="orc-margem-preset ${mp.pct1 === 12 && mp.pct2 === 10 ? "active" : ""}" data-p1="12" data-p2="10">12% + 10%</button>
            <button type="button" class="orc-margem-preset ${mp.pct1 === 12 && mp.pct2 === 12 ? "active" : ""}" data-p1="12" data-p2="12">12% + 12%</button>
          </div>
        </div>
        <div style="font-size:12px;color:var(--text-muted);margin-top:-6px;">LED padrão: <b>${formatarBRL(ledPadrao)}/m</b> · Juros sobre juros aplicado <b>somente no MDF</b> (nunca nos complementos).</div>

        <div class="gestao-kpis">
          <div class="kpi-card">
            <div class="kpi-label">MDF Bruto (Promob)</div>
            <div class="kpi-value" id="oc-kpi-bruto">${formatarBRL(resumo.totalMdfBruto)}</div>
            <div class="kpi-sub">Soma base antes da margem</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">MDF com Margem</div>
            <div class="kpi-value" id="oc-kpi-margem">${formatarBRL(resumo.totalMdfComMargem)}</div>
            <div class="kpi-sub">Acréscimo: <span id="oc-kpi-acresc">${formatarBRL(resumo.totalMdfComMargem - resumo.totalMdfBruto)}</span></div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Complementos</div>
            <div class="kpi-value" id="oc-kpi-comp">${formatarBRL(resumo.totalAcessorios)}</div>
            <div class="kpi-sub" id="oc-kpi-comp-sub">LED ${formatarBRL(resumo.totalLed)} · Vid. ${formatarBRL(resumo.totalVidro)} · Met. ${formatarBRL(resumo.totalMetalon)}</div>
          </div>
          <div class="kpi-card kpi-highlight">
            <div class="kpi-label">Total Final p/ Cliente</div>
            <div class="kpi-value" id="oc-kpi-final">${formatarBRL(resumo.totalGeral)}</div>
            <div class="kpi-sub" id="oc-kpi-final-sub">${resumo.qtdManuais > 0 ? `${resumo.qtdManuais} manual(is) (diff ${resumo.totalManualDiff >= 0 ? "+" : ""}${formatarBRL(resumo.totalManualDiff)})` : "Sincronizado c/ Orçamento e Contrato"}</div>
          </div>
        </div>

        ${buildDescMeterHtml(resumo)}
        ${resumo.qtdACotar > 0 ? `<div class="doc-alert warn" id="oc-acotar-alert">Há <b>${resumo.qtdACotar} ambiente(s)</b> marcado(s) como <b>A cotar</b> (aguardando vidro/metalon/extra).</div>` : ""}
      </div>

      <div class="doc-card">
        <div class="doc-card-head" style="flex-wrap:wrap;gap:8px;">
          <span>Planilha de Custos — Uso Interno <span class="pill-tag" style="margin-left:6px;text-transform:none;">${iconSvg("lock")} Não sai no PDF, Excel ou Contrato</span></span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn-outline btn-xs" id="oc-btn-base">${iconSvg("search")}<span>Base de Preços</span></button>
            <button type="button" class="btn-primary btn-xs" id="oc-btn-add">${iconSvg("plus")}<span>Novo Ambiente</span></button>
          </div>
        </div>
        <div class="table-scroll">
          <table class="orc-custos-table">
            <thead>
              <tr>
                <th>Ambiente</th>
                <th class="num">MDF Promob</th>
                <th>Margem</th>
                <th class="num">LED (m)</th>
                <th class="num">Vidro (líq.)</th>
                <th class="num">Metalon</th>
                <th class="num">Extras</th>
                <th class="num">Final p/ Cliente</th>
              </tr>
            </thead>
            <tbody id="oc-tbody">${buildRowsHtml()}</tbody>
            <tfoot>
              <tr>
                <td>TOTAL (${orc.itens.length})</td>
                <td class="num" id="oc-tot-bruto">${formatarBRL(resumo.totalMdfBruto)}</td>
                <td></td>
                <td class="num" id="oc-tot-led">${formatarBRL(resumo.totalLed)}</td>
                <td class="num" id="oc-tot-vidro">${formatarBRL(resumo.totalVidro)}</td>
                <td class="num" id="oc-tot-metalon">${formatarBRL(resumo.totalMetalon)}</td>
                <td class="num" id="oc-tot-extras">${formatarBRL(resumo.totalExtras)}</td>
                <td class="num" id="oc-tot-final">${formatarBRL(resumo.totalGeral)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>`;

  const syncCustosFooterAndKpis = () => {
    const r = calcResumoInternoOrcamento();
    const setT = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    setT("oc-kpi-bruto", formatarBRL(r.totalMdfBruto));
    setT("oc-kpi-margem", formatarBRL(r.totalMdfComMargem));
    setT("oc-kpi-acresc", formatarBRL(r.totalMdfComMargem - r.totalMdfBruto));
    setT("oc-kpi-comp", formatarBRL(r.totalAcessorios));
    setT("oc-kpi-comp-sub", `LED ${formatarBRL(r.totalLed)} · Vid. ${formatarBRL(r.totalVidro)} · Met. ${formatarBRL(r.totalMetalon)}`);
    setT("oc-kpi-final", formatarBRL(r.totalGeral));
    setT("oc-kpi-final-sub", r.qtdManuais > 0
      ? `${r.qtdManuais} manual(is) (diff ${r.totalManualDiff >= 0 ? "+" : ""}${formatarBRL(r.totalManualDiff)})`
      : "Sincronizado c/ Orçamento e Contrato");
    setT("oc-tot-bruto", formatarBRL(r.totalMdfBruto));
    setT("oc-tot-led", formatarBRL(r.totalLed));
    setT("oc-tot-vidro", formatarBRL(r.totalVidro));
    setT("oc-tot-metalon", formatarBRL(r.totalMetalon));
    setT("oc-tot-extras", formatarBRL(r.totalExtras));
    setT("oc-tot-final", formatarBRL(r.totalGeral));
    const meterWrap = document.getElementById("oc-desc-meter");
    const newMeterHtml = buildDescMeterHtml(r);
    if (meterWrap && newMeterHtml) {
      meterWrap.outerHTML = newMeterHtml;
    } else if (!meterWrap && newMeterHtml) {
      const topCard = root.querySelector(".orc-custos-top-card");
      if (topCard) {
        const tmp = document.createElement("div");
        tmp.innerHTML = newMeterHtml;
        topCard.appendChild(tmp.firstElementChild);
      }
    }
    syncContratoTotalsFromOrcamento();
    touchProjeto();
  };

  const syncRowDom = (i, updateFinalInput = true) => {
    const it = orc.itens[i];
    const tr = root.querySelector(`tr[data-cidx="${i}"]`);
    if (!it || !tr) return;
    const res = recalcularValorItem(it);
    const hasBruto = res.mdfBruto !== null;
    const subMdf = tr.querySelector('[data-sub="mdf"]');
    if (subMdf) {
      subMdf.textContent = hasBruto ? `c/ margem: ${formatarBRL(res.mdfComMargem)}` : "Promob bruto";
      subMdf.className = `orc-cell-sub ${hasBruto ? "ok" : ""}`;
    }
    const subLed = tr.querySelector('[data-sub="led"]');
    if (subLed) subLed.textContent = `= ${formatarBRL(res.ledTotal)}`;
    const subVid = tr.querySelector('[data-sub="vidro"]');
    if (subVid) subVid.textContent = `= ${formatarBRL(res.vidroTotal)}`;
    const subMet = tr.querySelector('[data-sub="metalon"]');
    if (subMet) subMet.textContent = res.metalonTotal > 0 ? `= ${formatarBRL(res.metalonTotal)}` : "—";
    const subExt = tr.querySelector('[data-sub="extra"]');
    const exLen = (it.acessorios?.extras || []).length;
    if (subExt) subExt.textContent = exLen > 1 ? `${exLen} itens` : (res.extrasTotal > 0 ? `= ${formatarBRL(res.extrasTotal)}` : "—");
    const finInp = tr.querySelector(".oc-final");
    if (finInp) {
      if (updateFinalInput) {
        finInp.value = (it.valor === "" || it.valor === null || it.valor === undefined) ? "" : String(it.valor);
      }
      finInp.classList.toggle("manual", res.isManual);
    }
    tr.classList.toggle("row-manual", res.isManual);
    const subFin = tr.querySelector('[data-sub="final"]');
    if (subFin) {
      const si = buildFinalCellSubInfo(res);
      subFin.innerHTML = si.html;
      subFin.className = si.cls;
    }
    syncCustosFooterAndKpis();
  };

  wireOrcModeAndHistButtons(root);
  root.querySelector("#orc-btn-pdf")?.addEventListener("click", () => executarGeracaoDocumento("orcamento", "pdf"));
  root.querySelector("#orc-btn-xlsx")?.addEventListener("click", () => executarGeracaoDocumento("orcamento", "xlsx"));
  root.querySelector("#oc-btn-print-custos")?.addEventListener("click", () => executarGeracaoDocumento("orcamento", "custos_pdf"));
  root.querySelector("#orc-btn-tabela")?.addEventListener("click", () => openTabelaPrecosModal());
  root.querySelector("#oc-btn-base")?.addEventListener("click", () => openTabelaPrecosModal());
  root.querySelector("#orc-btn-puxar-ap")?.addEventListener("click", () => {
    const res = puxarAmbientesDaApresentacao(false);
    touchProjeto();
    renderOrcamento();
    emit("toast", { msg: res.adicionados > 0 ? `${res.adicionados} ambiente(s) puxado(s)!` : "Todos os ambientes já estão na planilha.", type: res.totalUnicos ? "ok" : "warn" });
  });
  root.querySelector("#orc-btn-puxar")?.addEventListener("click", () => {
    puxarAmbientesDasPranchas(false);
    touchProjeto();
    renderOrcamento();
    emit("toast", { msg: "Ambientes das pranchas sincronizados.", type: "ok" });
  });
  root.querySelector("#orc-btn-ia")?.addEventListener("click", () => {
    orcSubView = "cliente";
    syncTabUrl("orcamento", "cliente");
    renderOrcamento();
    document.getElementById("orc-btn-ia")?.click();
  });
  root.querySelector("#oc-btn-add")?.addEventListener("click", () => {
    orc.itens.push({ id: uid("item"), ambiente: "Novo Ambiente", titulo: "Novo Ambiente", descricao: "", valor: "", valorMdfBruto: "", valorMarcenaria: "", quantidade: 1 });
    touchProjeto();
    renderOrcamento();
    const lastInp = root.querySelector(`tr[data-cidx="${orc.itens.length - 1}"] .oc-tit`);
    lastInp?.focus();
    lastInp?.select();
  });

  // Margem padrão global (1ª + 2ª margem independentes)
  const onMargemPadraoChange = () => {
    const p1 = Math.max(0, parseNumBR(root.querySelector("#oc-mp-pct1")?.value));
    const p2 = Math.max(0, parseNumBR(root.querySelector("#oc-mp-pct2")?.value));
    orc.margemPadrao = { pct1: p1, pct2: p2 };
    const fi = calcFatorMargemInfo(p1, p2);
    const fEl = document.getElementById("oc-mp-factor");
    if (fEl) fEl.textContent = `= ×${fi.fatorStr} (+${fi.pctTotalStr}%)`;
    root.querySelectorAll(".orc-margem-preset").forEach(b => {
      b.classList.toggle("active", Number(b.dataset.p1) === p1 && Number(b.dataset.p2) === p2);
    });
    const newPadLbl = formatMargemLabel(p1, p2);
    orc.itens.forEach((it, idx) => {
      if (it.valorMdfBruto !== undefined && String(it.valorMdfBruto).trim() !== "") {
        syncRowDom(idx, true);
      }
      const sel = root.querySelector(`.oc-margem-sel[data-idx="${idx}"]`);
      if (sel && sel.options[0]) sel.options[0].textContent = `Padrão (${newPadLbl})`;
    });
    syncCustosFooterAndKpis();
  };
  root.querySelector("#oc-mp-pct1")?.addEventListener("input", onMargemPadraoChange);
  root.querySelector("#oc-mp-pct2")?.addEventListener("input", onMargemPadraoChange);
  root.querySelectorAll(".orc-margem-preset").forEach(btn => btn.addEventListener("click", () => {
    const inp1 = root.querySelector("#oc-mp-pct1");
    const inp2 = root.querySelector("#oc-mp-pct2");
    if (inp1) inp1.value = String(btn.dataset.p1);
    if (inp2) inp2.value = String(btn.dataset.p2);
    onMargemPadraoChange();
  }));

  // Inputs por linha
  root.querySelectorAll(".oc-tit").forEach(el => el.addEventListener("input", () => {
    const i = Number(el.dataset.idx);
    orc.itens[i].titulo = el.value;
    orc.itens[i].ambiente = el.value;
    touchProjeto();
  }));
  root.querySelectorAll(".orc-acotar-btn").forEach(btn => btn.addEventListener("click", () => {
    const i = Number(btn.dataset.idx);
    orc.itens[i].aCotar = !orc.itens[i].aCotar;
    touchProjeto();
    renderOrcamento();
  }));
  root.querySelectorAll(".oc-del").forEach(btn => btn.addEventListener("click", () => {
    const i = Number(btn.dataset.idx);
    orc.itens.splice(i, 1);
    syncContratoTotalsFromOrcamento();
    touchProjeto();
    renderOrcamento();
  }));
  root.querySelectorAll(".oc-mdf-bruto").forEach(el => el.addEventListener("input", () => {
    const i = Number(el.dataset.idx);
    const it = orc.itens[i];
    ensureAcessoriosObj(it);
    it.valorMdfBruto = el.value === "" ? "" : parseFloat(el.value);
    if (el.value === "") it.valorMarcenaria = "";
    syncRowDom(i, true);
  }));
  root.querySelectorAll(".oc-margem-sel").forEach(sel => sel.addEventListener("change", () => {
    const i = Number(sel.dataset.idx);
    const it = orc.itens[i];
    delete it.margemEtapas;
    delete it.margemPct;
    if (sel.value === "padrao") {
      delete it.margemPct1;
      delete it.margemPct2;
    } else {
      const [p1, p2] = sel.value.split("|").map(Number);
      it.margemPct1 = Number.isFinite(p1) ? p1 : 12;
      it.margemPct2 = Number.isFinite(p2) ? p2 : 0;
    }
    syncRowDom(i, true);
  }));
  root.querySelectorAll(".oc-led-m").forEach(el => el.addEventListener("input", () => {
    const i = Number(el.dataset.idx);
    const ac = ensureAcessoriosObj(orc.itens[i]);
    ac.ledMetros = el.value === "" ? "" : parseFloat(el.value);
    syncRowDom(i, true);
  }));
  root.querySelectorAll(".oc-vidro").forEach(el => el.addEventListener("input", () => {
    const i = Number(el.dataset.idx);
    const ac = ensureAcessoriosObj(orc.itens[i]);
    ac.vidroLiquido = el.value === "" ? "" : parseFloat(el.value);
    syncRowDom(i, true);
  }));
  root.querySelectorAll(".oc-vmult").forEach(btn => btn.addEventListener("click", () => {
    const i = Number(btn.dataset.idx);
    const ac = ensureAcessoriosObj(orc.itens[i]);
    ac.vidroMult = ac.vidroMult === 2 ? 1 : 2;
    btn.textContent = ac.vidroMult === 2 ? "×2" : "×1";
    btn.classList.toggle("active", ac.vidroMult === 2);
    syncRowDom(i, true);
  }));
  root.querySelectorAll(".oc-metalon").forEach(el => el.addEventListener("input", () => {
    const i = Number(el.dataset.idx);
    const ac = ensureAcessoriosObj(orc.itens[i]);
    ac.metalonValor = el.value === "" ? "" : parseFloat(el.value);
    syncRowDom(i, true);
  }));
  root.querySelectorAll(".oc-extra").forEach(el => el.addEventListener("input", () => {
    const i = Number(el.dataset.idx);
    const ac = ensureAcessoriosObj(orc.itens[i]);
    if (ac.extras.length > 1) return;
    if (el.value === "") {
      ac.extras = [];
    } else if (ac.extras.length === 1) {
      ac.extras[0].valor = parseFloat(el.value);
    } else {
      ac.extras = [{ id: uid("ext"), nome: "Extra", valor: parseFloat(el.value) }];
    }
    syncRowDom(i, true);
  }));
  root.querySelectorAll(".oc-ref").forEach(btn => btn.addEventListener("click", () => {
    openTabelaPrecosModal({ itemIdx: Number(btn.dataset.idx), categoria: btn.dataset.cat || "todas" });
  }));
  root.querySelectorAll(".oc-final").forEach(el => el.addEventListener("input", () => {
    const i = Number(el.dataset.idx);
    const it = orc.itens[i];
    if (el.value === "") {
      delete it.valorManual;
      syncRowDom(i, false);
    } else {
      const wasManual = it.valorManual !== undefined && it.valorManual !== null && String(it.valorManual).trim() !== "";
      it.valorManual = parseFloat(el.value);
      syncRowDom(i, false);
      if (!wasManual) {
        // Renderiza o botão ↺ ao entrar em modo Manual preservando foco no input
        const caretVal = el.value;
        renderOrcamento();
        const nEl = document.querySelector(`tr[data-cidx="${i}"] .oc-final`);
        if (nEl) { nEl.focus(); nEl.value = caretVal; }
      }
    }
  }));
  root.querySelectorAll(".oc-final").forEach(el => el.addEventListener("blur", () => {
    if (el.value === "") return;
    const i = Number(el.dataset.idx);
    const it = orc.itens[i];
    const num = parseFloat(el.value);
    if (!Number.isFinite(num) || num <= 0) return;
    const arr = arredondarRealInteiro(num);
    if (arr === num) return;
    el.value = String(arr);
    it.valorManual = arr;
    it.valor = arr;
    syncRowDom(i, true);
  }));
  root.querySelectorAll(".oc-reset-manual").forEach(btn => btn.addEventListener("click", () => {
    const i = Number(btn.dataset.idx);
    const it = orc.itens[i];
    delete it.valorManual;
    recalcularValorItem(it);
    syncContratoTotalsFromOrcamento();
    touchProjeto();
    renderOrcamento();
    emit("toast", { msg: "Voltou para o valor calculado automático.", type: "ok" });
  }));
}

function abrirModalSalvarRevisao() {
  const orc = state.projeto.orcamento;
  const proxNum = (orc.historico || []).reduce((mx, h) => Math.max(mx, Number(h.numero) || 0), 0) + 1;
  const totalAtual = calcTotalItensOrcamento();
  const old = document.getElementById("modal-orc-salvar-rev");
  if (old) old.remove();

  const bd = document.createElement("div");
  bd.id = "modal-orc-salvar-rev";
  bd.className = "modal-backdrop open";
  bd.innerHTML = `
    <div class="modal-box">
      <div class="modal-title">Salvar Revisão do Orçamento</div>
      <div class="modal-msg" style="margin-bottom:10px;">
        Salva uma cópia completa de todos os <b>${orc.itens.length} ambiente(s)</b> (total <b>${formatarBRL(totalAtual)}</b>) para você comparar ou voltar atrás depois.
      </div>
      <label class="fld">
        <span>Motivo / Observação da revisão</span>
        <input type="text" id="rev-nota-inp" value="Revisão ${proxNum} — ${hojeDDMMYYYY()}" placeholder="Ex.: Cliente pediu tirar metalon da cristaleira">
      </label>
      <div class="modal-actions" style="margin-top:14px;">
        <button type="button" class="btn-outline btn-sm" id="rev-btn-cancel">Cancelar</button>
        <button type="button" class="btn-primary btn-sm" id="rev-btn-save">Salvar Revisão ${proxNum}</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  const inp = bd.querySelector("#rev-nota-inp");
  inp?.focus();
  inp?.select();

  const close = () => bd.remove();
  bd.addEventListener("click", (e) => { if (e.target === bd) close(); });
  bd.querySelector("#rev-btn-cancel")?.addEventListener("click", close);
  bd.querySelector("#rev-btn-save")?.addEventListener("click", () => {
    const nota = String(inp?.value || "").trim() || `Revisão ${proxNum}`;
    orc.historico = Array.isArray(orc.historico) ? orc.historico : [];
    orc.historico.unshift({
      id: uid("rev"),
      numero: proxNum,
      dataHora: agoraDataHoraBR(),
      nota,
      total: totalAtual,
      margemPadrao: cloneJson(getMargemPadraoOrc()),
      itens: cloneJson(orc.itens || [])
    });
    touchProjeto();
    close();
    renderOrcamento();
    emit("toast", { msg: `Revisão ${proxNum} salva no histórico (${formatarBRL(totalAtual)}).`, type: "ok" });
  });
}

function abrirModalHistoricoOrcamento() {
  const orc = state.projeto.orcamento;
  const old = document.getElementById("modal-orc-historico");
  if (old) old.remove();
  const expandedRev = new Set();

  const bd = document.createElement("div");
  bd.id = "modal-orc-historico";
  bd.className = "modal-backdrop open";

  const renderHist = () => {
    const list = Array.isArray(orc.historico) ? orc.historico : [];
    const cardsHtml = list.length
      ? list.map((rev, idx) => {
          const prev = list[idx + 1]; // anterior cronologicamente
          const diff = prev ? round2(Number(rev.total || 0) - Number(prev.total || 0)) : null;
          const diffBadge = diff === null
            ? `<span class="pill-tag">Inicial</span>`
            : (Math.abs(diff) < 0.01
              ? `<span class="pill-tag">Igual</span>`
              : `<span class="pill-tag ${diff > 0 ? "orc-rev-diff-up" : "orc-rev-diff-down"}">${diff > 0 ? "+" : ""}${formatarBRL(diff)}</span>`);
          const isOpen = expandedRev.has(rev.id);
          const itemsHtml = isOpen ? `
            <table class="orc-rev-items-table">
              <thead><tr><th>Ambiente</th><th class="num">MDF</th><th class="num">Compl.</th><th class="num">Final</th></tr></thead>
              <tbody>
                ${(rev.itens || []).map(it => {
                  const ac = calcAcessoriosItem(it);
                  const mdfShow = it.valorMdfBruto !== undefined && String(it.valorMdfBruto).trim() !== ""
                    ? formatarBRL(parseNumBR(it.valorMdfBruto))
                    : (it.valorMarcenaria !== undefined ? formatarBRL(parseNumBR(it.valorMarcenaria)) : "—");
                  return `<tr><td>${escapeHtml(it.titulo || it.ambiente || "")}</td><td class="num">${mdfShow}</td><td class="num">${ac.totalAcessorios > 0 ? formatarBRL(ac.totalAcessorios) : "—"}</td><td class="num"><b>${formatarBRL(parseNumBR(it.valor))}</b></td></tr>`;
                }).join("")}
              </tbody>
            </table>` : "";
          return `
            <div class="orc-rev-card">
              <div class="orc-rev-head">
                <div>
                  <strong>Rev. ${escapeHtml(String(rev.numero || list.length - idx))}</strong>
                  <span class="pill-tag ${rev.auto ? "orc-rev-auto-pill" : ""}" style="margin-left:5px;">${rev.auto ? "Auto" : "Manual"}</span>
                  <span style="color:var(--text-muted);font-size:12px;margin-left:6px;">${escapeHtml(rev.dataHora || "")}</span>
                  <div style="font-size:12.5px;color:var(--text);margin-top:2px;">${escapeHtml(rev.nota || "")}</div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  ${diffBadge}
                  <strong style="font-size:15px;">${formatarBRL(rev.total)}</strong>
                </div>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn-outline btn-xs rev-toggle-btn" data-id="${escapeHtml(rev.id)}">${isOpen ? "Ocultar itens" : `Ver itens (${(rev.itens || []).length})`}</button>
                <button type="button" class="btn-primary btn-xs rev-restore-btn" data-idx="${idx}">Restaurar esta versão</button>
                <button type="button" class="btn-danger-outline btn-xs rev-del-btn" data-idx="${idx}" title="Excluir revisão">${iconSvg("trash")}</button>
              </div>
              ${itemsHtml}
            </div>`;
        }).join("")
      : `<div class="empty-state">${iconSvg("history")}<span>Nenhuma revisão salva ainda. Clique em <b>Salvar Revisão</b> para guardar o orçamento atual antes de fazer alterações.</span></div>`;

    bd.innerHTML = `
      <div class="modal-box modal-xl">
        <div class="modal-head-row">
          <div>
            <div class="hero-eyebrow" style="margin-bottom:2px;">HISTÓRICO DE REVISÕES</div>
            <div class="modal-title">Versões Salvas (${list.length})</div>
          </div>
          <button type="button" class="btn-outline btn-sm" id="hist-close-btn">Fechar</button>
        </div>
        <div class="modal-msg" style="margin:6px 0 12px;">Ao restaurar uma versão antiga, salvamos automaticamente um backup do orçamento atual caso você queira voltar.</div>
        <div class="orc-rev-list">${cardsHtml}</div>
      </div>`;

    bd.querySelector("#hist-close-btn")?.addEventListener("click", () => bd.remove());
    bd.querySelectorAll(".rev-toggle-btn").forEach(b => b.addEventListener("click", () => {
      const id = b.dataset.id;
      if (expandedRev.has(id)) expandedRev.delete(id);
      else expandedRev.add(id);
      renderHist();
    }));
    bd.querySelectorAll(".rev-restore-btn").forEach(b => b.addEventListener("click", () => {
      const rev = orc.historico[Number(b.dataset.idx)];
      if (!rev) return;
      openConfirmModal({
        title: `Restaurar Rev. ${rev.numero}?`,
        msg: `O orçamento atual (${formatarBRL(calcTotalItensOrcamento())}) será salvo como backup automático e substituído pela Rev. ${rev.numero} (${formatarBRL(rev.total)}).`,
        okLabel: "Restaurar",
        onOk: () => {
          const curTotal = calcTotalItensOrcamento();
          if (Math.abs(curTotal - Number(rev.total || 0)) > 0.01) {
            const nextNum = (orc.historico || []).reduce((mx, h) => Math.max(mx, Number(h.numero) || 0), 0) + 1;
            orc.historico.unshift({
              id: uid("rev"),
              numero: nextNum,
              dataHora: agoraDataHoraBR(),
              nota: `Backup automático antes de restaurar Rev. ${rev.numero}`,
              total: curTotal,
              margemPadrao: cloneJson(getMargemPadraoOrc()),
              itens: cloneJson(orc.itens || [])
            });
          }
          orc.itens = cloneJson(rev.itens || []);
          if (rev.margemPadrao) orc.margemPadrao = cloneJson(rev.margemPadrao);
          syncContratoTotalsFromOrcamento();
          touchProjeto();
          bd.remove();
          renderOrcamento();
          emit("toast", { msg: `Rev. ${rev.numero} restaurada com sucesso!`, type: "ok" });
        }
      });
    }));
    bd.querySelectorAll(".rev-del-btn").forEach(b => b.addEventListener("click", () => {
      const idx = Number(b.dataset.idx);
      orc.historico.splice(idx, 1);
      touchProjeto();
      renderHist();
      const cnt = document.getElementById("orc-hist-count");
      if (cnt) cnt.textContent = String(orc.historico.length);
    }));
  };

  bd.addEventListener("click", (e) => { if (e.target === bd) bd.remove(); });
  document.body.appendChild(bd);
  renderHist();
}

function updateOrcPreview() {
  const el = document.getElementById("orc-preview-paper");
  if (!el) return;
  const orc = state.projeto.orcamento;
  const total = calcTotalItensOrcamento();
  const rowsHtml = (orc.itens || []).map(it => {
    const { prefix, body } = splitTituloEDescricao(it);
    const hasNl = body.includes("\n");
    const cellHtml = hasNl
      ? `<b>${escapeHtml(prefix)}</b><br>${escapeHtml(body)}`
      : `<b>${escapeHtml(prefix)}</b> ${escapeHtml(body)}`;
    return `
      <tr>
        <td class="paper-desc-cell">${cellHtml}</td>
        <td class="paper-num" style="width:112px;">${formatarBRL(parseNumBR(it.valor))}</td>
      </tr>`;
  }).join("");
  const obsHtml = (orc.obsItens || [])
    .filter(o => o.ativo !== false && String(o.texto || "").trim())
    .map(o => `<div>- ${escapeHtml(o.texto)}</div>`).join("");

  const fp = orc.formasPagamento;
  let fpHtml = "";
  if (fp?.ativo) {
    const ativas = (fp.opcoes || []).filter(o => o.ativo !== false);
    if (ativas.length) {
      const notaTxt = String(fp.nota || "").trim();
      fpHtml = `
        <table class="paper-table paper-fp-table">
          <tbody>
            <tr><td colspan="2" class="paper-fp-banner">${escapeHtml(fp.titulo || "Formas de pagamentos")}</td></tr>
            ${ativas.map(op => {
              const c = calcularOpcaoFormaPagamento(total, op);
              return `
                <tr>
                  <td class="paper-fp-lbl">${escapeHtml(c.label)}</td>
                  <td class="paper-num paper-bold" style="width:112px;">${formatarBRL(c.valorExibido)}</td>
                </tr>`;
            }).join("")}
            ${notaTxt ? `<tr><td colspan="2" class="paper-fp-banner paper-fp-note">${escapeHtml(notaTxt)}</td></tr>` : ""}
          </tbody>
        </table>`;
    }
  }

  // Mantém os valores calculados ao vivo no card de Formas de Pagamento quando o total muda
  if (fp?.ativo) {
    (fp.opcoes || []).forEach((op, idx) => {
      const elVal = document.querySelector(`.fp-calc-val[data-idx="${idx}"]`);
      const elSub = document.querySelector(`.fp-calc-sub[data-idx="${idx}"]`);
      if (!elVal) return;
      const c = calcularOpcaoFormaPagamento(total, op);
      elVal.textContent = c.isAvista ? `À vista ${formatarBRL(c.valorExibido)}` : `${c.nParc}X de ${formatarBRL(c.valorExibido)}`;
      if (elSub) {
        const parts = [];
        if (c.descEfetivoPct > 0) parts.push(`-${c.descEfetivoPct.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`);
        if (!c.isAvista && c.descEfetivoPct > 0) parts.push(`total ${formatarBRL(c.totalLiquido)}`);
        elSub.textContent = parts.join(" · ");
      }
    });
  }

  el.innerHTML = `
    ${getBannerPreviewHtml(false)}
    <table class="paper-table paper-table-attached">
      <tr>
        <td class="paper-center paper-bold paper-italic" style="width:130px;">${escapeHtml(normalizarDataInput(orc.data))}</td>
        <td class="paper-bold paper-italic">CLIENTE: ${escapeHtml(orc.cliente || "")}</td>
      </tr>
    </table>
    <table class="paper-table paper-table-attached">
      <thead>
        <tr>
          <th class="paper-tint">Ambientes</th>
          <th class="paper-tint" style="width:112px;">TOTAL</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml || `<tr><td colspan="2" class="paper-center">Sem itens lançados</td></tr>`}
        <tr class="paper-tint">
          <td class="paper-bold"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><span class="paper-italic" style="font-weight:400;color:#484A50;">Orçamento válido por ${escapeHtml(String(orc.validadeDias || 7))} dias.</span><span>TOTAL</span></div></td>
          <td class="paper-num paper-bold">${formatarBRL(total)}</td>
        </tr>
      </tbody>
    </table>
    ${fpHtml}
    ${obsHtml ? `<div class="paper-obs-box"><div class="paper-bold" style="margin-bottom:4px;">Observações:</div><div>${obsHtml}</div></div>` : ""}`;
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
    <div class="doc-page-container">
      <section class="page-hero">
        <div class="hero-copy">
          <div class="hero-eyebrow">CONTRATO DE MARCENARIA</div>
          <h1 class="hero-title">Contrato e Pagamento</h1>
          <p class="hero-sub">Dados do contratante, desconto bidirecional com valor por extenso e conferência automática das parcelas.</p>
        </div>
        <div class="hero-actions">
          <button type="button" class="btn-outline btn-sm" id="con-btn-docx">${iconSvg("fileText")}<span>Gerar Word (.docx)</span></button>
          <button type="button" class="btn-primary" id="con-btn-pdf">${iconSvg("fileDown")}<span>Gerar PDF do Contrato</span></button>
        </div>
      </section>

      <div class="doc-columns">
        <div class="doc-form-col">
          <div class="doc-card">
            <div class="doc-card-head">
              <span>Pedido &amp; Dados do Cliente</span>
              <button type="button" class="btn-outline btn-xs" id="con-btn-toggle-whats" title="Cole uma mensagem do WhatsApp para preencher os campos automaticamente">${iconSvg("sparkles")}<span>Colar do WhatsApp</span></button>
            </div>
            <div id="con-whats-box" class="con-whats-box" style="display:none;">
              <div class="con-whats-hint">Cole a mensagem do cliente (nome, CPF, endereço, cidade, CEP, celular, e-mail e até entrada/entrega) e clique em <b>Preencher campos</b>.</div>
              <textarea id="con-whats-input" rows="4" placeholder="Ex.:&#10;Ani Francieli Moya Spiering&#10;CPF 692.092.191-04&#10;Rua Biguatinga n328 condomínio village do cerrado&#10;Rondonópolis MT 78731-619&#10;50.000 de entrada&#10;100.000 na entrega"></textarea>
              <div class="con-whats-actions">
                <button type="button" class="btn-outline btn-xs" id="con-whats-clip">Colar da área de transferência</button>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn-outline btn-xs" id="con-whats-cancel">Fechar</button>
                  <button type="button" class="btn-primary btn-xs" id="con-whats-apply">Preencher campos</button>
                </div>
              </div>
            </div>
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
                <div class="date-auto-row">
                  <input type="text" id="con-data-fech" value="${escapeHtml(con.dataFechamento)}" placeholder="dd/mm/aaaa">
                  <button type="button" class="btn-outline btn-xs btn-date-auto ${con.dataAuto !== false ? "is-active" : ""}" id="con-btn-data-auto" title="${con.dataAuto !== false ? "Data automática de hoje (clique para fixar manualmente)" : "Clique para voltar à data automática de hoje"}">${con.dataAuto !== false ? "Auto" : "Hoje"}</button>
                </div>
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
              <summary style="cursor:pointer;font-size:12.5px;color:var(--text-muted);font-weight:600;">Dados Complementares (Opcional: RG, entrega, vendedor, testemunhas, foro...)</summary>
              <div style="display:flex;flex-direction:column;gap:8px;margin-top:10px;">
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
              <span>Itens do Contrato <span class="pill-tag pill-ok" style="margin-left:6px;text-transform:none;">Sincronizado com Orçamento</span></span>
              <button type="button" class="btn-outline btn-xs" id="con-btn-ir-orc">Editar itens</button>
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
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <input type="number" id="con-pct-entrada" value="50" min="1" max="99" style="width:56px;padding:4px 6px;font-size:12px;">
                <button type="button" class="btn-outline btn-xs" id="con-btn-entrada-entrega">Entrada % + Entrega</button>
                <button type="button" class="btn-outline btn-xs" id="con-btn-add-parc">${iconSvg("plus")}<span>Parcela</span></button>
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
              <label class="fld"><span>Data Assinatura</span>
                <div class="date-auto-row">
                  <input type="text" id="con-data-ass" value="${escapeHtml(con.dataAssinatura)}" placeholder="dd/mm/aaaa">
                  <button type="button" class="btn-outline btn-xs btn-date-auto ${con.dataAuto !== false ? "is-active" : ""}" id="con-btn-data-ass-auto" title="${con.dataAuto !== false ? "Data automática de hoje (clique para fixar manualmente)" : "Clique para voltar à data automática de hoje"}">${con.dataAuto !== false ? "Auto" : "Hoje"}</button>
                </div>
              </label>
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

        <div class="doc-preview-col">
          <div class="doc-preview-card">
            <div class="doc-preview-head">
              <span>Pré-visualização A4</span>
              <span class="pill-tag">Atualização ao vivo</span>
            </div>
            <div class="doc-preview-well">
              <div class="paper-a4" id="con-preview-paper"></div>
            </div>
          </div>
        </div>
      </div>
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
          <button type="button" class="btn-danger-outline btn-xs cp-del" data-idx="${idx}" title="Remover parcela">${iconSvg("trash")}</button>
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
  const syncConDataAutoBtns = () => {
    const isAuto = con.dataAuto !== false;
    ["con-btn-data-auto", "con-btn-data-ass-auto"].forEach(id => {
      const b = document.getElementById(id);
      if (!b) return;
      b.classList.toggle("is-active", isAuto);
      b.textContent = isAuto ? "Auto" : "Hoje";
      b.title = isAuto ? "Data automática de hoje (clique para fixar manualmente)" : "Clique para voltar à data automática de hoje";
    });
  };
  const toggleConDataAuto = (focusId) => {
    if (con.dataAuto === false) {
      con.dataAuto = true;
      const hoje = hojeDDMMYYYY();
      con.dataFechamento = hoje;
      con.dataAssinatura = hoje;
      const i1 = document.getElementById("con-data-fech");
      const i2 = document.getElementById("con-data-ass");
      if (i1) i1.value = hoje;
      if (i2) i2.value = hoje;
      syncConDataAutoBtns();
      updateContratoPreview();
      touchProjeto();
    } else {
      con.dataAuto = false;
      syncConDataAutoBtns();
      document.getElementById(focusId)?.focus();
      touchProjeto();
    }
  };
  bindField("con-pedido", v => { con.pedidoNumero = v; });
  bindField("con-data-fech", v => { con.dataFechamento = v; con.dataAuto = false; syncConDataAutoBtns(); }, maskData);
  document.getElementById("con-btn-data-auto")?.addEventListener("click", () => toggleConDataAuto("con-data-fech"));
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
  bindField("con-data-ass", v => { con.dataAssinatura = v; con.dataAuto = false; syncConDataAutoBtns(); }, maskData);
  document.getElementById("con-btn-data-ass-auto")?.addEventListener("click", () => toggleConDataAuto("con-data-ass"));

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

  // Colar do WhatsApp — preenchimento inteligente de cliente e parcelas
  const whatsBox = document.getElementById("con-whats-box");
  const whatsInp = document.getElementById("con-whats-input");
  const applyParsedWhatsApp = (rawText) => {
    const parsed = parseDadosWhatsAppContrato(rawText);
    const filled = [];
    const setIf = (key, domId, label, targetObj = con) => {
      if (parsed[key]) {
        targetObj[key] = parsed[key];
        const el = document.getElementById(domId);
        if (el) el.value = parsed[key];
        filled.push(label);
      }
    };
    setIf("nome", "con-nome", "Nome");
    setIf("cpf", "con-cpf", "CPF");
    setIf("rg", "ext-rg", "RG", con.extras);
    setIf("endereco", "con-end", "Endereço");
    setIf("cidade", "con-cidade", "Cidade");
    setIf("uf", "con-uf", "UF");
    setIf("cep", "con-cep", "CEP");
    setIf("celular", "con-celular", "Celular");
    setIf("dataNascimento", "con-nasc", "Nascimento");
    setIf("email", "con-email", "E-mail");
    setIf("prazoEntrega", "con-prazo", "Prazo");

    if (parsed.parcelas.length > 0) {
      con.parcelas = parsed.parcelas;
      con.permitirDiferencaPagamento = false;
      const soma = round2(parsed.parcelas.reduce((acc, p) => acc + parseNumBR(p.valor), 0));
      if (soma > 0) {
        const b = calcTotalContratoBruto();
        con.valorFinal = soma;
        con.descontoReais = round2(Math.max(0, b - soma));
        con.descontoPercent = b > 0 ? round2((con.descontoReais / b) * 100) : 0;
        refreshFinanceFields();
      }
      renderParcelas();
      filled.push(`Pagamento (${parsed.parcelas.length} parcela(s) · ${formatarBRL(soma)})`);
    }

    if (!filled.length) {
      emit("toast", { msg: "Não encontrei dados reconhecíveis nesse texto. Confira se colou a mensagem completa.", type: "warn" });
      return;
    }
    updateContratoPreview();
    touchProjeto();
    if (whatsBox) whatsBox.style.display = "none";
    if (whatsInp) whatsInp.value = "";
    emit("toast", { msg: `Preenchido do WhatsApp: ${filled.join(", ")}.`, type: "ok" });
  };

  document.getElementById("con-btn-toggle-whats")?.addEventListener("click", () => {
    if (!whatsBox) return;
    const open = whatsBox.style.display !== "none";
    whatsBox.style.display = open ? "none" : "flex";
    if (!open) whatsInp?.focus();
  });
  document.getElementById("con-whats-cancel")?.addEventListener("click", () => {
    if (whatsBox) whatsBox.style.display = "none";
  });
  document.getElementById("con-whats-apply")?.addEventListener("click", () => {
    applyParsedWhatsApp(whatsInp?.value || "");
  });
  document.getElementById("con-whats-clip")?.addEventListener("click", async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (!txt || !txt.trim()) {
        emit("toast", { msg: "A área de transferência está vazia.", type: "warn" });
        return;
      }
      if (whatsInp) whatsInp.value = txt;
      applyParsedWhatsApp(txt);
    } catch {
      emit("toast", { msg: "Permissão negada para ler a área de transferência — cole com Ctrl+V na caixa acima.", type: "warn" });
      whatsInp?.focus();
    }
  });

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
  if (!state.serverMode && !state.cloudMode) {
    emit("toast", { msg: "Disponível apenas com o servidor ativo.", type: "warn" });
    return;
  }
  const isPdf = formato === "pdf" || formato === "custos_pdf";
  const previewTitle = formato === "custos_pdf"
    ? "Prévia — Planilha de Custos (Interno)"
    : (tipo === "orcamento" ? "Prévia — Orçamento" : "Prévia — Contrato");
  try {
    syncDatasAutomaticasDoc();
    if (tipo === "orcamento" && formato !== "custos_pdf") {
      const fmtLbl = formato === "xlsx" ? "Excel" : "PDF";
      if (salvarRevisaoAutomaticaSeMudou(`Auto (ao gerar ${fmtLbl})`)) {
        touchProjeto();
      }
    }
    if (isPdf) {
      emit("toast", { msg: "Gerando prévia do PDF...", type: "ok" });
    }
    const res = tipo === "orcamento"
      ? await gerarOrcamentoAPI(state.projeto, formato)
      : await gerarContratoAPI(state.projeto, formato);
    if (!res.ok) {
      emit("toast", { msg: res.error || "Falha ao gerar arquivo.", type: "err" });
      return;
    }
    if (res.cloudPreview) {
      await openPdfPreviewModal({
        blob: res.blob,
        filename: res.filename,
        title: previewTitle
      });
      return;
    }
    if (res.cloudDownload) {
      emit("toast", { msg: `${res.filename || "Documento"} baixado.`, type: "ok" });
      return;
    }
    const arqs = res.arquivos || [];
    const first = arqs[0];
    if (isPdf && first?.localPath) {
      const dl = `/api/download-arquivo?path=${encodeURIComponent(first.localPath)}`;
      await openPdfPreviewModal({
        url: dl,
        filename: first.filename || "documento.pdf",
        title: previewTitle,
        localInfo: first
      });
      return;
    }
    if (first?.localPath) {
      const dl = `/api/download-arquivo?path=${encodeURIComponent(first.localPath)}`;
      const a = document.createElement("a");
      a.href = dl;
      a.download = first.filename || "documento";
      a.click();
    }
    const modalTitle = formato === "custos_pdf"
      ? "Planilha de Custos gerada"
      : (tipo === "orcamento" ? "Orçamento gerado" : "Contrato gerado");
    mostrarResultadoDocumentoModal(modalTitle, arqs);
  } catch (err) {
    emit("toast", { msg: "Erro ao gerar documento: " + err.message, type: "err" });
  }
}

export function mostrarResultadoDocumentoModal(titulo, arquivos) {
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

export async function openConfigModal(paneOverride = null) {
  const backdrop = document.getElementById("modal-config");
  if (!backdrop) return;
  if (typeof paneOverride === "string" && paneOverride) {
    cfgPane = paneOverride;
  }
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
  const tabEquipe = document.getElementById("cfg-tab-equipe");
  if (tabEquipe) {
    tabEquipe.style.display = (state.cloudMode && state.cloudMember?.papel === "admin") ? "" : "none";
  }
  if (cfgPane === "equipe" && !(state.cloudMode && state.cloudMember?.papel === "admin")) {
    cfgPane = "empresa";
  }
  document.querySelectorAll(".cfg-tab").forEach(t => t.classList.toggle("active", t.dataset.cfgPane === cfgPane));

  const emp = cfgDraft.empresa || (cfgDraft.empresa = {});
  const conta = cfgDraft.conta || (cfgDraft.conta = {});
  const drive = cfgDraft.drive || (cfgDraft.drive = {});
  const num = cfgDraft.numeracao || (cfgDraft.numeracao = {});
  const orcP = cfgDraft.orcamentoPadrao || (cfgDraft.orcamentoPadrao = {});
  const conP = cfgDraft.contratoPadrao || (cfgDraft.contratoPadrao = {});
  const iaCfg = cfgDraft.ia || (cfgDraft.ia = { provedor: "gemini", modelo: "gemini-2.5-flash", apiKey: "", instrucoesExtras: "" });

  if (cfgPane === "empresa") {
    body.innerHTML = `
      ${state.cloudMode ? `
      <div class="doc-card" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
        <span style="font-size:12.5px;color:var(--text-muted);">Já usa o app no computador? Importe seu <code>config.json</code> local para preencher CNPJ, PIX e Base de Preços de uma vez.</span>
        <label class="btn-outline btn-xs" style="cursor:pointer;">
          Importar config.json
          <input type="file" id="cfg-import-json-file" accept=".json" style="display:none;">
        </label>
      </div>` : ""}
      <div class="doc-card">
        <div class="doc-card-head"><span>Dados da Empresa</span></div>
        <div class="doc-grid-2">
          <label class="fld"><span>Nome Fantasia</span><input type="text" id="cfg-emp-fant" value="${escapeHtml(emp.nomeFantasia || "")}"></label>
          <label class="fld"><span>Razão Social</span><input type="text" id="cfg-emp-raz" value="${escapeHtml(emp.razaoSocial || "")}"></label>
        </div>
        <div class="doc-grid-3">
          <label class="fld"><span>CNPJ</span><input type="text" id="cfg-emp-cnpj" value="${escapeHtml(emp.cnpj || "")}"></label>
          <label class="fld"><span>Telefone</span><input type="text" id="cfg-emp-tel" value="${escapeHtml(emp.telefone || "")}"></label>
          <label class="fld"><span>Instagram (Apresentação)</span><input type="text" id="cfg-emp-insta" value="${escapeHtml(emp.instagram || "")}" placeholder="@suamarcenaria"></label>
        </div>
        <div class="fld">
          <span>Logo Padrão (Carimbo do Detalhamento e base automática)</span>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <input type="text" id="cfg-emp-logo" value="${escapeHtml(emp.logoPadrao || "")}" placeholder="Envie uma imagem PNG/JPG ou informe o caminho..." style="flex:1;min-width:180px;">
            <button type="button" class="btn-outline btn-sm" id="cfg-btn-upload-logo">Enviar logo...</button>
            <input type="file" id="cfg-file-logo" accept="image/png,image/jpeg,image/webp" style="display:none">
          </div>
          <div id="cfg-emp-logo-prev-wrap" style="margin-top:6px;display:${emp.logoPadrao ? "flex" : "none"};align-items:center;gap:8px;">
            <img id="cfg-emp-logo-prev" src="${emp.logoPadrao ? escapeHtml(resolveImgUrl(emp.logoPadrao)) : ""}" alt="Prévia da logo" style="max-height:46px;max-width:160px;object-fit:contain;border-radius:6px;border:1px solid var(--border);background:#4d4d4d;padding:4px;">
            <button type="button" class="btn-outline btn-sm" id="cfg-btn-clear-logo">Remover</button>
          </div>
        </div>
        <div class="fld">
          <span>Logo da Apresentação e Orçamento (opcional — emblema ou horizontal)</span>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <input type="text" id="cfg-emp-logo-ap" value="${escapeHtml(emp.logoApresentacao || "")}" placeholder="Opcional — se ficar vazio, recorta o emblema automaticamente" style="flex:1;min-width:180px;">
            <button type="button" class="btn-outline btn-sm" id="cfg-btn-upload-logo-ap">Enviar logo...</button>
            <input type="file" id="cfg-file-logo-ap" accept="image/png,image/jpeg,image/webp" style="display:none">
          </div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">Opcional: se ficar vazio, o app recorta automaticamente o emblema da logo acima e monta o cabeçalho horizontal da Apresentação e do Orçamento.</div>
          <div id="cfg-emp-logo-ap-prev-wrap" style="margin-top:6px;display:${emp.logoApresentacao ? "flex" : "none"};align-items:center;gap:8px;">
            <img id="cfg-emp-logo-ap-prev" src="${emp.logoApresentacao ? escapeHtml(resolveImgUrl(emp.logoApresentacao)) : ""}" alt="Prévia da logo da apresentação" style="max-height:46px;max-width:180px;object-fit:contain;border-radius:6px;border:1px solid var(--border);background:#4d4d4d;padding:4px;">
            <button type="button" class="btn-outline btn-sm" id="cfg-btn-clear-logo-ap">Remover</button>
          </div>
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
    bind("cfg-emp-insta", emp, "instagram");
    bind("cfg-emp-logo", emp, "logoPadrao");
    document.getElementById("cfg-btn-upload-logo")?.addEventListener("click", () => {
      document.getElementById("cfg-file-logo")?.click();
    });
    document.getElementById("cfg-btn-clear-logo")?.addEventListener("click", () => {
      emp.logoPadrao = "";
      const inp = document.getElementById("cfg-emp-logo");
      if (inp) inp.value = "";
      const wrap = document.getElementById("cfg-emp-logo-prev-wrap");
      if (wrap) wrap.style.display = "none";
      const prev = document.getElementById("cfg-emp-logo-prev");
      if (prev) prev.removeAttribute("src");
    });
    document.getElementById("cfg-file-logo")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      try {
        const asset = await uploadOrInlineAsset(f);
        emp.logoPadrao = asset.src;
        const inp = document.getElementById("cfg-emp-logo");
        if (inp) inp.value = asset.src;
        const wrap = document.getElementById("cfg-emp-logo-prev-wrap");
        const prev = document.getElementById("cfg-emp-logo-prev");
        if (prev) prev.src = resolveImgUrl(asset.src);
        if (wrap) wrap.style.display = "flex";
        emit("toast", { msg: "Logo enviada! Clique em Salvar Configurações para aplicar.", type: "ok" });
      } catch (err) {
        emit("toast", { msg: "Erro ao enviar logo: " + (err?.message || err), type: "err" });
      }
    });
    bind("cfg-emp-logo-ap", emp, "logoApresentacao");
    document.getElementById("cfg-btn-upload-logo-ap")?.addEventListener("click", () => {
      document.getElementById("cfg-file-logo-ap")?.click();
    });
    document.getElementById("cfg-btn-clear-logo-ap")?.addEventListener("click", () => {
      emp.logoApresentacao = "";
      const inp = document.getElementById("cfg-emp-logo-ap");
      if (inp) inp.value = "";
      const wrap = document.getElementById("cfg-emp-logo-ap-prev-wrap");
      if (wrap) wrap.style.display = "none";
      const prev = document.getElementById("cfg-emp-logo-ap-prev");
      if (prev) prev.removeAttribute("src");
    });
    document.getElementById("cfg-file-logo-ap")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      try {
        const asset = await uploadOrInlineAsset(f);
        emp.logoApresentacao = asset.src;
        const inp = document.getElementById("cfg-emp-logo-ap");
        if (inp) inp.value = asset.src;
        const wrap = document.getElementById("cfg-emp-logo-ap-prev-wrap");
        const prev = document.getElementById("cfg-emp-logo-ap-prev");
        if (prev) prev.src = resolveImgUrl(asset.src);
        if (wrap) wrap.style.display = "flex";
        emit("toast", { msg: "Logo da Apresentação/Orçamento enviada! Clique em Salvar Configurações para aplicar.", type: "ok" });
      } catch (err) {
        emit("toast", { msg: "Erro ao enviar logo: " + (err?.message || err), type: "err" });
      }
    });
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
    document.getElementById("cfg-import-json-file")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (parsed && typeof parsed === "object") {
          cfgDraft = parsed;
          renderConfigBody();
          emit("toast", { msg: "config.json carregado! Clique em Salvar Configurações para enviar para a nuvem.", type: "ok" });
        }
      } catch (err) {
        emit("toast", { msg: "Arquivo JSON inválido: " + err.message, type: "err" });
      }
    });
  } else if (cfgPane === "equipe") {
    body.innerHTML = `
      <div class="doc-card">
        <div class="doc-card-head"><span>Convidar Membro da Loja</span></div>
        <div style="font-size:12.5px;color:var(--text-muted);">Adicione o e-mail de um projetista. Quando essa pessoa clicar em <b>Criar Conta</b> com esse mesmo e-mail, ela entra automaticamente na equipe da loja.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;">
          <label class="fld" style="flex:2 1 220px;"><span>E-mail</span><input type="email" id="cfg-eq-email" placeholder="projetista@email.com"></label>
          <label class="fld" style="flex:1 1 130px;"><span>Papel</span>
            <select id="cfg-eq-papel">
              <option value="membro">Membro (Projetista)</option>
              <option value="admin">Administrador</option>
            </select>
          </label>
          <button type="button" class="btn-primary btn-sm" id="cfg-eq-add">+ Liberar E-mail</button>
        </div>
      </div>
      <div class="doc-card">
        <div class="doc-card-head"><span>Convites Pendentes</span></div>
        <div id="cfg-eq-convites" style="font-size:12.5px;color:var(--text-muted);">Carregando...</div>
      </div>
      <div class="doc-card">
        <div class="doc-card-head"><span>Equipe Ativa</span></div>
        <div id="cfg-eq-membros" style="font-size:12.5px;color:var(--text-muted);">Carregando...</div>
      </div>`;

    const refreshEquipe = async () => {
      try {
        const [mems, convs] = await Promise.all([cloudListMembros(), cloudListConvites()]);
        const cEl = document.getElementById("cfg-eq-convites");
        if (cEl) {
          cEl.innerHTML = (convs || []).length
            ? (convs || []).map(c => `
                <div class="tp-row" style="padding:8px 10px;margin-bottom:6px;">
                  <span><b>${escapeHtml(c.email)}</b> <span class="pill-tag">${escapeHtml(c.papel)}</span></span>
                  <button type="button" class="btn-danger-outline btn-xs cfg-eq-rm-conv" data-email="${escapeHtml(c.email)}">Remover</button>
                </div>`).join("")
            : `<span>Nenhum convite pendente.</span>`;
          cEl.querySelectorAll(".cfg-eq-rm-conv").forEach(b => b.addEventListener("click", async () => {
            await cloudRemoverConvite(b.dataset.email);
            refreshEquipe();
          }));
        }
        const mEl = document.getElementById("cfg-eq-membros");
        if (mEl) {
          mEl.innerHTML = (mems || []).map(m => `
            <div class="tp-row" style="padding:8px 10px;margin-bottom:6px;">
              <span><b>${escapeHtml(m.nome || m.email)}</b> (${escapeHtml(m.email)}) <span class="pill-tag ${m.papel === "admin" ? "pill-ok" : ""}">${escapeHtml(m.papel)}</span></span>
              ${m.user_id !== state.cloudUser?.id
                ? `<button type="button" class="btn-danger-outline btn-xs cfg-eq-rm-mem" data-uid="${escapeHtml(m.user_id)}">Remover</button>`
                : `<span class="pill-tag">Você</span>`}
            </div>`).join("");
          mEl.querySelectorAll(".cfg-eq-rm-mem").forEach(b => b.addEventListener("click", async () => {
            await cloudRemoverMembro(b.dataset.uid);
            refreshEquipe();
          }));
        }
      } catch (err) {
        emit("toast", { msg: "Erro ao carregar equipe: " + err.message, type: "err" });
      }
    };
    refreshEquipe();
    document.getElementById("cfg-eq-add")?.addEventListener("click", async () => {
      const email = String(document.getElementById("cfg-eq-email")?.value || "").trim().toLowerCase();
      const papel = document.getElementById("cfg-eq-papel")?.value || "membro";
      if (!email || !email.includes("@")) {
        emit("toast", { msg: "Informe um e-mail válido.", type: "warn" });
        return;
      }
      try {
        await cloudConvidarEmail(email, papel);
        document.getElementById("cfg-eq-email").value = "";
        emit("toast", { msg: `E-mail ${email} liberado!`, type: "ok" });
        refreshEquipe();
      } catch (err) {
        emit("toast", { msg: "Erro ao liberar e-mail: " + err.message, type: "err" });
      }
    });
  } else if (cfgPane === "drive") {
    body.innerHTML = `
      ${state.cloudMode ? `<div class="doc-alert warn">Na versão online (Vercel), os PDFs são baixados direto no seu navegador. A cópia automática para pasta <b>G:\\Meu Drive</b> funciona apenas no modo computador local.</div>` : ""}
      <div class="doc-card">
        <div class="doc-card-head"><span>Cópia Automática no Google Drive Desktop</span></div>
        <label class="fld">
          <span>Pasta Base no Google Drive (ex.: G:\\Meu Drive\\Clientes)</span>
          <input type="text" id="cfg-drv-pasta" value="${escapeHtml(drive.pastaBase || "")}">
        </label>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <span id="cfg-drv-status" class="doc-alert ${cfgDriveMeta.driveExiste ? "ok" : "warn"}" style="flex:1;display:inline-flex;align-items:center;gap:8px;">
            ${cfgDriveMeta.driveExiste ? iconSvg("checkCircle") : iconSvg("warn")}
            <span>${cfgDriveMeta.driveExiste ? "Pasta do Drive encontrada e pronta." : "Pasta ainda não existe neste caminho."}</span>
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
  } else if (cfgPane === "ia") {
    if (!Array.isArray(orcP.modelosAmbiente)) orcP.modelosAmbiente = [];
    body.innerHTML = `
      <div class="doc-card">
        <div class="doc-card-head"><span>IA Olhando as Fotos da Apresentação (Google Gemini)</span></div>
        <div class="doc-alert ok" style="font-size:12.5px;">
          Com uma chave gratuita do Google AI Studio (<b>aistudio.google.com/apikey</b>), o botão <b>Gerar pelas fotos (IA)</b> lê as imagens de cada slide da Apresentação e escreve as descrições seguindo o padrão do seu estúdio.
        </div>
        <div class="doc-grid-3">
          <label class="fld">
            <span>Modelo Gemini</span>
            <select id="cfg-ia-mod">
              <option value="gemini-2.5-flash" ${(iaCfg.modelo || "gemini-2.5-flash") === "gemini-2.5-flash" ? "selected" : ""}>gemini-2.5-flash (Rápido / Econômico)</option>
              <option value="gemini-2.5-pro" ${iaCfg.modelo === "gemini-2.5-pro" ? "selected" : ""}>gemini-2.5-pro (Mais detalhado)</option>
            </select>
          </label>
          <label class="fld" style="grid-column: span 2;">
            <span>Chave da API Gemini</span>
            <div style="display:flex;gap:6px;">
              <input type="password" id="cfg-ia-key" value="${escapeHtml(iaCfg.apiKey || "")}" placeholder="Cole aqui sua chave AIza..." style="flex:1;">
              <button type="button" class="btn-outline btn-sm" id="cfg-ia-test">Testar chave</button>
            </div>
          </label>
        </div>
        <label class="fld">
          <span>Instruções extras para a IA (opcional)</span>
          <textarea id="cfg-ia-extra" style="min-height:54px;" placeholder="Ex.: Sempre citar espessura 18mm nos tamponamentos; diferenciar puxador cava de gola...">${escapeHtml(iaCfg.instrucoesExtras || "")}</textarea>
        </label>
      </div>

      <div class="doc-card">
        <div class="doc-card-head">
          <span>Modelos Offline por Ambiente (${orcP.modelosAmbiente.length})</span>
          <button type="button" class="btn-outline btn-xs" id="cfg-mod-add">${iconSvg("plus")}<span>Novo Modelo</span></button>
        </div>
        <div style="font-size:12px;color:var(--text-muted);">Usados instantaneamente sem internet quando você clica em <b>Puxar da Apresentação</b> no Orçamento.</div>
        <div id="cfg-modelos-list" style="display:flex;flex-direction:column;gap:8px;"></div>
      </div>`;

    document.getElementById("cfg-ia-mod")?.addEventListener("change", e => { iaCfg.modelo = e.target.value; });
    document.getElementById("cfg-ia-key")?.addEventListener("input", e => { iaCfg.apiKey = e.target.value.trim(); });
    document.getElementById("cfg-ia-extra")?.addEventListener("input", e => { iaCfg.instrucoesExtras = e.target.value; });
    document.getElementById("cfg-ia-test")?.addEventListener("click", async () => {
      const btn = document.getElementById("cfg-ia-test");
      if (btn) { btn.disabled = true; btn.textContent = "Testando..."; }
      try {
        const res = await testarIaAPI(iaCfg.apiKey || "", iaCfg.modelo || "gemini-2.5-flash");
        emit("toast", { msg: res.msg || (res.ok ? "Chave válida!" : "Falha no teste."), type: res.ok ? "ok" : "err" });
      } catch (err) {
        emit("toast", { msg: "Erro ao testar chave: " + err.message, type: "err" });
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "Testar chave"; }
      }
    });

    const renderModelos = () => {
      const mBox = document.getElementById("cfg-modelos-list");
      if (!mBox) return;
      mBox.innerHTML = (orcP.modelosAmbiente || []).map((m, i) => `
        <div class="orc-mod-row">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <input type="text" class="cfg-mod-tit" data-i="${i}" value="${escapeHtml(m.titulo || "")}" placeholder="Nome (ex.: Sala / Home)" style="flex:1 1 160px;font-weight:600;">
            <input type="text" class="cfg-mod-kw" data-i="${i}" value="${escapeHtml(m.palavrasChave || "")}" placeholder="Palavras-chave separadas por vírgula" style="flex:2 1 240px;font-size:12px;">
            <button type="button" class="btn-danger-outline btn-xs cfg-mod-del" data-i="${i}" title="Remover modelo">${iconSvg("trash")}</button>
          </div>
          <textarea class="cfg-mod-txt" data-i="${i}" style="min-height:48px;">${escapeHtml(m.texto || "")}</textarea>
        </div>`).join("");
      mBox.querySelectorAll(".cfg-mod-tit").forEach(el => el.addEventListener("input", () => { orcP.modelosAmbiente[Number(el.dataset.i)].titulo = el.value; }));
      mBox.querySelectorAll(".cfg-mod-kw").forEach(el => el.addEventListener("input", () => { orcP.modelosAmbiente[Number(el.dataset.i)].palavrasChave = el.value; }));
      mBox.querySelectorAll(".cfg-mod-txt").forEach(el => el.addEventListener("input", () => { orcP.modelosAmbiente[Number(el.dataset.i)].texto = el.value; }));
      mBox.querySelectorAll(".cfg-mod-del").forEach(el => el.addEventListener("click", () => {
        orcP.modelosAmbiente.splice(Number(el.dataset.i), 1);
        renderModelos();
      }));
    };
    renderModelos();
    document.getElementById("cfg-mod-add")?.addEventListener("click", () => {
      orcP.modelosAmbiente.push({ id: uid("mod"), titulo: "Novo Ambiente", palavrasChave: "", texto: FALLBACK_MODELO_ORC });
      renderModelos();
    });
  } else {
    body.innerHTML = `
      <div class="doc-card">
        <div class="doc-card-head"><span>Padrão de Validade, Acessórios e OBS do Orçamento</span></div>
        <div class="doc-grid-3">
          <label class="fld">
            <span>Validade padrão (dias)</span>
            <input type="number" min="1" id="cfg-orc-val" value="${escapeHtml(String(orcP.validadeDias || 7))}">
          </label>
          <label class="fld">
            <span>LED por metro padrão (R$/m)</span>
            <input type="number" min="0" step="10" id="cfg-orc-led" value="${escapeHtml(String(orcP.valorLedMetro ?? 500))}">
          </label>
          <label class="fld">
            <span>Multiplicador padrão do Vidro</span>
            <select id="cfg-orc-vidro-mult">
              <option value="2" ${Number(orcP.multiplicadorVidroPadrao ?? 2) !== 1 ? "selected" : ""}>×2 (Padrão)</option>
              <option value="1" ${Number(orcP.multiplicadorVidroPadrao ?? 2) === 1 ? "selected" : ""}>×1 (Líquido)</option>
            </select>
          </label>
        </div>
        <div id="cfg-orc-obs" class="doc-check-list"></div>
      </div>
      <div class="doc-card">
        <div class="doc-card-head"><span>Cláusulas Padrão do Contrato (a–r)</span></div>
        <div id="cfg-con-cl" class="doc-check-list"></div>
      </div>`;

    document.getElementById("cfg-orc-val")?.addEventListener("input", e => { orcP.validadeDias = parseInt(e.target.value || "7", 10) || 7; });
    document.getElementById("cfg-orc-led")?.addEventListener("input", e => {
      const v = parseFloat(e.target.value);
      orcP.valorLedMetro = Number.isFinite(v) && v >= 0 ? v : 500;
    });
    document.getElementById("cfg-orc-vidro-mult")?.addEventListener("change", e => {
      orcP.multiplicadorVidroPadrao = Number(e.target.value) === 1 ? 1 : 2;
    });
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
// Base de Preços (Referência Rápida Interna em config.json)
// =============================================================================

const TP_CAT_LABELS = {
  vidro: "Vidro / Espelho",
  metalon: "Metalon",
  extra: "Extras / Serviços"
};

const tpState = {
  targetIdx: null,
  targetCat: null,
  catFilter: "todas",
  query: "",
  editingId: null,
  formOpen: false
};

function getTabelaPrecos() {
  if (!state.config || typeof state.config !== "object") state.config = {};
  if (!Array.isArray(state.config.tabelaPrecos)) state.config.tabelaPrecos = [];
  return state.config.tabelaPrecos;
}

async function persistTabelaPrecos() {
  if (!state.serverMode && !state.cloudMode) return true;
  try {
    const res = await salvarConfigAPI(state.config);
    if (res.ok && res.config) {
      state.config = res.config;
      return true;
    }
    emit("toast", { msg: res.error || "Erro ao salvar Base de Preços.", type: "err" });
  } catch (err) {
    emit("toast", { msg: "Erro ao salvar Base de Preços: " + err.message, type: "err" });
  }
  return false;
}

function compactMedidaBusca(str) {
  return normTextoSemAcento(str)
    .replace(/×/g, "x")
    .replace(/[,\.\s]+/g, "")
    .replace(/(^|x)0+(?=\d)/g, "$1");
}

function matchTabelaItem(item, query) {
  const qRaw = String(query || "").trim();
  if (!qRaw) return true;
  const qNorm = normTextoSemAcento(qRaw);
  const qComp = compactMedidaBusca(qRaw);
  const catLabel = TP_CAT_LABELS[item.categoria] || item.categoria || "";
  const full = `${item.nome || ""} ${item.medida || ""} ${item.obs || ""} ${catLabel}`;
  if (normTextoSemAcento(full).includes(qNorm)) return true;
  if (qComp && compactMedidaBusca(full).includes(qComp)) return true;
  return false;
}

export async function openTabelaPrecosModal(opts = {}) {
  const backdrop = document.getElementById("modal-tabela-precos");
  if (!backdrop) return;
  if (state.serverMode || state.cloudMode) {
    try {
      const res = await carregarConfigAPI();
      if (res.ok && res.config) state.config = res.config;
    } catch { /* ignore */ }
  }
  const hasIdx = opts.itemIdx !== undefined && opts.itemIdx !== null && state.projeto?.orcamento?.itens?.[opts.itemIdx];
  tpState.targetIdx = hasIdx ? Number(opts.itemIdx) : null;
  tpState.targetCat = hasIdx && opts.categoria && opts.categoria !== "todas" ? opts.categoria : null;
  tpState.catFilter = tpState.targetCat || "todas";
  tpState.query = "";
  tpState.editingId = null;
  tpState.formOpen = false;

  const searchInp = document.getElementById("tp-search");
  if (searchInp) searchInp.value = "";
  renderTabelaPrecosModal();
  backdrop.classList.add("open");
  setTimeout(() => searchInp?.focus(), 40);
}

function closeTabelaPrecosModal() {
  document.getElementById("modal-tabela-precos")?.classList.remove("open");
}

function openTpForm(item = null) {
  const box = document.getElementById("tp-form-box");
  if (!box) return;
  tpState.formOpen = true;
  tpState.editingId = item ? item.id : null;
  box.style.display = "flex";
  const tit = document.getElementById("tp-form-title");
  if (tit) tit.textContent = item ? "Editar item de referência" : "Novo item de referência";

  const cat = item?.categoria || (tpState.catFilter !== "todas" ? tpState.catFilter : "vidro");
  const tipoDefault = cat === "vidro" ? "liquido" : "final";
  document.getElementById("tp-f-cat").value = cat;
  document.getElementById("tp-f-nome").value = item?.nome || "";
  document.getElementById("tp-f-medida").value = item?.medida || "";
  document.getElementById("tp-f-valor").value = item?.valor !== undefined && item?.valor !== null ? String(item.valor) : "";
  document.getElementById("tp-f-tipo").value = item?.tipoValor || tipoDefault;
  document.getElementById("tp-f-obs").value = item?.obs || "";
  document.getElementById("tp-f-nome")?.focus();
}

function closeTpForm() {
  tpState.formOpen = false;
  tpState.editingId = null;
  const box = document.getElementById("tp-form-box");
  if (box) box.style.display = "none";
}

function renderTabelaPrecosModal() {
  const lista = getTabelaPrecos();
  const ctxBar = document.getElementById("tp-context-bar");
  const pillsEl = document.getElementById("tp-cat-pills");
  const listEl = document.getElementById("tp-list");
  if (!listEl) return;

  const targetItem = tpState.targetIdx !== null ? state.projeto?.orcamento?.itens?.[tpState.targetIdx] : null;
  if (ctxBar) {
    if (targetItem) {
      const amb = targetItem.titulo || targetItem.ambiente || `Ambiente #${tpState.targetIdx + 1}`;
      const campoTxt = tpState.targetCat ? ` · Campo: <b>${escapeHtml(TP_CAT_LABELS[tpState.targetCat] || tpState.targetCat)}</b>` : "";
      ctxBar.style.display = "flex";
      ctxBar.innerHTML = `
        <span>Inserindo em: <b>${escapeHtml(amb)}</b>${campoTxt}</span>
        <button type="button" class="btn-outline btn-xs" id="tp-btn-all-cats">Ver todas categorias</button>`;
      document.getElementById("tp-btn-all-cats")?.addEventListener("click", () => {
        tpState.catFilter = "todas";
        renderTabelaPrecosModal();
      });
    } else {
      ctxBar.style.display = "none";
      ctxBar.innerHTML = "";
    }
  }

  if (pillsEl) {
    const cats = [
      ["todas", "Todas"],
      ["vidro", "Vidro / Espelho"],
      ["metalon", "Metalon"],
      ["extra", "Extras / Serviços"]
    ];
    pillsEl.innerHTML = cats.map(([k, lbl]) => `
      <button type="button" class="tp-cat-pill ${tpState.catFilter === k ? "active" : ""}" data-cat="${k}">${escapeHtml(lbl)}</button>`).join("");
    pillsEl.querySelectorAll(".tp-cat-pill").forEach(btn => {
      btn.addEventListener("click", () => {
        tpState.catFilter = btn.dataset.cat || "todas";
        renderTabelaPrecosModal();
      });
    });
  }

  const filtrados = lista.filter(it => {
    if (tpState.catFilter !== "todas" && it.categoria !== tpState.catFilter) return false;
    return matchTabelaItem(it, tpState.query);
  });

  if (!filtrados.length) {
    listEl.innerHTML = `<div class="doc-alert warn">Nenhum item encontrado${tpState.query ? ` para "<b>${escapeHtml(tpState.query)}</b>"` : ""}. Clique em <b>+ Novo item</b> para cadastrar uma medida e valor de referência.</div>`;
    return;
  }

  listEl.innerHTML = filtrados.map(it => {
    const catLbl = TP_CAT_LABELS[it.categoria] || it.categoria || "Extra";
    const valNum = Math.max(0, parseNumBR(it.valor));
    const ehLiq = it.tipoValor === "liquido";
    const hintDobro = ehLiq ? `<span class="tp-hint-mult">×2 = ${formatarBRL(round2(valNum * 2))}</span>` : "";
    return `
      <div class="tp-row" data-id="${escapeHtml(it.id)}">
        <div class="tp-row-main">
          <div class="tp-row-top">
            <span class="pill-tag tp-cat-tag tp-cat-${escapeHtml(it.categoria || "extra")}">${escapeHtml(catLbl)}</span>
            <span class="tp-row-name">${escapeHtml(it.nome || "Sem nome")}</span>
            ${it.medida ? `<span class="tp-medida-badge">${escapeHtml(it.medida)}</span>` : ""}
          </div>
          ${(it.obs || it.atualizadoEm) ? `
          <div class="tp-row-meta">
            ${it.obs ? `<span>${escapeHtml(it.obs)}</span>` : ""}
            ${it.atualizadoEm ? `<span>Atualizado em ${escapeHtml(it.atualizadoEm)}</span>` : ""}
          </div>` : ""}
        </div>
        <div class="tp-row-price">
          <div class="tp-price-val">${ehLiq ? "Líq. " : ""}${formatarBRL(valNum)}</div>
          ${hintDobro}
        </div>
        <div class="tp-row-actions">
          ${targetItem ? `
            <input type="number" min="0.5" step="0.5" value="1" class="tp-qty" title="Quantidade">
            <button type="button" class="btn-primary btn-xs tp-use-btn" data-id="${escapeHtml(it.id)}">+ Somar</button>
          ` : ""}
          <button type="button" class="btn-outline btn-xs tp-edit-btn" data-id="${escapeHtml(it.id)}">Editar</button>
          <button type="button" class="btn-danger-outline btn-xs tp-del-btn" data-id="${escapeHtml(it.id)}" title="Excluir da base">${iconSvg("trash")}</button>
        </div>
      </div>`;
  }).join("");

  listEl.querySelectorAll(".tp-use-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const refId = btn.dataset.id;
      const ref = getTabelaPrecos().find(x => x.id === refId);
      const orcIt = tpState.targetIdx !== null ? state.projeto?.orcamento?.itens?.[tpState.targetIdx] : null;
      if (!ref || !orcIt) return;
      const row = btn.closest(".tp-row");
      const qtyRaw = parseNumBR(row?.querySelector(".tp-qty")?.value);
      const qty = qtyRaw > 0 ? qtyRaw : 1;
      const addVal = round2(Math.max(0, parseNumBR(ref.valor)) * qty);
      const ac = ensureAcessoriosObj(orcIt);
      const dest = tpState.targetCat || ref.categoria || "extra";
      if (dest === "vidro") {
        ac.vidroLiquido = round2(Math.max(0, parseNumBR(ac.vidroLiquido)) + addVal);
      } else if (dest === "metalon") {
        ac.metalonValor = round2(Math.max(0, parseNumBR(ac.metalonValor)) + addVal);
      } else {
        const qtyPrefix = qty !== 1 ? `${qty}× ` : "";
        const medSuf = ref.medida && ref.medida !== "Padrão" ? ` (${ref.medida})` : "";
        ac.extras.push({ id: uid("ext"), nome: `${qtyPrefix}${ref.nome || "Extra"}${medSuf}`, valor: addVal });
      }
      recalcularValorItem(orcIt);
      syncContratoTotalsFromOrcamento();
      expandedAcessoriosIds.clear();
      expandedAcessoriosIds.add(orcIt.id);
      closeTabelaPrecosModal();
      renderOrcamento();
      touchProjeto();
      const amb = orcIt.titulo || orcIt.ambiente || "ambiente";
      emit("toast", { msg: `+ ${formatarBRL(addVal)} (${ref.nome}) somado em ${amb}.`, type: "ok" });
    });
  });

  listEl.querySelectorAll(".tp-edit-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const item = getTabelaPrecos().find(x => x.id === btn.dataset.id);
      if (item) openTpForm(item);
    });
  });

  listEl.querySelectorAll(".tp-del-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const arr = getTabelaPrecos();
      const idx = arr.findIndex(x => x.id === btn.dataset.id);
      if (idx < 0) return;
      arr.splice(idx, 1);
      await persistTabelaPrecos();
      renderTabelaPrecosModal();
      emit("toast", { msg: "Item removido da Base de Preços.", type: "ok" });
    });
  });
}

function initTabelaPrecosModal() {
  const backdrop = document.getElementById("modal-tabela-precos");
  if (!backdrop) return;
  document.getElementById("btn-tp-close-x")?.addEventListener("click", closeTabelaPrecosModal);
  document.getElementById("btn-tp-close")?.addEventListener("click", closeTabelaPrecosModal);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeTabelaPrecosModal();
  });
  document.getElementById("tp-search")?.addEventListener("input", (e) => {
    tpState.query = e.target.value;
    renderTabelaPrecosModal();
  });
  document.getElementById("tp-btn-novo")?.addEventListener("click", () => openTpForm(null));
  document.getElementById("tp-f-cancel")?.addEventListener("click", closeTpForm);
  document.getElementById("tp-f-cat")?.addEventListener("change", (e) => {
    const tipoSel = document.getElementById("tp-f-tipo");
    if (tipoSel) tipoSel.value = e.target.value === "vidro" ? "liquido" : "final";
  });
  document.getElementById("tp-f-save")?.addEventListener("click", async () => {
    const nome = String(document.getElementById("tp-f-nome")?.value || "").trim();
    const medida = String(document.getElementById("tp-f-medida")?.value || "").trim();
    const categoria = document.getElementById("tp-f-cat")?.value || "vidro";
    const tipoValor = document.getElementById("tp-f-tipo")?.value || "final";
    const valor = round2(Math.max(0, parseNumBR(document.getElementById("tp-f-valor")?.value)));
    const obs = String(document.getElementById("tp-f-obs")?.value || "").trim();
    if (!nome) {
      emit("toast", { msg: "Informe o nome/descrição do item.", type: "warn" });
      document.getElementById("tp-f-nome")?.focus();
      return;
    }
    const lista = getTabelaPrecos();
    const reg = {
      id: tpState.editingId || uid("ref"),
      categoria,
      nome,
      medida,
      valor,
      tipoValor,
      obs,
      atualizadoEm: hojeDDMMYYYY()
    };
    if (tpState.editingId) {
      const idx = lista.findIndex(x => x.id === tpState.editingId);
      if (idx >= 0) lista[idx] = reg;
      else lista.unshift(reg);
    } else {
      lista.unshift(reg);
    }
    const saved = await persistTabelaPrecos();
    closeTpForm();
    renderTabelaPrecosModal();
    if (saved) emit("toast", { msg: "Item salvo na Base de Preços.", type: "ok" });
  });
}

// =============================================================================
// Troca de Abas & Inicialização
// =============================================================================

export function setActiveTab(tab) {
  const validTabs = new Set(["clientes", "orcamento", "contrato", "apresentacao", "detalhamento", "atividades", "comissoes"]);
  let targetTab = validTabs.has(tab) ? tab : "detalhamento";
  const semProjetoOk = targetTab === "clientes" || targetTab === "atividades" || targetTab === "comissoes";
  if ((state.serverMode || state.cloudMode) && !state.hasProject && !semProjetoOk) {
    emit("toast", { msg: "Abra ou crie um cliente primeiro.", type: "warn" });
    targetTab = "clientes";
  }
  state.activeTab = targetTab;
  syncTabUrl(state.activeTab, state.activeTab === "orcamento" ? orcSubView : "");
  const shell = document.querySelector(".app-shell");
  const detView = document.getElementById("detalhamento-view");
  const vCli = document.getElementById("view-clientes");
  const vOrc = document.getElementById("view-orcamento");
  const vCon = document.getElementById("view-contrato");
  const vAp = document.getElementById("view-apresentacao");
  const vAtiv = document.getElementById("view-atividades");
  const vCom = document.getElementById("view-comissoes");
  const btnExp = document.getElementById("btn-exportar-pdf");
  const topTitle = document.getElementById("topbar-title");

  const isDet = state.activeTab === "detalhamento";
  shell?.classList.toggle("tab-doc", !isDet);
  detView?.classList.toggle("hidden", !isDet);
  vCli?.classList.toggle("hidden", state.activeTab !== "clientes");
  vOrc?.classList.toggle("hidden", state.activeTab !== "orcamento");
  vCon?.classList.toggle("hidden", state.activeTab !== "contrato");
  vAp?.classList.toggle("hidden", state.activeTab !== "apresentacao");
  vAtiv?.classList.toggle("hidden", state.activeTab !== "atividades");
  vCom?.classList.toggle("hidden", state.activeTab !== "comissoes");
  if (btnExp) btnExp.style.display = isDet ? "" : "none";

  const titles = {
    clientes: "Meus Clientes",
    detalhamento: "Detalhamento",
    orcamento: "Orçamento",
    contrato: "Contrato",
    apresentacao: "Apresentação",
    atividades: "Gerenciar Projetos",
    comissoes: "Controle de Comissões"
  };
  if (topTitle) topTitle.textContent = titles[state.activeTab] || "Detalhamento";

  document.querySelectorAll(".nav-item[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === state.activeTab));
  document.getElementById("btn-meus-clientes")?.classList.toggle("active", state.activeTab === "clientes");
  emit("statusChanged");
  emit("tabChanged", state.activeTab);

  if (state.activeTab === "clientes") renderClientesHome();
  else if (state.activeTab === "orcamento") renderOrcamento();
  else if (state.activeTab === "contrato") renderContrato();
  else if (state.activeTab === "apresentacao") renderApresentacao();
  else if (state.activeTab === "atividades") renderAtividades();
  else if (state.activeTab === "comissoes") renderComissoes();
}

export async function initDocumentos() {
  if (state.serverMode || (state.cloudMode && state.cloudMember)) {
    try {
      const res = await carregarConfigAPI();
      if (res.ok && res.config) state.config = res.config;
    } catch { /* ignore */ }
  }
  if (state.hasProject) ensureDocStructures();

  document.querySelectorAll(".nav-item[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => setActiveTab(btn.dataset.tab));
  });

  initTabelaPrecosModal();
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
        if (state.activeTab === "apresentacao") renderApresentacao();
        emit("toast", { msg: "Configurações salvas em config.json.", type: "ok" });
      } else {
        emit("toast", { msg: res.error || "Erro ao salvar configurações.", type: "err" });
      }
    } catch (err) {
      emit("toast", { msg: "Erro ao salvar configurações: " + err.message, type: "err" });
    }
  });
}
