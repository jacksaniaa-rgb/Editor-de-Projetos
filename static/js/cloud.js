/* Cliente Supabase puro (fetch REST/Auth/Storage) — ZERO dependências externas */

const LS_SESSION_KEY = "ed_cloud_session";
const STORAGE_BUCKET = "arquivos";

let _url = "";
let _key = "";
let _session = null; // { access_token, refresh_token, expires_at, user }
const _signedCache = new Map(); // storagePath -> { url, exp }

export function cloudInit(supabaseUrl, supabaseKey) {
  _url = String(supabaseUrl || "").trim().replace(/\/+$/, "");
  _key = String(supabaseKey || "").trim();
}

export function cloudGetSession() {
  return _session;
}

export function cloudGetAccessToken() {
  return _session?.access_token || "";
}

function saveSession(sess) {
  _session = sess || null;
  try {
    if (_session) {
      localStorage.setItem(LS_SESSION_KEY, JSON.stringify(_session));
    } else {
      localStorage.removeItem(LS_SESSION_KEY);
    }
  } catch { /* ignore */ }
}

function normalizeSession(data) {
  if (!data?.access_token) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = data.expires_at || (nowSec + (Number(data.expires_in) || 3600));
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || _session?.refresh_token || "",
    expires_at: exp,
    user: data.user || _session?.user || null
  };
}

function headers(extra = {}, useAuth = true) {
  const h = { apikey: _key, ...extra };
  if (useAuth && _session?.access_token) {
    h.Authorization = `Bearer ${_session.access_token}`;
  }
  return h;
}

async function ensureFreshToken() {
  if (!_session) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (_session.expires_at && _session.expires_at - nowSec > 90) return true;
  if (!_session.refresh_token) return false;
  return cloudRefreshSession();
}

export async function cloudRefreshSession() {
  if (!_session?.refresh_token || !_url) return false;
  try {
    const resp = await fetch(`${_url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: _key, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: _session.refresh_token })
    });
    if (!resp.ok) {
      saveSession(null);
      return false;
    }
    const data = await resp.json();
    const norm = normalizeSession(data);
    saveSession(norm);
    return Boolean(norm);
  } catch {
    return false;
  }
}

export async function cloudRestoreSession() {
  try {
    const raw = localStorage.getItem(LS_SESSION_KEY);
    if (!raw) return null;
    _session = JSON.parse(raw);
  } catch {
    _session = null;
    return null;
  }
  if (!_session?.access_token) {
    saveSession(null);
    return null;
  }
  const ok = await ensureFreshToken();
  if (!ok) return null;
  try {
    const resp = await fetch(`${_url}/auth/v1/user`, {
      method: "GET",
      headers: headers()
    });
    if (!resp.ok) {
      saveSession(null);
      return null;
    }
    const user = await resp.json();
    _session.user = user;
    saveSession(_session);
    return _session;
  } catch {
    return null;
  }
}

export async function cloudSignIn(email, password) {
  const resp = await fetch(`${_url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: _key, "Content-Type": "application/json" },
    body: JSON.stringify({ email: String(email || "").trim(), password: String(password || "") })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.msg || data.error_description || data.error || "E-mail ou senha inválidos.");
  }
  const sess = normalizeSession(data);
  saveSession(sess);
  return sess;
}

export async function cloudSignUp(email, password, nome = "") {
  const resp = await fetch(`${_url}/auth/v1/signup`, {
    method: "POST",
    headers: { apikey: _key, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: String(email || "").trim(),
      password: String(password || ""),
      data: { nome: String(nome || "").trim() }
    })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.msg || data.error_description || data.error || "Não foi possível criar a conta.");
  }
  if (data.access_token) {
    const sess = normalizeSession(data);
    saveSession(sess);
    return { session: sess, needsEmailConfirm: false };
  }
  return { session: null, needsEmailConfirm: true };
}

export async function cloudSignOut() {
  try {
    if (_session?.access_token && _url) {
      await fetch(`${_url}/auth/v1/logout`, { method: "POST", headers: headers() });
    }
  } catch { /* ignore */ }
  _signedCache.clear();
  saveSession(null);
}

