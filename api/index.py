#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
api/index.py — Entrypoint serverless Python para Vercel.
Expõe geração de PDF, Excel (.xlsx), Word (.docx), PowerPoint (.pptx),
importação de .sav/.promob por upload e rascunho por IA (Gemini Vision).
Todos os dados de clientes, configurações e imagens vivem no Supabase.
"""

from __future__ import annotations

import base64
import datetime
import json
import mimetypes
import os
import re
import sys
import tempfile
import urllib.parse
from http.server import BaseHTTPRequestHandler
from pathlib import Path

APP_DIR = str(Path(__file__).resolve().parent.parent)
if APP_DIR not in sys.path:
    sys.path.insert(0, APP_DIR)

import apresentacao_export as apexp  # noqa: E402
import cloud_media as cm  # noqa: E402
import documentos_export as docex  # noqa: E402
import orcamento_ia as orcia  # noqa: E402
import orcamento_import as orcimp  # noqa: E402


def _safe_filename(name: str, fallback: str = "documento") -> str:
    s = re.sub(r'[\\/:*?"<>|]+', " ", str(name or "").strip())
    s = re.sub(r"\s+", " ", s).strip() or fallback
    return s[:90]


def _ascii_filename(name: str) -> str:
    import unicodedata
    nk = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^A-Za-z0-9._ -]+", "_", nk).strip() or "documento"


def _merge_config(override_cfg: dict | None) -> dict:
    base = docex.carregar_config(APP_DIR)
    if isinstance(override_cfg, dict):
        for sec, val in override_cfg.items():
            if isinstance(val, dict) and isinstance(base.get(sec), dict):
                base[sec].update(val)
            else:
                base[sec] = val
    return base


class handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, obj: dict, status: int = 200) -> None:
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _send_binary(self, raw: bytes, content_type: str, filename: str) -> None:
        ascii_fn = _ascii_filename(filename)
        utf8_fn = urllib.parse.quote(filename, safe="")
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Disposition", f"attachment; filename=\"{ascii_fn}\"; filename*=UTF-8''{utf8_fn}")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict:
        ln = int(self.headers.get("Content-Length", "0") or 0)
        if ln <= 0:
            return {}
        data = self.rfile.read(ln)
        return json.loads(data.decode("utf-8"))

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Allow", "GET, POST, OPTIONS")
        self.end_headers()

    def _resolve_path(self) -> str:
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        raw_path = (qs.get("__path") or [parsed.path])[0]
        if raw_path in ("/api/index", "/api/index.py"):
            raw_path = "/"
        return "/" + raw_path.strip("/") if raw_path.strip("/") else "/"

    def do_GET(self):
        path = self._resolve_path()

        if path == "/api/status":
            sb_url, sb_key = cm.get_supabase_config()
            self._send_json({
                "ok": True,
                "mode": "cloud",
                "app": "StudioPlano",
                "supabaseUrl": sb_url,
                "supabaseKey": sb_key,
            })
            return

        if path == "/favicon.ico":
            fav = Path(APP_DIR) / "static" / "favicon.svg"
            if fav.is_file():
                raw = fav.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "image/svg+xml")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "public, max-age=86400")
                self.end_headers()
                self.wfile.write(raw)
                return
            self.send_response(204)
            self.end_headers()
            return

        if path == "/manifest.webmanifest":
            mf = Path(APP_DIR) / "static" / "manifest.webmanifest"
            if mf.is_file():
                raw = mf.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/manifest+json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "public, max-age=300")
                self.end_headers()
                self.wfile.write(raw)
                return
            self._send_json({"ok": False, "error": "manifest.webmanifest não encontrado"}, 404)
            return

        if path == "/sw.js":
            sw = Path(APP_DIR) / "static" / "sw.js"
            if sw.is_file():
                raw = sw.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript; charset=utf-8")
                self.send_header("Service-Worker-Allowed", "/")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                self.wfile.write(raw)
                return
            self._send_json({"ok": False, "error": "sw.js não encontrado"}, 404)
            return

        if path in ("/", "/editor_detalhamento.html"):
            fp = Path(APP_DIR) / "editor_detalhamento.html"
            if fp.is_file():
                raw = fp.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(raw)
                return

        if path.startswith("/static/"):
            static_root = (Path(APP_DIR) / "static").resolve()
            rel = path[len("/static/"):].replace("/", os.sep)
            fp = (static_root / rel).resolve()
            if str(fp).startswith(str(static_root) + os.sep) and fp.is_file():
                suffix = fp.suffix.lower()
                if suffix == ".css":
                    ctype = "text/css; charset=utf-8"
                elif suffix == ".js":
                    ctype = "application/javascript; charset=utf-8"
                elif suffix == ".svg":
                    ctype = "image/svg+xml"
                elif suffix == ".png":
                    ctype = "image/png"
                elif suffix in (".jpg", ".jpeg"):
                    ctype = "image/jpeg"
                elif suffix == ".webmanifest":
                    ctype = "application/manifest+json; charset=utf-8"
                else:
                    ctype = mimetypes.guess_type(str(fp))[0] or "application/octet-stream"
                raw = fp.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "public, max-age=300")
                self.end_headers()
                self.wfile.write(raw)
                return
            self._send_json({"ok": False, "error": f"Arquivo não encontrado: {path}"}, 404)
            return

        self._send_json({"ok": False, "error": f"Rota não encontrada: {path}"}, 404)

    def do_POST(self):
        path = self._resolve_path()
        auth_header = self.headers.get("Authorization", "")
        ctx_tok = cm.set_request_bearer_token(auth_header)

        try:
            body = self._read_json()
            hoje_tag = datetime.date.today().strftime("%d-%m-%Y")

            if path == "/api/exportar-pdf":
                projeto = body.get("projeto") or {}
                cfg = _merge_config(body.get("config"))
                ids_sel = body.get("idsSelecionadas")
                pdf_bytes = cm.render_detalhamento_pdf_bytes(projeto, ids_sel, APP_DIR, "")
                fn_base = docex.montar_base_nome_arquivo(
                    "Detalhamento", projeto.get("cliente") or "Cliente", None, projeto=projeto, config=cfg
                )[0]
                self._send_binary(pdf_bytes, "application/pdf", f"{fn_base}.pdf")
                return

            if path == "/api/gerar-orcamento":
                projeto = body.get("projeto") or {}
                cfg = _merge_config(body.get("config"))
                formato = str(body.get("formato") or "pdf").lower().strip()
                orc = projeto.get("orcamento") or {}
                cli_raw = orc.get("cliente") or projeto.get("cliente") or "Cliente"
                data_orc = orc.get("data") or None
                if formato == "xlsx":
                    raw = docex.gerar_orcamento_xlsx(projeto, cfg, "", APP_DIR)
                    fn_base = docex.montar_base_nome_arquivo("Orçamento", cli_raw, data_orc, projeto=projeto, config=cfg)[0]
                    self._send_binary(
                        raw,
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        f"{fn_base}.xlsx",
                    )
                elif formato == "custos_pdf":
                    raw = docex.gerar_custos_pdf(projeto, cfg, "", APP_DIR)
                    fn_base = docex.montar_base_nome_arquivo("Custos Interno", cli_raw, data_orc, projeto=projeto, config=cfg)[0]
                    self._send_binary(raw, "application/pdf", f"{fn_base}.pdf")
                else:
                    raw = docex.gerar_orcamento_pdf(projeto, cfg, "", APP_DIR)
                    fn_base = docex.montar_base_nome_arquivo("Orçamento", cli_raw, data_orc, projeto=projeto, config=cfg)[0]
                    self._send_binary(raw, "application/pdf", f"{fn_base}.pdf")
                return

            if path == "/api/gerar-contrato":
                projeto = body.get("projeto") or {}
                cfg = _merge_config(body.get("config"))
                formato = str(body.get("formato") or "pdf").lower().strip()
                con = projeto.get("contrato") or {}
                cli_raw = con.get("nome") or projeto.get("cliente") or "Cliente"
                data_con = con.get("dataFechamento") or None
                if formato == "docx":
                    raw = docex.gerar_contrato_docx(projeto, cfg, "", APP_DIR)
                    fn_base = docex.montar_base_nome_arquivo("Contrato", cli_raw, data_con, projeto=projeto, config=cfg)[0]
                    self._send_binary(
                        raw,
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                        f"{fn_base}.docx",
                    )
                else:
                    raw = docex.gerar_contrato_pdf(projeto, cfg, "", APP_DIR)
                    fn_base = docex.montar_base_nome_arquivo("Contrato", cli_raw, data_con, projeto=projeto, config=cfg)[0]
                    self._send_binary(raw, "application/pdf", f"{fn_base}.pdf")
                return

            if path == "/api/exportar-apresentacao":
                projeto = body.get("projeto") or {}
                cfg = _merge_config(body.get("config"))
                formato = str(body.get("formato") or "pdf").lower().strip()
                cli_raw = (projeto.get("apresentacao") or {}).get("cliente") or projeto.get("cliente") or "Cliente"
                if formato == "pptx":
                    raw = apexp.gerar_apresentacao_pptx(projeto, cfg, "", APP_DIR)
                    fn_base = docex.montar_base_nome_arquivo("Apresentação", cli_raw, None, projeto=projeto, config=cfg)[0]
                    self._send_binary(
                        raw,
                        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                        f"{fn_base}.pptx",
                    )
                else:
                    raw = apexp.gerar_apresentacao_pdf(projeto, cfg, "", APP_DIR)
                    fn_base = docex.montar_base_nome_arquivo("Apresentação", cli_raw, None, projeto=projeto, config=cfg)[0]
                    self._send_binary(raw, "application/pdf", f"{fn_base}.pdf")
                return

            if path == "/api/orcamento-ia":
                projeto = body.get("projeto") or {}
                cfg = _merge_config(body.get("config"))
                try:
                    res = orcia.gerar_orcamento_ia(projeto, cfg, "", APP_DIR)
                    self._send_json(res, 200)
                except ValueError as ve:
                    code = "NO_API_KEY" if "chave" in str(ve).lower() else "IA_VALUE_ERROR"
                    self._send_json({"ok": False, "code": code, "error": str(ve)}, 400)
                return

            if path == "/api/testar-ia":
                api_key = str(body.get("apiKey") or "").strip()
                modelo = str(body.get("modelo") or "gemini-2.5-flash").strip()
                res = orcia.testar_chave_gemini(api_key, modelo)
                self._send_json(res, 200 if res.get("ok") else 400)
                return

            if path == "/api/importar-promob-upload":
                import gerar_projeto as gp

                sav_files_in = body.get("savFiles")
                sav_items: list[tuple[str, str]] = []
                if isinstance(sav_files_in, list) and sav_files_in:
                    for idx, it in enumerate(sav_files_in, start=1):
                        if not isinstance(it, dict):
                            continue
                        nm = str(it.get("name") or it.get("savName") or f"projeto_{idx}.sav")
                        b64 = str(it.get("base64") or it.get("savBase64") or "")
                        if b64:
                            sav_items.append((nm, b64))
                else:
                    sav_name = str(body.get("savName") or "projeto.sav")
                    sav_b64 = str(body.get("savBase64") or "")
                    if sav_b64:
                        sav_items.append((sav_name, sav_b64))

                prints_meta = body.get("prints") or []
                cliente = str(body.get("cliente") or "").strip()
                orc_itens = body.get("orcamentoItens")
                ambiente_filtro = str(body.get("ambienteFiltro") or "").strip() or None
                apenas_prints = bool(body.get("apenasPrintsDosAmbientes", False))

                if not sav_items:
                    self._send_json({"ok": False, "error": "Envie pelo menos um arquivo .sav ou .promob."}, 400)
                    return

                with tempfile.TemporaryDirectory(prefix="promob_cloud_") as tmpdir:
                    tmp_path = Path(tmpdir)
                    savs_dir = tmp_path / "savs"
                    savs_dir.mkdir(exist_ok=True)
                    sav_paths: list[str] = []
                    used_names: set[str] = set()
                    for idx, (nm, b64) in enumerate(sav_items, start=1):
                        if "," in b64:
                            b64 = b64.split(",", 1)[1]
                        safe_nm = _safe_filename(nm, f"projeto_{idx}.sav")
                        stem = Path(safe_nm).stem
                        ext = Path(safe_nm).suffix or ".sav"
                        cand_nm = safe_nm
                        n_dup = 2
                        while cand_nm.lower() in used_names:
                            cand_nm = f"{stem}_{n_dup}{ext}"
                            n_dup += 1
                        used_names.add(cand_nm.lower())
                        sav_file = savs_dir / cand_nm
                        sav_file.write_bytes(base64.b64decode(b64))
                        sav_paths.append(str(sav_file))

                    prints_dir = tmp_path / "prints"
                    prints_dir.mkdir(exist_ok=True)
                    src_by_name: dict[str, str] = {}
                    for pm in prints_meta:
                        pname = _safe_filename(pm.get("nome") or "print.png", "print.png")
                        psrc = str(pm.get("src") or "").strip()
                        raw_img = cm.fetch_media_bytes(psrc, "", APP_DIR)
                        if raw_img:
                            (prints_dir / pname).write_bytes(raw_img)
                            src_by_name[pname.lower()] = psrc

                    gerado, resumo = gp.gerar_projeto(
                        pasta_cliente=tmp_path,
                        sav_arg=sav_paths,
                        prints_arg=str(prints_dir) if prints_meta else None,
                        orcamento_itens=orc_itens,
                        cliente_override=cliente or None,
                        salvar_em_disco=False,
                        retornar_projeto=True,
                        ambiente_filtro=ambiente_filtro,
                        apenas_prints_dos_ambientes=apenas_prints,
                    )
                    pranchas = gerado.get("pranchas") or []
                    for pr in pranchas:
                        fundo = pr.get("fundo") or {}
                        fn_cand = Path(str(fundo.get("nome") or fundo.get("src") or "")).name.lower()
                        if fn_cand and fn_cand in src_by_name:
                            fundo["src"] = src_by_name[fn_cand]
                    self._send_json({
                        "ok": True,
                        "pranchas": pranchas,
                        "cliente": gerado.get("cliente") or cliente,
                        "resumo": resumo,
                    })
                return

            if path == "/api/importar-orcamento-arquivo":
                filename = str(body.get("filename") or "orcamento.xlsx")
                b64 = str(body.get("dataBase64") or "").strip()
                if "," in b64:
                    b64 = b64.split(",", 1)[1].strip()
                if not b64:
                    self._send_json({"ok": False, "error": "Arquivo vazio ou inválido."}, 400)
                    return
                try:
                    raw = base64.b64decode(b64)
                except Exception:
                    self._send_json({"ok": False, "error": "Não foi possível decodificar o arquivo enviado."}, 400)
                    return
                res = orcimp.importar_orcamento_arquivo(raw, filename)
                self._send_json(res)
                return

            self._send_json({"ok": False, "error": f"Rota não encontrada: {path}"}, 404)
        except Exception as exc:
            self._send_json({"ok": False, "error": str(exc)}, 500)
        finally:
            cm.reset_request_bearer_token(ctx_tok)
