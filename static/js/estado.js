/* Estado central do Editor de Detalhamento, Undo/Redo e preferências em localStorage */

export const DEFAULT_NAV_ORDER = ["apresentacao", "orcamento", "contrato", "detalhamento"];

const LS_KEYS = {
  theme: "ed_theme",
  navCollapsed: "ed_nav_collapsed",
  navTabOrder: "ed_nav_tab_order",
  sidebarW: "ed_sidebar_w",
  sidebarCollapsed: "ed_sidebar_collapsed",
  sidebarView: "ed_sidebar_view",
  accordions: "ed_accordions",
  collapsedEnvs: "ed_collapsed_envs",
  hideTip: "ed_hide_tip"
};

function readJsonLS(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export const state = {
  serverMode: false,
  cloudMode: false,
  cloudUser: null,
  cloudMember: null,
  cloudProjectId: "",
  hasProject: false,
  projectPath: "",
  projeto: {
    schemaVersion: "1.0",
    app: "Editor de Detalhamento",
    pastaProjeto: "",
    cliente: "",
    logo: { src: "", bgColor: "#545454" },
    pranchas: []
  },
  activePranchaIdx: 0,
  selectedItem: null, // { type: 'cota'|'chamada'|'overlay', id: string }
  hoveredCotaId: null,
  clipboardItem: null,
  activeTab: "clientes", // 'clientes' | 'apresentacao' | 'orcamento' | 'contrato' | 'detalhamento'
  config: null,
  toolMode: "select", // 'select' | 'cota' | 'chamada'
  zoomLevel: 1.0,
  dirty: false,
  saving: false,
  cursorMm: { x: 0, y: 0 },

  // Preferências de UI (layout claro editorial fixo por padrão)
  theme: "light",
  navCollapsed: localStorage.getItem(LS_KEYS.navCollapsed) === "1",
  navTabOrder: readJsonLS(LS_KEYS.navTabOrder, DEFAULT_NAV_ORDER),
  sidebarW: Number(localStorage.getItem(LS_KEYS.sidebarW) || 308),
  sidebarCollapsed: localStorage.getItem(LS_KEYS.sidebarCollapsed) === "1",
  sidebarView: localStorage.getItem(LS_KEYS.sidebarView) || "cards", // 'cards' | 'compact'
  onlyMarked: true,
  searchQuery: "",
  accordions: readJsonLS(LS_KEYS.accordions, {
    elemento: true,
    overlays: true,
    prancha: true,
    estilo: false
  }),
  collapsedEnvs: readJsonLS(LS_KEYS.collapsedEnvs, {}),
  hideTip: localStorage.getItem(LS_KEYS.hideTip) === "1",

  // Interação
  undoStack: [],
  redoStack: [],
  dragState: null,
  drawDraft: null,
  spaceHeld: false,
  panState: null,
  arrowUndoArmed: false
};

const listeners = new Map();

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
}

export function emit(event, payload) {
  const set = listeners.get(event);
  if (!set) return;
  for (const fn of set) fn(payload);
}

export function savePref(key, value) {
  try {
    if (typeof value === "object") {
      localStorage.setItem(LS_KEYS[key] || key, JSON.stringify(value));
    } else {
      localStorage.setItem(LS_KEYS[key] || key, String(value));
    }
  } catch { /* ignore quota */ }
}

export function getMarkedIndices() {
  const pranchas = state.projeto.pranchas || [];
  const res = [];
  for (let i = 0; i < pranchas.length; i++) {
    if (pranchas[i].selecionada !== false) res.push(i);
  }
  return res;
}

export function ensureActivePranchaIsMarked() {
  const marked = getMarkedIndices();
  if (!marked.length) {
    state.activePranchaIdx = -1;
    state.selectedItem = null;
    return;
  }
  if (!marked.includes(state.activePranchaIdx)) {
    const nxt = marked.find(i => i >= state.activePranchaIdx);
    state.activePranchaIdx = nxt !== undefined ? nxt : marked[marked.length - 1];
    state.selectedItem = null;
  }
}

export function getActivePrancha() {
  if (state.activePranchaIdx < 0) return null;
  const p = state.projeto.pranchas[state.activePranchaIdx] || null;
  if (!p || p.selecionada === false) return null;
  return p;
}

export function setDirty(flag = true) {
  state.dirty = flag;
  emit("statusChanged");
}

export function setSaving(flag = true) {
  state.saving = flag;
  emit("statusChanged");
}

export function pushUndo() {
  state.undoStack.push(JSON.stringify(state.projeto));
  if (state.undoStack.length > 60) state.undoStack.shift();
  state.redoStack = [];
  state.dirty = true;
  emit("statusChanged");
  emit("undoChanged");
}

export function undo() {
  if (!state.undoStack.length) return;
  state.redoStack.push(JSON.stringify(state.projeto));
  state.projeto = JSON.parse(state.undoStack.pop());
  state.activePranchaIdx = Math.min(state.activePranchaIdx, Math.max(0, state.projeto.pranchas.length - 1));
  state.selectedItem = null;
  state.dirty = true;
  emit("renderAll");
}

export function redo() {
  if (!state.redoStack.length) return;
  state.undoStack.push(JSON.stringify(state.projeto));
  state.projeto = JSON.parse(state.redoStack.pop());
  state.activePranchaIdx = Math.min(state.activePranchaIdx, Math.max(0, state.projeto.pranchas.length - 1));
  state.selectedItem = null;
  state.dirty = true;
  emit("renderAll");
}