async function sbRest(path, opts = {}) {
  await ensureFreshToken();
  const resp = await fetch(`${_url}/rest/v1/${path}`, {
    ...opts,
    headers: headers(opts.headers || {})
  });
  if (resp.status === 204) return null;
  const text = await resp.text();
  let json = null;
  if (text) {
    try { json = JSON.parse(text); } catch { json = text; }
  }
  if (!resp.ok) {
    const msg = (json && (json.message || json.error || json.hint)) || `Erro HTTP ${resp.status}`;
    throw new Error(msg);
  }
  return json;
}

export async function cloudCheckMembership() {
  const uid = _session?.user?.id;
  if (!uid) return { isMember: false, isAdmin: false, member: null };
  const rows = await sbRest(`membros_loja?user_id=eq.${encodeURIComponent(uid)}&select=user_id,email,nome,papel`);
  const member = Array.isArray(rows) && rows.length ? rows[0] : null;
  return {
    isMember: Boolean(member),
    isAdmin: member?.papel === "admin",
    member
  };
}

export async function cloudListMembros() {
  return sbRest("membros_loja?select=user_id,email,nome,papel,criado_em&order=criado_em.asc");
}

export async function cloudListConvites() {
  return sbRest("convites_equipe?select=email,papel,criado_em&order=criado_em.desc");
}

export async function cloudConvidarEmail(email, papel = "membro") {
  return sbRest("convites_equipe?on_conflict=email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({ email: String(email || "").trim().toLowerCase(), papel: papel === "admin" ? "admin" : "membro" })
  });
}

export async function cloudRemoverConvite(email) {
  return sbRest(`convites_equipe?email=eq.${encodeURIComponent(String(email || "").trim().toLowerCase())}`, {
    method: "DELETE"
  });
}

export async function cloudRemoverMembro(userId) {
  return sbRest(`membros_loja?user_id=eq.${encodeURIComponent(userId)}`, {
    method: "DELETE"
  });
}

// =============================================================================
// Projetos na Nuvem
// =============================================================================

function contarResumoProjeto(proj) {
  const slides = (proj?.apresentacao?.paginas || []).length;
  const orc = (proj?.orcamento?.itens || []).length;
  const pranchas = (proj?.pranchas || []).length;
  const cli = String(proj?.orcamento?.cliente || proj?.cliente || proj?.contrato?.nome || "").trim() || "Cliente";
  const empresa = String(proj?.empresa || "").trim();
  return { cliente: cli, empresa, slides_count: slides, orcamento_count: orc, pranchas_count: pranchas };
}

export async function cloudListProjetos() {
  const rows = await sbRest("projetos?select=id,cliente,empresa,slides_count,orcamento_count,pranchas_count,atualizado_em&order=atualizado_em.desc");
  return (rows || []).map(r => ({
    id: r.id,
    path: r.id,
    cliente: r.cliente,
    empresa: String(r.empresa || "").trim(),
    pastaProjeto: "Nuvem • Supabase",
    existe: true,
    slidesCount: r.slides_count || 0,
    orcamentoCount: r.orcamento_count || 0,
    pranchasCount: r.pranchas_count || 0,
    atualizadoEm: r.atualizado_em ? new Date(r.atualizado_em).toLocaleString("pt-BR") : ""
  }));
}

export async function cloudGetProjeto(id) {
  const rows = await sbRest(`projetos?id=eq.${encodeURIComponent(id)}&select=id,cliente,empresa,dados,atualizado_em`);
  if (!Array.isArray(rows) || !rows.length) {
    return { ok: false, error: "Projeto não encontrado na nuvem." };
  }
  const row = rows[0];
  const proj = (row.dados && typeof row.dados === "object") ? row.dados : {};
  proj.id = row.id;
  if (!proj.cliente) proj.cliente = row.cliente;
  if (!proj.empresa && row.empresa) proj.empresa = row.empresa;
  return { ok: true, id: row.id, path: row.id, projeto: proj };
}

