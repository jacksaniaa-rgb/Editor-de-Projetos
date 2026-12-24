/* Utilitários matemáticos, tipográficos, SVG e ícones estilo Lucide */

export const PAGE_W = 297;
export const PAGE_H = 210;
export const PRINT_ZONE = { x: 5.5, y: 2.5, w: 286.0, h: 170.5 };
export const CARIMBO = { x: 5.5, y: 175.0, w: 286.0, h: 30.5, wLogo: 50.5, wMid: 89.5, wObs: 146.0 };
export const SVG_NS = "http://www.w3.org/2000/svg";
export const PT_TO_MM = 25.4 / 72.0;
export const MM_TO_PT = 72.0 / 25.4;
export const FONT_CHOICES = ["Arial", "Calibri", "Segoe UI", "Roboto", "Helvetica"];

export const EMPRESAS_ORIGEM_PADRAO = ["DF Móveis Planejado", "Studio G Móveis Planejado", "Serviço de Design-Jack"];

function _normEmpresaStr(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function getEmpresasOrigemOptions(config = null, extraValues = []) {
  const seen = new Set();
  const out = [];
  const add = (val) => {
    const limpo = String(val || "").trim();
    if (!limpo) return;
    const k = _normEmpresaStr(limpo);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(limpo);
  };
  const cfgList = (Array.isArray(config?.empresasComissao) && config.empresasComissao.length)
    ? config.empresasComissao
    : EMPRESAS_ORIGEM_PADRAO;
  cfgList.forEach(add);
  for (const ex of (extraValues || [])) add(ex);
  return out;
}

export function resolverEmpresaFalada(textoNorm, opcoes = []) {
  const norm = _normEmpresaStr(textoNorm);
  if (!norm) return "";
  const lista = Array.isArray(opcoes) && opcoes.length ? opcoes : EMPRESAS_ORIGEM_PADRAO;

  // 1) Match direto pelo nome completo da empresa cadastrada
  for (const emp of lista) {
    const en = _normEmpresaStr(emp);
    if (en && norm.includes(en)) return emp;
  }

  // 2) Apelidos práticos mapeados para o nome real da lista de comissões
  if (/\b(da\s+df|na\s+df|df\s+moveis|\bdf\b)\b/.test(norm)) {
    const m = lista.find(e => /\bdf\b|dario/.test(_normEmpresaStr(e)));
    return m || "DF Móveis Planejado";
  }
  if (/\bstudio\s*g\b/.test(norm)) {
    const m = lista.find(e => /studio\s*g/.test(_normEmpresaStr(e))) || lista.find(e => /studio/.test(_normEmpresaStr(e)));
    return m || "Studio G Móveis Planejado";
  }
  if (/\bstudio\s*z\b/.test(norm)) {
    const m = lista.find(e => /studio\s*z/.test(_normEmpresaStr(e)));
    return m || "Studio Z";
  }
  if (/\b(meu|meus|minha|minhas|particular|cliente\s+meu|jack|design)\b/.test(norm)) {
    const m = lista.find(e => /jack|design|\bmeu\b|particular/.test(_normEmpresaStr(e)));
    return m || "Serviço de Design-Jack";
  }
  return "";
}

export function getEmpresaTagMeta(empresa) {
  const label = String(empresa || "").trim();
  if (!label) return null;
  const k = _normEmpresaStr(label);
  if (/\bdf\b|dario/.test(k)) {
    return { label, color: "#9f1239", bg: "#ffe4e6", border: "#fda4af" };
  }
  if (/studio\s*[zg]/.test(k)) {
    return { label, color: "#1d4ed8", bg: "#dbeafe", border: "#93c5fd" };
  }
  if (/\bmeu\b|particular|jack|design/.test(k)) {
    return { label, color: "#047857", bg: "#d1fae5", border: "#6ee7b7" };
  }
  const palette = [
    { color: "#6d28d9", bg: "#ede9fe", border: "#c4b5fd" },
    { color: "#b45309", bg: "#fef3c7", border: "#fcd34d" },
    { color: "#0e7490", bg: "#cffafe", border: "#67e8f9" }
  ];
  let hash = 0;
  for (let i = 0; i < k.length; i++) hash = (hash * 31 + k.charCodeAt(i)) % 997;
  const pal = palette[hash % palette.length];
  return { label, ...pal };
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

export function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function buildFontStack(fontFamily) {
  const f = fontFamily || "Arial";
  return `"${f}", Arial, sans-serif`;
}

const measureCanvas = document.createElement("canvas");
const measureCtx = measureCanvas.getContext("2d");

export function measureTextMM(text, fontMm, bold = true, fontFamily = "Arial") {
  measureCtx.font = `${bold ? "bold " : ""}100px ${buildFontStack(fontFamily)}`;
  const wPx = measureCtx.measureText(String(text || "")).width;
  return (wPx / 100.0) * fontMm;
}

export function wrapTextLines(text, maxWidthMm, fontMm, bold = true, fontFamily = "Arial") {
  const paras = String(text || "").split(/\r?\n/);
  const lines = [];
  for (const para of paras) {
    const words = para.split(/\s+/);
    let cur = "";
    for (const w of words) {
      const cand = cur ? `${cur} ${w}` : w;
      if (measureTextMM(cand, fontMm, bold, fontFamily) <= maxWidthMm || !cur) {
        cur = cand;
      } else {
        lines.push(cur);
        cur = w;
      }
    }
    lines.push(cur);
  }
  return lines;
}

export function wrapTextLinesReg(text, maxWidthMm, fontMm, bold = false, fontFamily = "Arial") {
  const paras = String(text || "").split(/\r?\n/);
  const lines = [];
  for (const para of paras) {
    const words = para.split(" ");
    let cur = "";
    for (const w of words) {
      const cand = cur ? `${cur} ${w}` : w;
      if (measureTextMM(cand, fontMm, bold, fontFamily) <= maxWidthMm || !cur) {
        cur = cand;
      } else {
        lines.push(cur);
        cur = w;
      }
    }
    lines.push(cur);
  }
  return lines;
}

export function elSvg(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export function computeFitRectJS(ow, oh) {
  const scale = Math.min(PRINT_ZONE.w / Math.max(1, ow), PRINT_ZONE.h / Math.max(1, oh));
  const fw = round2(ow * scale);
  const fh = round2(oh * scale);
  return {
    x: round2(PRINT_ZONE.x + (PRINT_ZONE.w - fw) / 2),
    y: round2(PRINT_ZONE.y + (PRINT_ZONE.h - fh) / 2),
    w: fw,
    h: fh
  };
}

export const ICONS = {
  logo: '<svg class="brand-svg" viewBox="0 0 32 32" fill="none" aria-hidden="true"><polygon points="14.8,5.2 23,9.9 14.8,14.6 6.6,9.9" fill="#F5F4F0" fill-opacity="0.2"/><polygon points="14.8,5.2 23,9.9 23,19.3 14.8,24 6.6,19.3 6.6,9.9" stroke="#F5F4F0" stroke-width="2" stroke-linejoin="round"/><path d="M6.6 9.9L14.8 14.6L23 9.9M14.8 14.6V24" stroke="#F5F4F0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M16.3 26.6L24.5 21.9M15.5 25.1L17.1 28.1M23.7 20.4L25.3 23.4" stroke="#E53935" stroke-width="2.1" stroke-linecap="round"/></svg>',
  sun: '<svg class="lucide" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
  moon: '<svg class="lucide" viewBox="0 0 24 24"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>',
  folderOpen: '<svg class="lucide" viewBox="0 0 24 24"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>',
  save: '<svg class="lucide" viewBox="0 0 24 24"><path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/></svg>',
  fileDown: '<svg class="lucide" viewBox="0 0 24 24"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M12 18v-6"/><path d="m9 15 3 3 3-3"/></svg>',
  pointer: '<svg class="lucide" viewBox="0 0 24 24"><path d="m3 3 7.07 16.97 2.51-7.39 7.39-2.51L3 3z"/></svg>',
  ruler: '<svg class="lucide" viewBox="0 0 24 24"><path d="M2 12h20"/><path d="M4 8v8"/><path d="M20 8v8"/></svg>',
  message: '<svg class="lucide" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  copy: '<svg class="lucide" viewBox="0 0 24 24"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
  trash: '<svg class="lucide" viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
  undo: '<svg class="lucide" viewBox="0 0 24 24"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>',
  redo: '<svg class="lucide" viewBox="0 0 24 24"><path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/></svg>',
  imagePlus: '<svg class="lucide" viewBox="0 0 24 24"><path d="M16 5h6"/><path d="M19 2v6"/><path d="M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/><circle cx="9" cy="9" r="2"/></svg>',
  image: '<svg class="lucide" viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
  stamp: '<svg class="lucide" viewBox="0 0 24 24"><path d="M5 22h14"/><path d="M19.27 13.73A2.5 2.5 0 0 0 17.5 13h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1.5c0-.66-.26-1.3-.73-1.77Z"/><path d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-3-3c-1.66 0-3 1-3 3s1 2 1 3.5V13"/></svg>',
  filePlus: '<svg class="lucide" viewBox="0 0 24 24"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/><path d="M12 12v6"/></svg>',
  search: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  chevDown: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
  chevRight: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>',
  chevLeft: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg>',
  list: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/></svg>',
  grid: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></svg>',
  zoomIn: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>',
  zoomOut: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M8 11h6"/></svg>',
  warn: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  check: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
  arrowUp: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="m18 15-6-6-6 6"/></svg>',
  arrowDown: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
  lock: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  unlock: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>',
  panelLeft: '<svg class="lucide" viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>',
  layers: '<svg class="lucide" viewBox="0 0 24 24"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>',
  fileText: '<svg class="lucide" viewBox="0 0 24 24"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>',
  fileCheck: '<svg class="lucide" viewBox="0 0 24 24"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="m9 15 2 2 4-4"/></svg>',
  settings: '<svg class="lucide" viewBox="0 0 24 24"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
  plus: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
  checkCircle: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>',
  x: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  sliders: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/></svg>',
  presentation: '<svg class="lucide" viewBox="0 0 24 24"><path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="m7 21 5-5 5 5"/></svg>',
  gripVertical: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><circle cx="9" cy="12" r="1"/><circle cx="9" cy="5" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="19" r="1"/></svg>',
  users: '<svg class="lucide" viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  externalLink: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
  refreshCw: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>',
  folderPlus: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M12 10v6"/><path d="M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  upload: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/></svg>',
  sparkles: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/></svg>',
  maximize: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
  minimize: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>',
  dollarSign: '<svg class="lucide" viewBox="0 0 24 24"><line x1="12" x2="12" y1="2" y2="22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>',
  checkSquare: '<svg class="lucide" viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="m9 12 2 2 4-4"/></svg>',
  calendar: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>',
  download: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>',
  edit: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>',
  building: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><rect width="16" height="20" x="4" y="2" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01"/><path d="M16 6h.01"/><path d="M12 6h.01"/><path d="M12 10h.01"/><path d="M12 14h.01"/><path d="M16 10h.01"/><path d="M16 14h.01"/><path d="M8 10h.01"/><path d="M8 14h.01"/></svg>',
  history: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>',
  rotateCcw: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
  table: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/></svg>',
  mic: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>',
  micOff: '<svg class="lucide lucide-sm" viewBox="0 0 24 24"><line x1="2" x2="22" y1="2" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" x2="12" y1="19" y2="22"/></svg>',
};

export function iconSvg(name) {
  return ICONS[name] || "";
}