export async function cloudCreateProjeto(cliente, dadosIniciais = null, empresa = "") {
  const cli = String(cliente || "").trim() || "Novo Cliente";
  const empStr = String(empresa || dadosIniciais?.empresa || "").trim();
  const hoje = new Date();
  const dd = String(hoje.getDate()).padStart(2, "0");
  const mm = String(hoje.getMonth() + 1).padStart(2, "0");
  const hojeStr = `${dd}/${mm}/${hoje.getFullYear()}`;
  const dados = dadosIniciais || {
    schemaVersion: "1.0",
    app: "StudioPlano",
    pastaProjeto: "",
    cliente: cli,
    empresa: empStr,
    logo: { src: "", bgColor: "#545454" },
    pranchas: [],
    orcamento: { cliente: cli, data: hojeStr, validadeDias: 7, itens: [], obsItens: [] },
    contrato: { nome: cli, dataFechamento: hojeStr, dataAssinatura: hojeStr, parcelas: [], clausulas: [], extras: {} }
  };
  if (empStr) dados.empresa = empStr;
  const resumo = contarResumoProjeto(dados);
  const rows = await sbRest("projetos", {
    method: "POST",
    headers: { "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify({
      cliente: cli,
      empresa: resumo.empresa,
      dados,
      slides_count: resumo.slides_count,
      orcamento_count: resumo.orcamento_count,
      pranchas_count: resumo.pranchas_count,
      atualizado_por: _session?.user?.id || null
    })
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  const proj = { ...dados, id: row.id };
  return { ok: true, id: row.id, path: row.id, projeto: proj };
}

export async function cloudSaveProjeto(id, projeto) {
  const resumo = contarResumoProjeto(projeto);
  const rows = await sbRest(`projetos?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify({
      cliente: resumo.cliente,
      empresa: resumo.empresa,
      dados: projeto,
      slides_count: resumo.slides_count,
      orcamento_count: resumo.orcamento_count,
      pranchas_count: resumo.pranchas_count,
      atualizado_por: _session?.user?.id || null,
      atualizado_em: new Date().toISOString()
    })
  });
  if (!Array.isArray(rows) || !rows.length) {
    throw new Error("Sem permissão ou projeto não encontrado.");
  }
  return { ok: true, id: rows[0].id, path: rows[0].id };
}

export async function cloudRenameProjeto(id, novoNome, sincronizarDocs = true, novaEmpresa = undefined) {
  const nome = String(novoNome || "").trim();
  if (!id || !nome) return { ok: false, error: "Informe um nome válido." };
  const got = await cloudGetProjeto(id);
  if (!got.ok || !got.projeto) return got;
  const proj = got.projeto;
  const oldName = String(proj.cliente || proj.orcamento?.cliente || "").trim();
  proj.cliente = nome;
  if (novaEmpresa !== undefined) {
    proj.empresa = String(novaEmpresa || "").trim();
  }
  if (sincronizarDocs) {
    if (proj.orcamento) proj.orcamento.cliente = nome;
    if (proj.contrato && (!proj.contrato.nome || proj.contrato.nome === oldName)) {
      proj.contrato.nome = nome;
    }
    for (const p of (proj.pranchas || [])) {
      if (p?.carimbo && (!p.carimbo.cliente || p.carimbo.cliente === oldName)) {
        p.carimbo.cliente = nome;
      }
    }
  }
  await cloudSaveProjeto(id, proj);
  return { ok: true, projeto: proj };
}

export async function cloudDeleteProjeto(id) {
  await sbRest(`projetos?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  return { ok: true };
}

// =============================================================================
// Configurações da Loja na Nuvem
// =============================================================================

export async function cloudGetConfig() {
  const rows = await sbRest("configuracoes_loja?id=eq.principal&select=config");
  const cfg = (Array.isArray(rows) && rows.length && rows[0].config) ? rows[0].config : {};
  return { ok: true, config: cfg, driveExiste: false, drivePaiExiste: false };
}

export async function cloudSaveConfig(config) {
  await sbRest("configuracoes_loja?on_conflict=id", {
    method: "POST",
    headers: { "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({
      id: "principal",
      config,
      atualizado_em: new Date().toISOString()
    })
  });
  return { ok: true, config };
}

export async function cloudProximoPedido() {
  const res = await cloudGetConfig();
  const cfg = res.config || {};
  cfg.numeracao = cfg.numeracao || {};
  const prox = (Number(cfg.numeracao.ultimoPedido || 0) || 0) + 1;
  cfg.numeracao.ultimoPedido = prox;
  await cloudSaveConfig(cfg);
  return { ok: true, pedidoNumero: prox, config: cfg };
}

// =============================================================================
// Storage Privado (Supabase Storage — Signed URLs em lote)
// =============================================================================

function safeStorageName(name) {
  return String(name || "arquivo.png")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 70) || "arquivo.png";
}

export async function cloudUploadFile(projectId, file) {
  await ensureFreshToken();
  const folder = String(projectId || "geral").replace(/[^a-zA-Z0-9_-]/g, "");
  const unique = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const objPath = `${folder}/${unique}_${safeStorageName(file.name)}`;
  const encodedPath = objPath.split("/").map(encodeURIComponent).join("/");
  const url = `${_url}/storage/v1/object/${STORAGE_BUCKET}/${encodedPath}`;

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: headers({
          "Content-Type": file.type || "application/octet-stream",
          "x-upsert": "true"
        }),
        body: file
      });
      if (resp.ok) {
        const ref = `storage://${objPath}`;
        await cloudPreloadSignedUrls([ref]);
        return ref;
      }
      const errTxt = await resp.text().catch(() => "");
      const retryable = resp.status >= 500 || resp.status === 429;
      lastErr = new Error(`Falha ao enviar imagem: ${errTxt || resp.status}`);
      if (!retryable || attempt === 1) throw lastErr;
      await new Promise(r => setTimeout(r, 800));
    } catch (err) {
      lastErr = err;
      if (attempt === 1) throw lastErr;
      await new Promise(r => setTimeout(r, 800));
    }
  }
  throw lastErr || new Error("Falha ao enviar imagem.");
}

function collectStorageRefs(val, outSet) {
  if (!val) return;
  if (typeof val === "string") {
    if (val.startsWith("storage://")) outSet.add(val);
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectStorageRefs(item, outSet);
    return;
  }
  if (typeof val === "object") {
    for (const k of Object.keys(val)) collectStorageRefs(val[k], outSet);
  }
}

export async function cloudPreloadSignedUrls(...roots) {
  const refs = new Set();
  for (const r of roots) collectStorageRefs(r, refs);
  const nowSec = Math.floor(Date.now() / 1000);
  const missing = [];
  for (const ref of refs) {
    const p = ref.slice("storage://".length);
    const cached = _signedCache.get(p);
    if (!cached || cached.exp - nowSec < 120) {
      missing.push(p);
    }
  }
  if (!missing.length) return;
  await ensureFreshToken();
  const CHUNK_SIZE = 40;
  for (let i = 0; i < missing.length; i += CHUNK_SIZE) {
    const chunk = missing.slice(i, i + CHUNK_SIZE);
    try {
      const resp = await fetch(`${_url}/storage/v1/object/sign/${STORAGE_BUCKET}`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ expiresIn: 3600, paths: chunk })
      });
      if (!resp.ok) continue;
      const rows = await resp.json();
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        if (row.path && row.signedURL) {
          const fullUrl = row.signedURL.startsWith("http")
            ? row.signedURL
            : `${_url}/storage/v1${row.signedURL.startsWith("/") ? "" : "/"}${row.signedURL}`;
          _signedCache.set(row.path, { url: fullUrl, exp: nowSec + 3600 });
        }
      }
    } catch { /* ignore */ }
  }
}

export function cloudResolveStorageUrl(src) {
  if (!src || typeof src !== "string" || !src.startsWith("storage://")) return src;
  const p = src.slice("storage://".length);
  return _signedCache.get(p)?.url || "";
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "documento";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function extractFilenameFromHeader(resp, fallback) {
  const cd = resp.headers.get("Content-Disposition") || "";
  const mUtf = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (mUtf) {
    try { return decodeURIComponent(mUtf[1]); } catch { /* ignore */ }
  }
  const m = cd.match(/filename="?([^";]+)"?/i);
  if (m) return m[1];
  return fallback;
}

// =============================================================================
// Gestão: Comissões (individual / Admin vê tudo) & Atividades (equipe)
// =============================================================================

export async function cloudListProjetosComValores() {
  const rows = await sbRest("projetos?select=id,cliente,empresa,dados,atualizado_em&order=atualizado_em.desc");
  return (rows || []).map(r => {
    const d = (r.dados && typeof r.dados === "object") ? r.dados : {};
    const orc = d.orcamento || {};
    const con = d.contrato || {};
    const somaOrc = (orc.itens || []).reduce((acc, it) => acc + (Number(it.valor) || 0), 0);
    const valFinal = Number(con.valorFinal || 0) || somaOrc;
    return {
      id: r.id,
      cliente: String(con.nome || orc.cliente || d.cliente || r.cliente || "Cliente").trim(),
      empresa: String(r.empresa || d.empresa || "").trim(),
      valorPedido: Math.round(valFinal * 100) / 100,
      valorOrcamento: Math.round(somaOrc * 100) / 100,
      dataFechamento: con.dataFechamento || orc.data || "",
      atualizadoEm: r.atualizado_em ? new Date(r.atualizado_em).toLocaleDateString("pt-BR") : ""
    };
  });
}

export async function cloudListComissoes() {
  const rows = await sbRest("comissoes?select=*&order=ano_venda.desc,mes_venda.desc,criado_em.desc");
  return Array.isArray(rows) ? rows : [];
}

export async function cloudSaveComissao(item) {
  const payload = {
    vendedor_nome: String(item.vendedor_nome || ""),
    projeto_id: item.projeto_id || null,
    data_venda: String(item.data_venda || ""),
    ano_venda: Number(item.ano_venda),
    mes_venda: Number(item.mes_venda),
    ano_recebimento: Number(item.ano_recebimento),
    mes_recebimento: Number(item.mes_recebimento),
    cliente: String(item.cliente || "").trim(),
    empresa: String(item.empresa || "DF Móveis Planejado").trim(),
    valor_pedido: Number(item.valor_pedido || 0),
    percentual: Number(item.percentual || 0),
    valor_comissao: Math.round(Number(item.valor_pedido || 0) * Number(item.percentual || 0)) / 100,
    status: item.status === "recebida" ? "recebida" : "a_receber",
    observacoes: String(item.observacoes || ""),
    atualizado_em: new Date().toISOString()
  };
  if (item.user_id) payload.user_id = item.user_id;
  if (item.id) {
    const rows = await sbRest(`comissoes?id=eq.${encodeURIComponent(item.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify(payload)
    });
    return Array.isArray(rows) ? rows[0] : rows;
  }
  if (!payload.user_id && _session?.user?.id) payload.user_id = _session.user.id;
  const rows = await sbRest("comissoes", {
    method: "POST",
    headers: { "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify(payload)
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

export async function cloudDeleteComissao(id) {
  await sbRest(`comissoes?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  return { ok: true };
}

export async function cloudListAtividades() {
  const rows = await sbRest("atividades?select=*&order=ordem.asc,criado_em.desc");
  return Array.isArray(rows) ? rows : [];
}

export async function cloudSaveAtividade(item) {
  const payload = {
    projeto_id: item.projeto_id || null,
    cliente: String(item.cliente || "").trim(),
    empresa: String(item.empresa || "").trim(),
    titulo: String(item.titulo || "").trim(),
    status: item.status || "a_fazer",
    prioridade: item.prioridade || "media",
    data_recebimento: item.data_recebimento || null,
    prazo: item.prazo || null,
    responsavel: String(item.responsavel || "").trim(),
    observacoes: String(item.observacoes || ""),
    ordem: Number(item.ordem || 0),
    atualizado_em: new Date().toISOString()
  };
  if (item.id) {
    const rows = await sbRest(`atividades?id=eq.${encodeURIComponent(item.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify(payload)
    });
    return Array.isArray(rows) ? rows[0] : rows;
  }
  if (_session?.user?.id) payload.criado_por = _session.user.id;
  const rows = await sbRest("atividades", {
    method: "POST",
    headers: { "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify(payload)
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

export async function cloudDeleteAtividade(id) {
  await sbRest(`atividades?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  return { ok: true };
}
