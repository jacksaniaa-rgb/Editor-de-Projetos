#!/usr/bin/env python3
"""
Servidor Local — Editor de Detalhamento
Serve a interface offline, carrega/salva projeto.json na pasta do cliente,
otimiza miniaturas/imagens e exporta PDF A4 paisagem seletivo de alta resolução.
"""

import argparse
import base64
import datetime
import hashlib
import io
import json
import mimetypes
import os
import re
import socket
import subprocess
import sys
import threading
import urllib.parse
import uuid
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pymupdf
from PIL import Image

import documentos_export as docexp
import apresentacao_export as apexp
import orcamento_ia as orcia
import orcamento_import as orcimp

APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = (APP_DIR / "static").resolve()
HTML_PATH = APP_DIR / "editor_detalhamento.html"
LAST_PROJECT_FILE = APP_DIR / "ultimo_projeto.txt"
RECENT_PROJECTS_FILE = APP_DIR / "projetos_recentes.json"
COMISSOES_LOCAL_FILE = APP_DIR / "comissoes_local.json"
ATIVIDADES_LOCAL_FILE = APP_DIR / "atividades_local.json"

DEFAULT_EMPRESAS_COMISSAO = [
    "DF Móveis Planejado",
    "Studio G Móveis Planejado",
    "Marcenaria Detalhe",
    "Wendy-Projetos",
    "Serviço de Design-Jack",
]


def _seed_comissoes_dezembro() -> list[dict]:
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    return [
        {
            "id": str(uuid.uuid5(uuid.NAMESPACE_DNS, "studioplano-com-2026-12-lazaro")),
            "user_id": "10ae4274-48c4-49a3-a0e8-ae6bc3b23896",
            "vendedor_nome": "Jacksania",
            "projeto_id": None,
            "data_venda": "01/12/2026",
            "ano_venda": 2026,
            "mes_venda": 12,
            "ano_recebimento": 2027,
            "mes_recebimento": 1,
            "cliente": "Lazaro e Leticia",
            "empresa": "DF Móveis Planejado",
            "valor_pedido": 116000.00,
            "percentual": 2.50,
            "valor_comissao": 2900.00,
            "status": "a_receber",
            "observacoes": "Importado da planilha 2026 (Dezembro)",
            "criado_em": now_iso,
            "atualizado_em": now_iso,
        },
        {
            "id": str(uuid.uuid5(uuid.NAMESPACE_DNS, "studioplano-com-2026-12-pronto-odonto")),
            "user_id": "10ae4274-48c4-49a3-a0e8-ae6bc3b23896",
            "vendedor_nome": "Jacksania",
            "projeto_id": None,
            "data_venda": "01/12/2026",
            "ano_venda": 2026,
            "mes_venda": 12,
            "ano_recebimento": 2027,
            "mes_recebimento": 1,
            "cliente": "pronto odonto",
            "empresa": "DF Móveis Planejado",
            "valor_pedido": 17500.00,
            "percentual": 2.00,
            "valor_comissao": 350.00,
            "status": "a_receber",
            "observacoes": "Importado da planilha 2026 (Dezembro)",
            "criado_em": now_iso,
            "atualizado_em": now_iso,
        },
    ]


def _carregar_comissoes_local() -> list[dict]:
    if not COMISSOES_LOCAL_FILE.exists():
        seed = _seed_comissoes_dezembro()
        COMISSOES_LOCAL_FILE.write_text(json.dumps(seed, ensure_ascii=False, indent=2), encoding="utf-8")
        return seed
    try:
        data = json.loads(COMISSOES_LOCAL_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _salvar_comissoes_local(items: list[dict]) -> None:
    COMISSOES_LOCAL_FILE.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def _carregar_atividades_local() -> list[dict]:
    if not ATIVIDADES_LOCAL_FILE.exists():
        return []
    try:
        data = json.loads(ATIVIDADES_LOCAL_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _salvar_atividades_local(items: list[dict]) -> None:
    ATIVIDADES_LOCAL_FILE.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")

PDF_JOBS_LOCK = threading.Lock()
PDF_JOBS: dict[str, dict] = {}

MM_TO_PT = 72.0 / 25.4
PAGE_W_MM = 297.0
PAGE_H_MM = 210.0
PAGE_W_PT = PAGE_W_MM * MM_TO_PT
PAGE_H_PT = PAGE_H_MM * MM_TO_PT

ARIAL_REG = r"C:\Windows\Fonts\arial.ttf"
ARIAL_BOLD = r"C:\Windows\Fonts\arialbd.ttf"

FONT_FILES = {
    ("Arial", False): r"C:\Windows\Fonts\arial.ttf",
    ("Arial", True): r"C:\Windows\Fonts\arialbd.ttf",
    ("Calibri", False): r"C:\Windows\Fonts\calibri.ttf",
    ("Calibri", True): r"C:\Windows\Fonts\calibrib.ttf",
    ("Segoe UI", False): r"C:\Windows\Fonts\segoeui.ttf",
    ("Segoe UI", True): r"C:\Windows\Fonts\segoeuib.ttf",
    ("Roboto", False): r"C:\Windows\Fonts\arial.ttf",
    ("Roboto", True): r"C:\Windows\Fonts\arialbd.ttf",
    ("Helvetica", False): r"C:\Windows\Fonts\arial.ttf",
    ("Helvetica", True): r"C:\Windows\Fonts\arialbd.ttf",
}

FONT_CACHE: dict[tuple[str, bool], tuple[str, pymupdf.Font, str | None]] = {}


def get_pdf_font(family: str = "Arial", bold: bool = False) -> tuple[str, pymupdf.Font, str | None]:
    fam = family if (family, bold) in FONT_FILES else "Arial"
    key = (fam, bool(bold))
    if key in FONT_CACHE:
        return FONT_CACHE[key]
    fpath = FONT_FILES.get(key)
    if not fpath or not Path(fpath).exists():
        fpath = ARIAL_BOLD if bold else ARIAL_REG
    if Path(fpath).exists():
        alias = f"F_{re.sub(r'[^A-Za-z0-9]', '', fam)}_{'B' if bold else 'R'}"
        fobj = pymupdf.Font(fontfile=fpath)
        FONT_CACHE[key] = (alias, fobj, fpath)
    else:
        alias = "hebo" if bold else "helv"
        fobj = pymupdf.Font(alias)
        FONT_CACHE[key] = (alias, fobj, None)
    return FONT_CACHE[key]


def ensure_page_font(page: pymupdf.Page, inserted_aliases: set[str], family: str = "Arial", bold: bool = False) -> tuple[str, pymupdf.Font]:
    alias, fobj, fpath = get_pdf_font(family, bold)
    if fpath and alias not in inserted_aliases:
        page.insert_font(fontname=alias, fontfile=fpath)
        inserted_aliases.add(alias)
    return alias, fobj


class EditorState:
    def __init__(self, initial_project: Path | None = None):
        self.lock = threading.Lock()
        self.project_path: Path | None = initial_project
        self.project_dir: Path | None = initial_project.parent if initial_project else None
        self.cache_dir = APP_DIR / "_cache"
        self.cache_dir.mkdir(exist_ok=True)


STATE = EditorState()


def _ler_resumo_projeto_arquivo(proj_path: Path, projeto_cache: dict | None = None) -> dict:
    info = {
        "path": str(proj_path),
        "pastaProjeto": str(proj_path.parent),
        "cliente": proj_path.parent.name,
        "empresa": "",
        "existe": proj_path.exists() and proj_path.is_file(),
        "slidesCount": 0,
        "orcamentoCount": 0,
        "pranchasCount": 0,
        "atualizadoEm": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"),
    }
    data = projeto_cache
    if data is None and info["existe"]:
        try:
            data = json.loads(proj_path.read_text(encoding="utf-8"))
        except Exception:
            data = None
    if isinstance(data, dict):
        orc = data.get("orcamento") or {}
        con = data.get("contrato") or {}
        ap = data.get("apresentacao") or {}
        cli = str(orc.get("cliente") or data.get("cliente") or con.get("nome") or "").strip()
        if cli:
            info["cliente"] = cli
        emp_val = str(data.get("empresa") or "").strip()
        if emp_val:
            info["empresa"] = emp_val
        if data.get("pastaProjeto"):
            info["pastaProjeto"] = str(data.get("pastaProjeto"))
        info["slidesCount"] = len(ap.get("paginas") or [])
        info["orcamentoCount"] = len(orc.get("itens") or [])
        info["pranchasCount"] = len(data.get("pranchas") or [])
    if info["existe"]:
        try:
            mt = datetime.datetime.fromtimestamp(proj_path.stat().st_mtime)
            info["atualizadoEm"] = mt.strftime("%Y-%m-%d %H:%M")
        except Exception:
            pass
    return info


def carregar_projetos_recentes() -> list[dict]:
    itens: list[dict] = []
    if RECENT_PROJECTS_FILE.exists():
        try:
            raw = json.loads(RECENT_PROJECTS_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                itens = [x for x in raw if isinstance(x, dict) and x.get("path")]
        except Exception:
            itens = []

    # Semeadura inicial transparente a partir de ultimo_projeto.txt / STATE
    if not itens:
        seeds: list[Path] = []
        if STATE.project_path and STATE.project_path.exists():
            seeds.append(STATE.project_path.resolve())
        if LAST_PROJECT_FILE.exists():
            try:
                cand = Path(LAST_PROJECT_FILE.read_text(encoding="utf-8").strip())
                if cand.exists():
                    seeds.append(cand.resolve())
            except Exception:
                pass
        vistos = set()
        for sp in seeds:
            k = str(sp).lower()
            if k in vistos:
                continue
            vistos.add(k)
            itens.append(_ler_resumo_projeto_arquivo(sp))
        if itens:
            try:
                RECENT_PROJECTS_FILE.write_text(json.dumps(itens, ensure_ascii=False, indent=2), encoding="utf-8")
            except Exception:
                pass

    enriquecidos = []
    vistos = set()
    for it in itens:
        p = Path(it["path"])
        try:
            p_res = p.resolve()
        except Exception:
            p_res = p
        key = str(p_res).lower()
        if key in vistos:
            continue
        vistos.add(key)
        resumo = _ler_resumo_projeto_arquivo(p_res)
        if not resumo["existe"] and it.get("cliente"):
            resumo["cliente"] = it.get("cliente")
        enriquecidos.append(resumo)
    return enriquecidos


def registrar_projeto_recente(proj_path: Path, projeto: dict | None = None):
    try:
        p_res = proj_path.resolve()
    except Exception:
        p_res = proj_path
    atual = carregar_projetos_recentes()
    novo = _ler_resumo_projeto_arquivo(p_res, projeto)
    key_novo = str(p_res).lower()
    filtrado = [it for it in atual if str(it.get("path", "")).lower() != key_novo]
    lista = [novo] + filtrado
    lista = lista[:30]
    try:
        RECENT_PROJECTS_FILE.write_text(json.dumps(lista, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def remover_projeto_recente(path_str: str):
    atual = carregar_projetos_recentes()
    alvo = os.path.normcase(os.path.abspath(path_str)) if path_str else ""
    nova = [it for it in atual if os.path.normcase(os.path.abspath(it.get("path", ""))) != alvo]
    RECENT_PROJECTS_FILE.write_text(json.dumps(nova, ensure_ascii=False, indent=2), encoding="utf-8")


def resolve_request_project_dir(qs: dict, body: dict | None = None) -> Path | None:
    cands: list[str] = []
    if qs:
        for k in ("projectDir", "pastaProjeto"):
            v = (qs.get(k) or [""])[0].strip()
            if v:
                cands.append(v)
        v_p = (qs.get("projeto") or [""])[0].strip()
        if v_p:
            cands.append(str(Path(v_p).parent if v_p.lower().endswith(".json") else Path(v_p)))
    if body:
        for k in ("projectDir", "pastaProjeto"):
            v = str(body.get(k) or "").strip()
            if v:
                cands.append(v)
        v_pp = str(body.get("projectPath") or "").strip()
        if v_pp:
            cands.append(str(Path(v_pp).parent))
        proj = body.get("projeto")
        if isinstance(proj, dict) and proj.get("pastaProjeto"):
            cands.append(str(proj.get("pastaProjeto")).strip())
    for c in cands:
        try:
            p = Path(c).resolve()
            if p.exists() and p.is_dir():
                return p
        except Exception:
            continue
    with STATE.lock:
        return STATE.project_dir


def _escolher_dialogo_tk(kind: str, initial_dir: str = "", title: str = "", filetypes=None):
    payload = json.dumps({
        "kind": kind,
        "initialdir": initial_dir if initial_dir and os.path.isdir(initial_dir) else "",
        "title": title or ("Selecionar pasta" if kind == "dir" else "Selecionar arquivo"),
        "filetypes": filetypes or [["Todos os arquivos", "*.*"]],
    })
    script = (
        "import json, sys, tkinter as tk\n"
        "from tkinter import filedialog\n"
        "cfg = json.loads(sys.argv[1])\n"
        "root = tk.Tk()\n"
        "root.withdraw()\n"
        "root.attributes('-topmost', True)\n"
        "if cfg['kind'] == 'dir':\n"
        "    res = filedialog.askdirectory(title=cfg['title'], initialdir=cfg['initialdir'] or None)\n"
        "    print(res or '')\n"
        "elif cfg['kind'] == 'files':\n"
        "    ft = [tuple(x) for x in cfg['filetypes']]\n"
        "    res = filedialog.askopenfilenames(title=cfg['title'], initialdir=cfg['initialdir'] or None, filetypes=ft)\n"
        "    print(json.dumps(list(res)) if res else '[]')\n"
        "else:\n"
        "    ft = [tuple(x) for x in cfg['filetypes']]\n"
        "    res = filedialog.askopenfilename(title=cfg['title'], initialdir=cfg['initialdir'] or None, filetypes=ft)\n"
        "    print(res or '')\n"
        "root.destroy()\n"
    )
    proc = subprocess.run([sys.executable, "-c", script, payload], capture_output=True, text=True, timeout=120)
    out = (proc.stdout or "").strip()
    if kind == "files":
        try:
            vals = json.loads(out) if out else []
            return [str(v) for v in vals if v]
        except Exception:
            return []
    return out


def mm(val: float) -> float:
    return float(val) * MM_TO_PT


def hex_to_rgb01(hex_str: str, default=(0.90, 0.22, 0.21)) -> tuple[float, float, float]:
    s = (hex_str or "").strip().lstrip("#")
    if len(s) == 6:
        try:
            return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)
        except ValueError:
            pass
    return default


def resolve_asset_bytes(src: str, base_dir: Path | None) -> tuple[bytes | None, str]:
    """Resolve dataURL, caminho relativo à base_dir ou caminho absoluto existente."""
    if not src:
        return None, ""
    if src.startswith("data:"):
        try:
            header, b64 = src.split(",", 1)
            mime = header.split(";")[0].replace("data:", "")
            return base64.b64decode(b64), mime
        except Exception:
            return None, ""

    candidates = []
    p = Path(src)
    if p.is_absolute():
        candidates.append(p)
    elif base_dir:
        candidates.append((base_dir / src).resolve())
    candidates.append((APP_DIR / src).resolve())

    for c in candidates:
        if c.exists() and c.is_file():
            mime, _ = mimetypes.guess_type(str(c))
            return c.read_bytes(), mime or "image/png"
    return None, ""


def resolve_asset_path(src: str, base_dir: Path | None) -> Path | None:
    if not src or src.startswith("data:"):
        return None
    p = Path(src)
    if p.is_absolute() and p.exists() and p.is_file():
        return p
    if base_dir:
        rel = (base_dir / src).resolve()
        if rel.exists() and rel.is_file():
            return rel
    app_rel = (APP_DIR / src).resolve()
    if app_rel.exists() and app_rel.is_file():
        return app_rel
    return None


def get_cached_image_bytes(src_path: Path, max_dim: int, mode: str) -> tuple[bytes, str]:
    """Gera versão redimensionada com nitidez e cache em disco para evitar lentidão em prints 6K."""
    st = src_path.stat()
    key_raw = f"{src_path}|{st.st_mtime_ns}|{st.st_size}|{max_dim}|{mode}"
    key = hashlib.sha1(key_raw.encode("utf-8")).hexdigest()
    has_alpha_ext = src_path.suffix.lower() == ".png"

    for ext, mime in ((".png", "image/png"), (".jpg", "image/jpeg")):
        cp = STATE.cache_dir / f"{key}{ext}"
        if cp.exists():
            return cp.read_bytes(), mime

    with Image.open(src_path) as im:
        has_alpha = has_alpha_ext and ("A" in im.getbands() or im.mode == "P")
        if has_alpha:
            im = im.convert("RGBA")
            # Verifica se realmente tem transparência
            extrema = im.getextrema()[3]
            if extrema[0] == 255 and extrema[1] == 255:
                has_alpha = False
                im = im.convert("RGB")
        else:
            im = im.convert("RGB")

        w, h = im.size
        if max(w, h) > max_dim:
            scale = max_dim / max(w, h)
            im = im.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        if has_alpha:
            im.save(buf, format="PNG", optimize=True)
            data = buf.getvalue()
            (STATE.cache_dir / f"{key}.png").write_bytes(data)
            return data, "image/png"
        else:
            q = 82 if mode == "thumb" else 92
            im.save(buf, format="JPEG", quality=q, optimize=True)
            data = buf.getvalue()
            (STATE.cache_dir / f"{key}.jpg").write_bytes(data)
            return data, "image/jpeg"


def prepare_overlay_png(raw_bytes: bytes, opacity: float, rotation_deg: float, box_w_mm: float, box_h_mm: float):
    """
    Aplica opacidade no canal alfa e rotaciona imagem RGBA preservando centro e escala exata
    equivalente ao SVG rotate(deg, cx, cy).
    Retorna (png_bytes, rect_mm_tuple).
    """
    with Image.open(io.BytesIO(raw_bytes)) as im:
        im = im.convert("RGBA")
        w_px, h_px = im.size
        # Limite de segurança para overlays gigantes sem perda visual em 300dpi
        if max(w_px, h_px) > 2200:
            sc = 2200.0 / max(w_px, h_px)
            im = im.resize((max(1, int(w_px * sc)), max(1, int(h_px * sc))), Image.Resampling.LANCZOS)

        op = max(0.0, min(1.0, float(opacity)))
        if op < 0.999:
            r, g, b, a = im.split()
            a = a.point(lambda p: int(p * op))
            im = Image.merge("RGBA", (r, g, b, a))

        rot = float(rotation_deg or 0.0) % 360.0
        if abs(rot) > 0.01:
            # PIL rotate é anti-horário; SVG rotate é horário
            rad = abs(rot) * 3.141592653589793 / 180.0
            cos_a = abs(__import__("math").cos(rad))
            sin_a = abs(__import__("math").sin(rad))
            new_w_mm = box_w_mm * cos_a + box_h_mm * sin_a
            new_h_mm = box_w_mm * sin_a + box_h_mm * cos_a
            im = im.rotate(-rot, resample=Image.Resampling.BICUBIC, expand=True)
        else:
            new_w_mm, new_h_mm = box_w_mm, box_h_mm

        buf = io.BytesIO()
        im.save(buf, format="PNG")
        return buf.getvalue(), new_w_mm, new_h_mm


def wrap_lines(text: str, font_obj: pymupdf.Font, font_pt: float, max_w_pt: float) -> list[str]:
    paragraphs = (text or "").splitlines() or [""]
    lines = []
    for para in paragraphs:
        words = para.split(" ")
        cur = ""
        for w in words:
            cand = f"{cur} {w}".strip() if cur else w
            if font_obj.text_length(cand, fontsize=font_pt) <= max_w_pt or not cur:
                cur = cand
            else:
                lines.append(cur)
                cur = w
        if cur or not words:
            lines.append(cur)
    return lines


def gerar_pdf_bytes(projeto: dict, ids_selecionadas: list[str] | None = None, progress_cb=None) -> bytes:
    """Gera PDF vetorial A4 paisagem apenas das pranchas selecionadas."""
    import math

    pasta_proj = Path(projeto.get("pastaProjeto", "")) if projeto.get("pastaProjeto") else STATE.project_dir
    pranchas = projeto.get("pranchas", [])
    if ids_selecionadas:
        id_set = set(ids_selecionadas)
        alvo = [p for p in pranchas if p.get("id") in id_set]
    else:
        alvo = [p for p in pranchas if p.get("selecionada", True)]
    if not alvo and pranchas:
        alvo = pranchas[:1]

    doc = pymupdf.open()
    logo_cfg = projeto.get("logo") or {}
    logo_bytes, _ = resolve_asset_bytes(logo_cfg.get("src", ""), pasta_proj)
    logo_bg = hex_to_rgb01(logo_cfg.get("bgColor", "#545454"), (0.33, 0.33, 0.33))
    total = len(alvo)

    for idx_page, prancha in enumerate(alvo):
        if progress_cb:
            progress_cb(idx_page, total)
        page = doc.new_page(width=PAGE_W_PT, height=PAGE_H_PT)
        inserted_fonts: set[str] = set()

        # Fundo branco da folha
        page.draw_rect(pymupdf.Rect(0, 0, PAGE_W_PT, PAGE_H_PT), color=None, fill=(1, 1, 1))

        # 1) Imagem de fundo (com cap de 3508px para 300dpi nítido e rápido)
        fundo = prancha.get("fundo") or {}
        bg_src = fundo.get("src", "")
        fit = fundo.get("fit") or {"x": 5.5, "y": 2.5, "w": 286.0, "h": 170.5}
        bg_path = resolve_asset_path(bg_src, pasta_proj)
        if bg_path:
            bg_bytes, _ = get_cached_image_bytes(bg_path, 3508, "pdf")
        else:
            bg_bytes, _ = resolve_asset_bytes(bg_src, pasta_proj)

        if bg_bytes:
            rect_bg = pymupdf.Rect(
                mm(fit["x"]), mm(fit["y"]),
                mm(fit["x"] + fit["w"]), mm(fit["y"] + fit["h"]),
            )
            page.insert_image(rect_bg, stream=bg_bytes, keep_proportion=False)

        def draw_overlays(target_z: str):
            for ov in prancha.get("overlays", []):
                if ov.get("zOrder", "below_cotas") != target_z:
                    continue
                ov_bytes, _ = resolve_asset_bytes(ov.get("src", ""), pasta_proj)
                if not ov_bytes:
                    continue
                ow = float(ov.get("w", 20))
                oh = float(ov.get("h", 20))
                ox = float(ov.get("x", 20))
                oy = float(ov.get("y", 20))
                cx = ox + ow / 2.0
                cy = oy + oh / 2.0
                png_b, nw, nh = prepare_overlay_png(
                    ov_bytes,
                    float(ov.get("opacity", 1.0)),
                    float(ov.get("rotation", 0.0)),
                    ow,
                    oh,
                )
                ov_rect = pymupdf.Rect(
                    mm(cx - nw / 2.0), mm(cy - nh / 2.0),
                    mm(cx + nw / 2.0), mm(cy + nh / 2.0),
                )
                page.insert_image(ov_rect, stream=png_b, keep_proportion=False)

        # 2) Overlays atrás das cotas
        draw_overlays("below_cotas")

        # 3) Cotas vetoriais nativas
        for c in prancha.get("cotas", []):
            x1, y1 = float(c.get("x1", 20)), float(c.get("y1", 20))
            x2, y2 = float(c.get("x2", 60)), float(c.get("y2", 20))
            texto = str(c.get("texto", "")).strip()
            font_mm = float(c.get("fontSize", 3.5))
            font_pt = font_mm * MM_TO_PT
            font_fam = str(c.get("fontFamily", "Arial"))
            font_bold = c.get("fontBold", True) is not False
            c_alias, c_fobj = ensure_page_font(page, inserted_fonts, font_fam, font_bold)
            tick = float(c.get("tickSize", 1.3))
            cor = hex_to_rgb01(c.get("cor", "#E53935"))

            dx, dy = x2 - x1, y2 - y1
            L = math.hypot(dx, dy)
            if L < 0.2:
                L = 0.2
                dx, dy = 0.2, 0.0
            ux, uy = dx / L, dy / L
            nx, ny = -uy, ux

            # Linha principal + 2 terminadores perpendiculares
            page.draw_line(pymupdf.Point(mm(x1), mm(y1)), pymupdf.Point(mm(x2), mm(y2)), color=cor, width=1.25)
            page.draw_line(
                pymupdf.Point(mm(x1 - nx * tick), mm(y1 - ny * tick)),
                pymupdf.Point(mm(x1 + nx * tick), mm(y1 + ny * tick)),
                color=cor, width=1.25,
            )
            page.draw_line(
                pymupdf.Point(mm(x2 - nx * tick), mm(y2 - ny * tick)),
                pymupdf.Point(mm(x2 + nx * tick), mm(y2 + ny * tick)),
                color=cor, width=1.25,
            )

            # Ângulo legível (nunca de cabeça para baixo)
            ang = math.degrees(math.atan2(dy, dx))
            if ang > 90:
                ang -= 180
            elif ang <= -90:
                ang += 180

            tw_pt = c_fobj.text_length(texto, fontsize=font_pt)
            pad_x_mm = 0.9
            pad_y_mm = 0.55
            pill_w_mm = (tw_pt / MM_TO_PT) + pad_x_mm * 2.0
            pill_h_mm = font_mm + pad_y_mm * 2.0

            cx = 0.5 * (x1 + x2)
            cy = 0.5 * (y1 + y2)
            if L < pill_w_mm + 2.8:
                # Deslocamento perpendicular para cotas pequenas (15, 18, 30)
                perp_off = 3.4
                rad_ang = math.radians(ang)
                lnx, lny = math.sin(rad_ang), -math.cos(rad_ang)
                cx += lnx * perp_off
                cy += lny * perp_off

            # Desenha pill branco rotacionado via polígono fechado
            rad = math.radians(ang)
            ca, sa = math.cos(rad), math.sin(rad)
            hw, hh = pill_w_mm / 2.0, pill_h_mm / 2.0
            corners = [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
            poly = [
                pymupdf.Point(mm(cx + px * ca - py * sa), mm(cy + px * sa + py * ca))
                for px, py in corners
            ]
            page.draw_polyline(poly + [poly[0]], color=None, fill=(1, 1, 1), closePath=True)

            # Texto centralizado no pill usando morph para rotação exata pelo centro
            pivot = pymupdf.Point(mm(cx), mm(cy))
            start_pt = pymupdf.Point(mm(cx) - tw_pt / 2.0, mm(cy) + font_pt * 0.35)
            page.insert_text(
                start_pt,
                texto,
                fontname=c_alias,
                fontsize=font_pt,
                color=(0, 0, 0),
                morph=(pivot, pymupdf.Matrix(-ang)),
            )

        # 4) Chamadas vetoriais nativas
        for ch in prancha.get("chamadas", []):
            bx = float(ch.get("boxX", 50))
            by = float(ch.get("boxY", 50))
            bw = float(ch.get("boxW", 32))
            bh = float(ch.get("boxH", 8))
            tx = float(ch.get("targetX", bx + bw / 2.0))
            ty = float(ch.get("targetY", by - 10.0))
            texto = str(ch.get("texto", "")).strip()
            font_mm = float(ch.get("fontSize", 3.1))
            font_pt = font_mm * MM_TO_PT
            font_fam = str(ch.get("fontFamily", "Arial"))
            font_bold = ch.get("fontBold", True) is not False
            ch_alias, ch_fobj = ensure_page_font(page, inserted_fonts, font_fam, font_bold)
            cor = hex_to_rgb01(ch.get("cor", "#E53935"))

            # Borda mais próxima da caixa para ancorar linha apontadora
            edge_x = max(bx, min(bx + bw, tx))
            edge_y = max(by, min(by + bh, ty))
            if bx <= tx <= bx + bw and by <= ty <= by + bh:
                edge_x, edge_y = bx + bw / 2.0, by

            page.draw_line(pymupdf.Point(mm(edge_x), mm(edge_y)), pymupdf.Point(mm(tx), mm(ty)), color=cor, width=1.15)
            page.draw_circle(pymupdf.Point(mm(tx), mm(ty)), mm(0.95), color=cor, fill=cor)

            inner_w_pt = max(10.0, mm(bw - 2.4))
            lines = wrap_lines(texto, ch_fobj, font_pt, inner_w_pt)
            bh = max(bh, len(lines) * (font_mm * 1.25) + 2.4)
            rect_box = pymupdf.Rect(mm(bx), mm(by), mm(bx + bw), mm(by + bh))
            page.draw_rect(rect_box, color=cor, fill=(1, 1, 1), width=1.0)

            line_h_pt = font_pt * 1.22
            total_txt_h = len(lines) * line_h_pt
            start_y_pt = mm(by + bh / 2.0) - total_txt_h / 2.0 + font_pt * 0.85
            for idx, ln in enumerate(lines):
                lw_pt = ch_fobj.text_length(ln, fontsize=font_pt)
                lx_pt = mm(bx + bw / 2.0) - lw_pt / 2.0
                ly_pt = start_y_pt + idx * line_h_pt
                page.insert_text(
                    pymupdf.Point(lx_pt, ly_pt),
                    ln, fontname=ch_alias, fontsize=font_pt, color=(0, 0, 0)
                )

        # 5) Overlays acima das cotas (se o usuário escolher)
        draw_overlays("above_cotas")

        # 6) Carimbo padronizado (SEM numeração de prancha e SEM revisão)
        cx, cy, cw, ch_h = 5.5, 175.0, 286.0, 30.5
        w_logo = 50.5
        w_mid = 89.5
        w_obs = cw - w_logo - w_mid  # 146.0

        rect_logo = pymupdf.Rect(mm(cx), mm(cy), mm(cx + w_logo), mm(cy + ch_h))
        page.draw_rect(rect_logo, color=None, fill=logo_bg)
        if logo_bytes:
            pad_l = 2.0
            rect_l_img = pymupdf.Rect(
                mm(cx + pad_l), mm(cy + 1.5),
                mm(cx + w_logo - pad_l), mm(cy + ch_h - 1.5),
            )
            page.insert_image(rect_l_img, stream=logo_bytes, keep_proportion=True)

        car = prancha.get("carimbo") or {}
        cli_txt = str(car.get("cliente", "")).strip()
        amb_txt = str(car.get("ambiente", "")).strip()
        obs_txt = str(car.get("obs", "")).strip()
        car_fam = str(car.get("fontFamily", "Arial"))
        car_alias, car_fobj = ensure_page_font(page, inserted_fonts, car_fam, False)

        x_mid = cx + w_logo
        rect_mid = pymupdf.Rect(mm(x_mid), mm(cy), mm(x_mid + w_mid), mm(cy + ch_h))
        page.draw_rect(rect_mid, color=(0, 0, 0), fill=(1, 1, 1), width=0.75)

        lbl_pt = float(car.get("infoFontPt", 10.0) or 10.0)
        # Cliente e Ambiente aproximados verticalmente e centralizados no bloco
        lbl_c = "Cliente:"
        px_m = mm(x_mid + 3.0)
        py_c = mm(cy + 11.2)
        page.insert_text(pymupdf.Point(px_m, py_c), lbl_c, fontname=car_alias, fontsize=lbl_pt, color=(0, 0, 0))
        uw_c = car_fobj.text_length(lbl_c, fontsize=lbl_pt)
        page.draw_line(pymupdf.Point(px_m, py_c + 1.4), pymupdf.Point(px_m + uw_c, py_c + 1.4), color=(0, 0, 0), width=0.6)
        cli_val_x = px_m + uw_c + mm(2.2)
        cli_lines = wrap_lines(cli_txt, car_fobj, lbl_pt, max(20.0, mm(x_mid + w_mid - 2.5) - cli_val_x))
        page.insert_text(pymupdf.Point(cli_val_x, py_c), cli_lines[0] if cli_lines else "", fontname=car_alias, fontsize=lbl_pt, color=(0, 0, 0))

        # Ambiente
        lbl_a = "Ambiente:"
        py_a = mm(cy + 18.0)
        page.insert_text(pymupdf.Point(px_m, py_a), lbl_a, fontname=car_alias, fontsize=lbl_pt, color=(0, 0, 0))
        uw_a = car_fobj.text_length(lbl_a, fontsize=lbl_pt)
        page.draw_line(pymupdf.Point(px_m, py_a + 1.4), pymupdf.Point(px_m + uw_a, py_a + 1.4), color=(0, 0, 0), width=0.6)
        amb_val_x = px_m + uw_a + mm(2.2)
        amb_lines = wrap_lines(amb_txt, car_fobj, lbl_pt, max(20.0, mm(x_mid + w_mid - 2.5) - amb_val_x))
        for idx, aln in enumerate(amb_lines[:2]):
            page.insert_text(pymupdf.Point(amb_val_x, py_a + idx * (lbl_pt * 1.24)), aln, fontname=car_alias, fontsize=lbl_pt, color=(0, 0, 0))

        # OBS (10.5pt padrão, reduz suavemente só se exceder a altura da caixa)
        x_obs = x_mid + w_mid
        rect_obs = pymupdf.Rect(mm(x_obs), mm(cy), mm(x_obs + w_obs), mm(cy + ch_h))
        page.draw_rect(rect_obs, color=(0, 0, 0), fill=(1, 1, 1), width=0.75)

        obs_pt = float(car.get("obsFontPt", 10.5) or 10.5)
        obs_max_w = mm(w_obs - 5.0)
        obs_lines = wrap_lines(obs_txt, car_fobj, obs_pt, obs_max_w)
        while len(obs_lines) * (obs_pt * 1.22) > mm(ch_h - 4.0) and obs_pt > 6.0:
            obs_pt = max(6.0, obs_pt - 0.35)
            obs_lines = wrap_lines(obs_txt, car_fobj, obs_pt, obs_max_w)
        for idx, oln in enumerate(obs_lines):
            page.insert_text(
                pymupdf.Point(mm(x_obs + 2.6), mm(cy + 5.6) + idx * (obs_pt * 1.22)),
                oln, fontname=car_alias, fontsize=obs_pt, color=(0, 0, 0)
            )
        if progress_cb:
            progress_cb(idx_page + 1, total)

    out_bytes = doc.tobytes(deflate=True)
    doc.close()
    return out_bytes


class EditorHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, obj: dict, status: int = 200):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", 0))
        data = self.rfile.read(length)
        return json.loads(data.decode("utf-8"))

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)

        if parsed.path in ("/", "/editor_detalhamento.html"):
            if not HTML_PATH.exists():
                self.send_error(HTTPStatus.NOT_FOUND, "editor_detalhamento.html nao encontrado")
                return
            raw = HTML_PATH.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return

        if parsed.path == "/favicon.ico":
            fav = STATIC_DIR / "favicon.svg"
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

        if parsed.path == "/manifest.webmanifest":
            mf = STATIC_DIR / "manifest.webmanifest"
            if mf.is_file():
                raw = mf.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/manifest+json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "public, max-age=300")
                self.end_headers()
                self.wfile.write(raw)
                return
            self.send_error(HTTPStatus.NOT_FOUND, "manifest.webmanifest nao encontrado")
            return

        if parsed.path == "/sw.js":
            sw = STATIC_DIR / "sw.js"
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
            self.send_error(HTTPStatus.NOT_FOUND, "sw.js nao encontrado")
            return

        if parsed.path == "/api/status":
            self._send_json({
                "ok": True,
                "mode": "local",
                "app": "StudioPlano",
                "projetoAtual": str(STATE.project_path) if STATE.project_path else "",
                "pastaProjeto": str(STATE.project_dir) if STATE.project_dir else "",
            })
            return

        if parsed.path == "/api/projetos-recentes":
            try:
                self._send_json({"ok": True, "projetos": carregar_projetos_recentes()})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/projeto":
            req_p = qs.get("path", [None])[0]
            with STATE.lock:
                target = Path(req_p) if req_p else STATE.project_path
                if not target or not target.exists():
                    self._send_json({"ok": False, "error": "Nenhum projeto ativo encontrado."}, 404)
                    return
                target = target.resolve()
                STATE.project_path = target
                STATE.project_dir = target.parent
                LAST_PROJECT_FILE.write_text(str(target), encoding="utf-8")
                proj = json.loads(target.read_text(encoding="utf-8"))
            registrar_projeto_recente(target, proj)
            self._send_json({"ok": True, "projeto": proj, "path": str(target)})
            return

        if parsed.path.startswith("/static/"):
            rel_static = urllib.parse.unquote(parsed.path[len("/static/"):]).lstrip("/")
            cand = (STATIC_DIR / rel_static).resolve()
            if not cand.is_relative_to(STATIC_DIR) or not cand.exists() or not cand.is_file():
                self.send_error(HTTPStatus.NOT_FOUND, "Recurso static nao encontrado")
                return
            ext = cand.suffix.lower()
            mime_map = {
                ".css": "text/css; charset=utf-8",
                ".js": "application/javascript; charset=utf-8",
                ".mjs": "application/javascript; charset=utf-8",
                ".svg": "image/svg+xml",
                ".json": "application/json; charset=utf-8",
                ".webmanifest": "application/manifest+json; charset=utf-8",
                ".png": "image/png",
                ".jpg": "image/jpeg",
            }
            mime = mime_map.get(ext, mimetypes.guess_type(str(cand))[0] or "application/octet-stream")
            raw = cand.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(raw)
            return

        if parsed.path == "/api/config":
            cfg = docexp.carregar_config(str(APP_DIR))
            pasta_drive = (cfg.get("drive", {}) or {}).get("pastaBase", "").strip()
            drive_existe = bool(pasta_drive and os.path.isdir(pasta_drive))
            drive_pai_existe = bool(pasta_drive and os.path.isdir(os.path.dirname(pasta_drive)))
            if not isinstance(cfg.get("empresasComissao"), list) or not cfg.get("empresasComissao"):
                cfg["empresasComissao"] = list(DEFAULT_EMPRESAS_COMISSAO)
            self._send_json({
                "ok": True,
                "config": cfg,
                "driveExiste": drive_existe,
                "drivePaiExiste": drive_pai_existe,
            })
            return

        if parsed.path == "/api/comissoes":
            with STATE.lock:
                items = _carregar_comissoes_local()
            self._send_json({"ok": True, "items": items})
            return

        if parsed.path == "/api/atividades":
            with STATE.lock:
                items = _carregar_atividades_local()
            self._send_json({"ok": True, "items": items})
            return

        if parsed.path == "/api/download-arquivo":
            req_p = qs.get("path", [""])[0]
            if not req_p:
                self.send_error(HTTPStatus.BAD_REQUEST, "Caminho ausente")
                return
            try:
                target = Path(req_p).resolve()
                cfg = docexp.carregar_config(str(APP_DIR))
                drive_base = (cfg.get("drive", {}) or {}).get("pastaBase", "").strip()
                req_dir = resolve_request_project_dir(qs)
                allowed_roots = [r.resolve() for r in [req_dir, STATE.project_dir, APP_DIR] if r]
                for it in carregar_projetos_recentes():
                    p_dir = Path(it.get("pastaProjeto") or Path(it["path"]).parent)
                    if p_dir.exists():
                        allowed_roots.append(p_dir.resolve())
                if drive_base and os.path.isdir(drive_base):
                    allowed_roots.append(Path(drive_base).resolve())
                if not any(target == r or target.is_relative_to(r) for r in allowed_roots):
                    self.send_error(HTTPStatus.FORBIDDEN, "Caminho nao permitido")
                    return
                if not target.is_file():
                    self.send_error(HTTPStatus.NOT_FOUND, "Arquivo nao encontrado")
                    return
                raw = target.read_bytes()
                ext = target.suffix.lower()
                mime = {
                    ".pdf": "application/pdf",
                    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                }.get(ext, "application/octet-stream")
                fn_ascii = target.name.encode("ascii", "ignore").decode("ascii") or f"documento{ext}"
                fn_utf8 = urllib.parse.quote(target.name)
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Disposition", f"attachment; filename=\"{fn_ascii}\"; filename*=UTF-8''{fn_utf8}")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
            except Exception as exc:
                self.send_error(HTTPStatus.INTERNAL_SERVER_ERROR, str(exc))
            return

        if parsed.path == "/api/exportar-pdf-status":
            job_id = qs.get("job", [""])[0]
            with PDF_JOBS_LOCK:
                job = PDF_JOBS.get(job_id)
                if not job:
                    self._send_json({"ok": False, "error": "Job não encontrado."}, 404)
                    return
                payload = {
                    "ok": True,
                    "status": job["status"],
                    "done": job["done"],
                    "total": job["total"],
                    "filename": job.get("filename", ""),
                    "savedPath": job.get("savedPath", ""),
                    "driveOk": job.get("driveOk", False),
                    "drivePath": job.get("drivePath", ""),
                    "driveErro": job.get("driveErro", ""),
                    "error": job.get("error", ""),
                }
            self._send_json(payload)
            return

        if parsed.path == "/api/exportar-pdf-download":
            job_id = qs.get("job", [""])[0]
            with PDF_JOBS_LOCK:
                job = PDF_JOBS.get(job_id)
                if not job or job.get("status") != "ready" or not job.get("bytes"):
                    self.send_error(HTTPStatus.NOT_FOUND, "PDF ainda nao esta pronto")
                    return
                pdf_bytes = job["bytes"]
                fname = job.get("filename", "Detalhamento.pdf")
            fn_ascii = fname.encode("ascii", "ignore").decode("ascii") or "Detalhamento.pdf"
            fn_utf8 = urllib.parse.quote(fname)
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Disposition", f"attachment; filename=\"{fn_ascii}\"; filename*=UTF-8''{fn_utf8}")
            self.send_header("Content-Length", str(len(pdf_bytes)))
            self.end_headers()
            self.wfile.write(pdf_bytes)
            return

        if parsed.path == "/api/renders-projeto":
            proj_dir = resolve_request_project_dir(qs)
            if not proj_dir or not proj_dir.exists():
                self._send_json({"ok": True, "pastas": [], "arquivosPromob": []})
                return
            exts = {".png", ".jpg", ".jpeg", ".webp"}
            skip_dirs = {"_editor_assets", "_cache", "__pycache__", ".git"}
            pastas_map: dict[str, list[dict[str, str]]] = {}
            arquivos_promob: list[dict[str, str]] = []

            def nat_key(s: str):
                return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]

            for root_dir, dirs, files in os.walk(proj_dir):
                dirs[:] = sorted([d for d in dirs if d not in skip_dirs and not d.startswith(".")], key=nat_key)
                for fn in sorted(files, key=nat_key):
                    suf = Path(fn).suffix.lower()
                    if suf in (".sav", ".promob"):
                        full_p = os.path.join(root_dir, fn)
                        arquivos_promob.append({
                            "nome": fn,
                            "relPath": os.path.relpath(full_p, proj_dir).replace("\\", "/"),
                            "absPath": full_p,
                        })
                imgs = sorted([f for f in files if Path(f).suffix.lower() in exts], key=nat_key)
                if not imgs:
                    continue
                rel_dir = os.path.relpath(root_dir, proj_dir).replace("\\", "/")
                if rel_dir == ".":
                    rel_dir = "Pasta raiz do projeto"
                pastas_map[rel_dir] = [
                    {
                        "nome": fn,
                        "src": os.path.relpath(os.path.join(root_dir, fn), proj_dir).replace("\\", "/"),
                    }
                    for fn in imgs
                ]
            pastas = [
                {"nome": k, "qtd": len(v), "arquivos": v}
                for k, v in pastas_map.items()
            ]
            self._send_json({"ok": True, "pastas": pastas, "arquivosPromob": arquivos_promob})
            return

        if parsed.path in ("/api/imagem", "/api/thumb"):
            src = qs.get("src", [""])[0]
            mode = qs.get("mode", ["display"])[0]
            proj_dir = resolve_request_project_dir(qs)
            img_path = resolve_asset_path(src, proj_dir)
            if not img_path:
                self.send_error(HTTPStatus.NOT_FOUND, "Imagem nao encontrada")
                return
            if parsed.path == "/api/thumb":
                data, mime = get_cached_image_bytes(img_path, 340, "thumb")
            elif mode == "logo_clean":
                data = apexp.preparar_logo_transparente_png(img_path.read_bytes(), emblema_only=False) or img_path.read_bytes()
                mime = "image/png"
            elif mode == "logo_emblema":
                data = apexp.preparar_logo_transparente_png(img_path.read_bytes(), emblema_only=True) or img_path.read_bytes()
                mime = "image/png"
            elif mode == "orig":
                data = img_path.read_bytes()
                mime, _ = mimetypes.guess_type(str(img_path))
                mime = mime or "image/png"
            else:
                data, mime = get_cached_image_bytes(img_path, 2400, "display")
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "public, max-age=3600")
            self.end_headers()
            self.wfile.write(data)
            return

        self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api/salvar":
            try:
                body = self._read_json_body()
                projeto = body.get("projeto", body)
                req_proj_path = str(body.get("projectPath") or "").strip()
                with STATE.lock:
                    if req_proj_path:
                        target = Path(req_proj_path)
                    elif isinstance(projeto, dict) and projeto.get("pastaProjeto"):
                        target = Path(projeto["pastaProjeto"]) / "projeto.json"
                    else:
                        target = STATE.project_path
                    if not target:
                        self._send_json({"ok": False, "error": "Caminho de destino não definido."}, 400)
                        return
                    target = target.resolve()
                    target.parent.mkdir(parents=True, exist_ok=True)
                    if target.exists():
                        bak = target.with_suffix(".json.bak")
                        bak.write_bytes(target.read_bytes())
                    target.write_text(json.dumps(projeto, ensure_ascii=False, indent=2), encoding="utf-8")
                    STATE.project_path = target
                    STATE.project_dir = target.parent
                    LAST_PROJECT_FILE.write_text(str(target), encoding="utf-8")
                registrar_projeto_recente(target, projeto)
                self._send_json({"ok": True, "path": str(target)})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/novo-projeto":
            try:
                body = self._read_json_body()
                cliente = str(body.get("cliente") or "").strip()
                empresa = str(body.get("empresa") or "").strip()
                pasta_str = str(body.get("pastaProjeto") or "").strip()
                if not cliente:
                    self._send_json({"ok": False, "error": "Informe o nome do cliente."}, 400)
                    return
                if not pasta_str:
                    self._send_json({"ok": False, "error": "Informe a pasta do cliente."}, 400)
                    return
                pasta_dir = Path(pasta_str).expanduser().resolve()
                pasta_dir.mkdir(parents=True, exist_ok=True)
                target = pasta_dir / "projeto.json"
                if target.exists():
                    proj = json.loads(target.read_text(encoding="utf-8"))
                    if not proj.get("pastaProjeto"):
                        proj["pastaProjeto"] = str(pasta_dir)
                    registrar_projeto_recente(target, proj)
                    self._send_json({"ok": True, "jaExiste": True, "path": str(target), "projeto": proj})
                    return

                cfg = docexp.carregar_config(str(APP_DIR))
                hoje = datetime.date.today().strftime("%d/%m/%Y")
                orc_pad = cfg.get("orcamentoPadrao") or {}
                con_pad = cfg.get("contratoPadrao") or {}
                emp = cfg.get("empresa") or {}
                logo_src = str(emp.get("logoPadrao") or "logo_empresa.png")
                proj = {
                    "schemaVersion": "1.0",
                    "app": "StudioPlano",
                    "pastaProjeto": str(pasta_dir),
                    "cliente": cliente,
                    "empresa": empresa,
                    "logo": {"src": logo_src, "bgColor": "#545454"},
                    "pranchas": [],
                    "orcamento": {
                        "cliente": cliente,
                        "data": hoje,
                        "validadeDias": int(orc_pad.get("validadeDias") or 7),
                        "itens": [],
                        "obsItens": list(orc_pad.get("obsItens") or []),
                    },
                    "contrato": {
                        "pedidoNumero": "",
                        "dataFechamento": hoje,
                        "dataAssinatura": hoje,
                        "localAssinatura": str(con_pad.get("localAssinatura") or ""),
                        "nome": cliente,
                        "cpf": "",
                        "rg": "",
                        "endereco": "",
                        "cidade": "",
                        "uf": "",
                        "cep": "",
                        "nascimento": "",
                        "celular": "",
                        "email": "",
                        "vendedor": "",
                        "observacoesExtras": "",
                        "valorFinalComDesconto": "",
                        "descontoReais": "",
                        "descontoPercent": "",
                        "prazoEntrega": "",
                        "condicoesGerais": str(con_pad.get("condicoesGerais") or ""),
                        "pagamentos": [],
                    },
                }
                target.write_text(json.dumps(proj, ensure_ascii=False, indent=2), encoding="utf-8")
                with STATE.lock:
                    STATE.project_path = target
                    STATE.project_dir = pasta_dir
                    LAST_PROJECT_FILE.write_text(str(target), encoding="utf-8")
                registrar_projeto_recente(target, proj)
                self._send_json({"ok": True, "jaExiste": False, "path": str(target), "projeto": proj})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/remover-recente":
            try:
                body = self._read_json_body()
                remover_projeto_recente(str(body.get("path") or ""))
                self._send_json({"ok": True, "projetos": carregar_projetos_recentes()})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/comissoes/salvar":
            try:
                body = self._read_json_body()
                raw = body.get("item", body) or {}
                now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
                item_id = str(raw.get("id") or "").strip() or str(uuid.uuid4())
                val_ped = round(float(raw.get("valor_pedido") or 0), 2)
                pct = round(float(raw.get("percentual") or 0), 2)
                val_com = round(val_ped * pct / 100.0, 2)
                ano_v = int(raw.get("ano_venda") or datetime.date.today().year)
                mes_v = max(1, min(12, int(raw.get("mes_venda") or datetime.date.today().month)))
                default_ano_r = ano_v + 1 if mes_v == 12 else ano_v
                default_mes_r = 1 if mes_v == 12 else mes_v + 1
                ano_r = int(raw.get("ano_recebimento") or default_ano_r)
                mes_r = max(1, min(12, int(raw.get("mes_recebimento") or default_mes_r)))
                with STATE.lock:
                    items = _carregar_comissoes_local()
                    idx = next((i for i, x in enumerate(items) if str(x.get("id")) == item_id), -1)
                    prev = items[idx] if idx >= 0 else {}
                    reg = {
                        "id": item_id,
                        "user_id": str(raw.get("user_id") or prev.get("user_id") or "10ae4274-48c4-49a3-a0e8-ae6bc3b23896"),
                        "vendedor_nome": str(raw.get("vendedor_nome") or prev.get("vendedor_nome") or "Jacksania"),
                        "projeto_id": raw.get("projeto_id") or None,
                        "data_venda": str(raw.get("data_venda") or ""),
                        "ano_venda": ano_v,
                        "mes_venda": mes_v,
                        "ano_recebimento": ano_r,
                        "mes_recebimento": mes_r,
                        "cliente": str(raw.get("cliente") or "").strip(),
                        "empresa": str(raw.get("empresa") or "DF Móveis Planejado").strip(),
                        "valor_pedido": val_ped,
                        "percentual": pct,
                        "valor_comissao": val_com,
                        "status": "recebida" if raw.get("status") == "recebida" else "a_receber",
                        "observacoes": str(raw.get("observacoes") or ""),
                        "criado_em": prev.get("criado_em") or now_iso,
                        "atualizado_em": now_iso,
                    }
                    if idx >= 0:
                        items[idx] = reg
                    else:
                        items.insert(0, reg)
                    _salvar_comissoes_local(items)
                self._send_json({"ok": True, "item": reg})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/comissoes/excluir":
            try:
                body = self._read_json_body()
                item_id = str(body.get("id") or "").strip()
                with STATE.lock:
                    items = [x for x in _carregar_comissoes_local() if str(x.get("id")) != item_id]
                    _salvar_comissoes_local(items)
                self._send_json({"ok": True})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/atividades/salvar":
            try:
                body = self._read_json_body()
                raw = body.get("item", body) or {}
                now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
                item_id = str(raw.get("id") or "").strip() or str(uuid.uuid4())
                status_val = str(raw.get("status") or "a_fazer")
                if status_val not in ("a_fazer", "fazendo", "aguardando", "urgente", "concluido"):
                    status_val = "a_fazer"
                prio_val = str(raw.get("prioridade") or "media")
                if prio_val not in ("baixa", "media", "alta"):
                    prio_val = "media"
                with STATE.lock:
                    items = _carregar_atividades_local()
                    idx = next((i for i, x in enumerate(items) if str(x.get("id")) == item_id), -1)
                    prev = items[idx] if idx >= 0 else {}
                    reg = {
                        "id": item_id,
                        "projeto_id": raw.get("projeto_id") or None,
                        "cliente": str(raw.get("cliente") or "").strip(),
                        "empresa": str(raw.get("empresa") or "").strip(),
                        "titulo": str(raw.get("titulo") or "").strip(),
                        "status": status_val,
                        "prioridade": prio_val,
                        "data_recebimento": str(raw.get("data_recebimento") or "").strip() or None,
                        "prazo": str(raw.get("prazo") or "").strip() or None,
                        "responsavel": str(raw.get("responsavel") or "").strip(),
                        "observacoes": str(raw.get("observacoes") or ""),
                        "ordem": int(raw.get("ordem") or prev.get("ordem") or 0),
                        "criado_por": prev.get("criado_por") or None,
                        "criado_em": prev.get("criado_em") or now_iso,
                        "atualizado_em": now_iso,
                    }
                    if idx >= 0:
                        items[idx] = reg
                    else:
                        items.insert(0, reg)
                    _salvar_atividades_local(items)
                self._send_json({"ok": True, "item": reg})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/atividades/excluir":
            try:
                body = self._read_json_body()
                item_id = str(body.get("id") or "").strip()
                with STATE.lock:
                    items = [x for x in _carregar_atividades_local() if str(x.get("id")) != item_id]
                    _salvar_atividades_local(items)
                self._send_json({"ok": True})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/escolher-pasta":
            try:
                body = self._read_json_body() if int(self.headers.get("Content-Length", 0)) > 0 else {}
                sel = _escolher_dialogo_tk("dir", str(body.get("initialDir") or ""), str(body.get("title") or "Selecionar pasta"))
                self._send_json({"ok": True, "path": sel, "cancelled": not bool(sel)})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/escolher-arquivo":
            try:
                body = self._read_json_body() if int(self.headers.get("Content-Length", 0)) > 0 else {}
                ft = body.get("filetypes") or [["Arquivos Promob", "*.sav *.promob"], ["Todos os arquivos", "*.*"]]
                if body.get("multiple"):
                    sels = _escolher_dialogo_tk("files", str(body.get("initialDir") or ""), str(body.get("title") or "Selecionar arquivos"), ft)
                    self._send_json({"ok": True, "paths": sels, "path": sels[0] if sels else "", "cancelled": not bool(sels)})
                else:
                    sel = _escolher_dialogo_tk("file", str(body.get("initialDir") or ""), str(body.get("title") or "Selecionar arquivo"), ft)
                    self._send_json({"ok": True, "path": sel, "paths": [sel] if sel else [], "cancelled": not bool(sel)})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/importar-promob":
            try:
                body = self._read_json_body()
                import gerar_projeto as gp

                proj_atual = body.get("projetoAtual") or {}
                pasta_str = str(body.get("pastaProjeto") or proj_atual.get("pastaProjeto") or "").strip()
                req_proj_path = str(body.get("projectPath") or "").strip()
                if not pasta_str and req_proj_path:
                    pasta_str = str(Path(req_proj_path).parent)
                if not pasta_str:
                    self._send_json({"ok": False, "error": "Pasta do cliente não informada."}, 400)
                    return

                pasta_cliente = Path(pasta_str).resolve()
                target_json = Path(req_proj_path).resolve() if req_proj_path else (pasta_cliente / "projeto.json")
                if not proj_atual and target_json.exists():
                    proj_atual = json.loads(target_json.read_text(encoding="utf-8"))

                sav_paths_raw = body.get("savPaths")
                sav_arg = None
                if isinstance(sav_paths_raw, list):
                    sav_clean = [str(p).strip() for p in sav_paths_raw if str(p or "").strip()]
                    if sav_clean:
                        sav_arg = sav_clean
                if sav_arg is None:
                    sav_single = str(body.get("savPath") or "").strip()
                    if sav_single:
                        parts = [p.strip() for p in sav_single.split(";") if p.strip()]
                        sav_arg = parts if len(parts) > 1 else parts[0]

                prints_dir = str(body.get("printsDir") or "").strip() or None
                usar_obs_orc = body.get("usarObsOrcamento", True) is not False
                pranchas_existentes = list(proj_atual.get("pranchas") or []) if isinstance(proj_atual, dict) else []
                modo_imp = str(body.get("modoImportacao") or "").strip().lower()
                if modo_imp not in ("adicionar", "substituir"):
                    modo_imp = "adicionar" if pranchas_existentes else "substituir"

                ambiente_filtro = str(body.get("ambienteFiltro") or "").strip() or None
                has_explicit_sav = bool(sav_arg)
                apenas_prints = bool(body.get("apenasPrintsDosAmbientes", bool(ambiente_filtro or has_explicit_sav)))

                orc = proj_atual.get("orcamento") or {}
                orc_itens = list(orc.get("itens") or []) if usar_obs_orc else None
                cliente_nome = str(orc.get("cliente") or proj_atual.get("cliente") or "").strip() or None

                novo_det, resumo = gp.gerar_projeto(
                    pasta_cliente,
                    sav_arg=sav_arg,
                    prints_arg=prints_dir,
                    orcamento_itens=orc_itens,
                    cliente_override=cliente_nome,
                    salvar_em_disco=False,
                    retornar_projeto=True,
                    ambiente_filtro=ambiente_filtro,
                    apenas_prints_dos_ambientes=apenas_prints,
                )

                # Mescla APENAS detalhamento (pranchas e fontes), preservando Apresentação, Orçamento e Contrato
                merged = dict(proj_atual) if isinstance(proj_atual, dict) else {}
                merged.setdefault("schemaVersion", "1.0")
                merged.setdefault("app", "Editor de Detalhamento")
                merged["pastaProjeto"] = str(pasta_cliente)
                if cliente_nome:
                    merged["cliente"] = cliente_nome
                elif novo_det.get("cliente"):
                    merged["cliente"] = novo_det["cliente"]
                if not (merged.get("logo") or {}).get("src") and (novo_det.get("logo") or {}).get("src"):
                    merged["logo"] = novo_det["logo"]
                elif "logo" not in merged:
                    merged["logo"] = novo_det.get("logo", {"src": "logo_empresa.png", "bgColor": "#545454"})

                novas_pranchas = list(novo_det.get("pranchas") or [])
                novas_fontes = dict(novo_det.get("fontes") or {})
                if modo_imp == "adicionar" and pranchas_existentes:
                    existing_ids = {str(p.get("id") or "") for p in pranchas_existentes}
                    for np_item in novas_pranchas:
                        pid = str(np_item.get("id") or "")
                        if not pid or pid in existing_ids:
                            pid = f"prancha_{uuid.uuid4().hex[:8]}"
                            np_item["id"] = pid
                        existing_ids.add(pid)
                    merged["pranchas"] = pranchas_existentes + novas_pranchas

                    fontes_ant = dict(proj_atual.get("fontes") or {}) if isinstance(proj_atual, dict) else {}
                    savs_ant = list(fontes_ant.get("savs") or ([fontes_ant["sav"]] if fontes_ant.get("sav") else []))
                    savs_nov = list(novas_fontes.get("savs") or ([novas_fontes["sav"]] if novas_fontes.get("sav") else []))
                    savs_merged = []
                    seen_s = set()
                    for sp in savs_ant + savs_nov:
                        if sp and str(sp).lower() not in seen_s:
                            seen_s.add(str(sp).lower())
                            savs_merged.append(sp)
                    fontes_ant.update(novas_fontes)
                    fontes_ant["savs"] = savs_merged
                    merged["fontes"] = fontes_ant
                else:
                    merged["fontes"] = novas_fontes
                    merged["pranchas"] = novas_pranchas

                resumo["modoImportacao"] = modo_imp
                resumo["pranchasAntes"] = len(pranchas_existentes)
                resumo["pranchasNovas"] = len(novas_pranchas)

                target_json.parent.mkdir(parents=True, exist_ok=True)
                if target_json.exists():
                    target_json.with_suffix(".json.bak").write_bytes(target_json.read_bytes())
                target_json.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
                with STATE.lock:
                    STATE.project_path = target_json
                    STATE.project_dir = pasta_cliente
                    LAST_PROJECT_FILE.write_text(str(target_json), encoding="utf-8")
                registrar_projeto_recente(target_json, merged)
                self._send_json({"ok": True, "path": str(target_json), "projeto": merged, "resumo": resumo})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 400)
            return

        if parsed.path == "/api/upload-asset":
            try:
                body = self._read_json_body()
                filename = Path(body.get("filename", "imagem.png")).name
                data_url = body.get("dataUrl", "")
                if "," not in data_url:
                    self._send_json({"ok": False, "error": "dataUrl inválido"}, 400)
                    return
                header, b64 = data_url.split(",", 1)
                raw = base64.b64decode(b64)
                with Image.open(io.BytesIO(raw)) as im:
                    w, h = im.size

                base_dir = resolve_request_project_dir({}, body) or APP_DIR
                assets_dir = base_dir / "_editor_assets"
                assets_dir.mkdir(exist_ok=True)
                stem = re.sub(r"[^A-Za-z0-9_\-]+", "_", Path(filename).stem).strip("_") or "asset"
                ext = Path(filename).suffix.lower() or (".png" if "png" in header else ".jpg")
                hsh = hashlib.sha1(raw).hexdigest()[:8]
                dest = assets_dir / f"{stem}_{hsh}{ext}"
                dest.write_bytes(raw)
                rel = os.path.relpath(dest, base_dir).replace("\\", "/")
                self._send_json({"ok": True, "src": rel, "w": w, "h": h})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/config":
            try:
                body = self._read_json_body()
                cfg_in = body.get("config", body)
                cfg = docexp.salvar_config(str(APP_DIR), cfg_in)
                pasta_drive = (cfg.get("drive", {}) or {}).get("pastaBase", "").strip()
                self._send_json({
                    "ok": True,
                    "config": cfg,
                    "driveExiste": bool(pasta_drive and os.path.isdir(pasta_drive)),
                    "drivePaiExiste": bool(pasta_drive and os.path.isdir(os.path.dirname(pasta_drive))),
                })
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/criar-pasta-drive":
            try:
                body = self._read_json_body() if int(self.headers.get("Content-Length", 0)) > 0 else {}
                cfg = docexp.carregar_config(str(APP_DIR))
                pasta = (body.get("pastaBase") or (cfg.get("drive", {}) or {}).get("pastaBase") or "").strip()
                if not pasta:
                    self._send_json({"ok": False, "error": "Caminho do Drive vazio."}, 400)
                    return
                pai = os.path.dirname(pasta)
                if pai and not os.path.isdir(pai):
                    self._send_json({"ok": False, "error": f"Unidade/pasta pai não encontrada: {pai}"}, 400)
                    return
                os.makedirs(pasta, exist_ok=True)
                self._send_json({"ok": True, "pastaBase": pasta})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/proximo-pedido":
            try:
                num = docexp.proximo_pedido(str(APP_DIR))
                self._send_json({"ok": True, "pedidoNumero": num})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/gerar-orcamento":
            try:
                body = self._read_json_body()
                projeto = body.get("projeto") or {}
                formato = (body.get("formato") or "pdf").lower()
                cfg = docexp.carregar_config(str(APP_DIR))
                with STATE.lock:
                    proj_dir = Path(projeto.get("pastaProjeto", "")) if projeto.get("pastaProjeto") else STATE.project_dir
                if not proj_dir:
                    proj_dir = APP_DIR

                orc = projeto.get("orcamento") or {}
                cliente = (orc.get("cliente") or projeto.get("cliente") or "Cliente").strip()
                data_orc = orc.get("data") or ""
                resultados = []

                if formato == "custos_pdf":
                    pdf_b = docexp.gerar_custos_pdf(projeto, cfg, str(proj_dir), str(APP_DIR))
                    res = docexp.salvar_local_e_drive(pdf_b, cliente, "Custos Interno", ".pdf", data_orc, str(proj_dir), cfg, empresa=str(projeto.get("empresa") or ""))
                    res["formato"] = "custos_pdf"
                    resultados.append(res)

                if formato in ("pdf", "ambos"):
                    pdf_b = docexp.gerar_orcamento_pdf(projeto, cfg, str(proj_dir), str(APP_DIR))
                    res = docexp.salvar_local_e_drive(pdf_b, cliente, "Orçamento", ".pdf", data_orc, str(proj_dir), cfg, empresa=str(projeto.get("empresa") or ""))
                    res["formato"] = "pdf"
                    resultados.append(res)

                if formato in ("xlsx", "ambos"):
                    xlsx_b = docexp.gerar_orcamento_xlsx(projeto, cfg, str(proj_dir), str(APP_DIR))
                    res = docexp.salvar_local_e_drive(xlsx_b, cliente, "Orçamento", ".xlsx", data_orc, str(proj_dir), cfg, empresa=str(projeto.get("empresa") or ""))
                    res["formato"] = "xlsx"
                    resultados.append(res)

                self._send_json({"ok": True, "arquivos": resultados, "primary": resultados[0] if resultados else None})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/gerar-contrato":
            try:
                body = self._read_json_body()
                projeto = body.get("projeto") or {}
                formato = (body.get("formato") or "pdf").lower()
                cfg = docexp.carregar_config(str(APP_DIR))
                with STATE.lock:
                    proj_dir = Path(projeto.get("pastaProjeto", "")) if projeto.get("pastaProjeto") else STATE.project_dir
                if not proj_dir:
                    proj_dir = APP_DIR

                orc = projeto.get("orcamento") or {}
                con = projeto.get("contrato") or {}
                cliente = (con.get("nome") or orc.get("cliente") or projeto.get("cliente") or "Cliente").strip()
                data_con = con.get("dataFechamento") or ""
                resultados = []

                if formato in ("pdf", "ambos"):
                    pdf_b = docexp.gerar_contrato_pdf(projeto, cfg, str(proj_dir), str(APP_DIR))
                    res = docexp.salvar_local_e_drive(pdf_b, cliente, "Contrato", ".pdf", data_con, str(proj_dir), cfg, empresa=str(projeto.get("empresa") or ""))
                    res["formato"] = "pdf"
                    resultados.append(res)

                if formato in ("docx", "ambos"):
                    docx_b = docexp.gerar_contrato_docx(projeto, cfg, str(proj_dir), str(APP_DIR))
                    res = docexp.salvar_local_e_drive(docx_b, cliente, "Contrato", ".docx", data_con, str(proj_dir), cfg, empresa=str(projeto.get("empresa") or ""))
                    res["formato"] = "docx"
                    resultados.append(res)

                self._send_json({"ok": True, "arquivos": resultados, "primary": resultados[0] if resultados else None})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/gerar-apresentacao":
            try:
                body = self._read_json_body()
                projeto = body.get("projeto") or {}
                formato = (body.get("formato") or "pdf").lower()
                cfg = docexp.carregar_config(str(APP_DIR))
                with STATE.lock:
                    proj_dir = Path(projeto.get("pastaProjeto", "")) if projeto.get("pastaProjeto") else STATE.project_dir
                if not proj_dir:
                    proj_dir = APP_DIR

                orc = projeto.get("orcamento") or {}
                cliente = (orc.get("cliente") or projeto.get("cliente") or "Cliente").strip()
                resultados = []

                if formato in ("pdf", "ambos"):
                    pdf_b = apexp.gerar_apresentacao_pdf(projeto, cfg, str(proj_dir), str(APP_DIR))
                    res = docexp.salvar_local_e_drive(pdf_b, cliente, "Apresentação", ".pdf", None, str(proj_dir), cfg, empresa=str(projeto.get("empresa") or ""))
                    res["formato"] = "pdf"
                    resultados.append(res)

                if formato in ("pptx", "ambos"):
                    pptx_b = apexp.gerar_apresentacao_pptx(projeto, cfg, str(proj_dir), str(APP_DIR))
                    res = docexp.salvar_local_e_drive(pptx_b, cliente, "Apresentação", ".pptx", None, str(proj_dir), cfg, empresa=str(projeto.get("empresa") or ""))
                    res["formato"] = "pptx"
                    resultados.append(res)

                self._send_json({"ok": True, "arquivos": resultados, "primary": resultados[0] if resultados else None})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/orcamento-ia":
            try:
                body = self._read_json_body()
                projeto = body.get("projeto") or {}
                cfg = docexp.carregar_config(str(APP_DIR))
                proj_dir = resolve_request_project_dir({}, body) or APP_DIR
                res = orcia.gerar_orcamento_ia(projeto, cfg, str(proj_dir), str(APP_DIR))
                self._send_json(res)
            except ValueError as exc:
                msg = str(exc)
                code = "NO_API_KEY" if msg == "NO_API_KEY" else "ORCAMENTO_IA_ERR"
                human_msg = (
                    "Configure sua chave da API Gemini em Configurações → Modelos & IA Orçamento."
                    if msg == "NO_API_KEY"
                    else msg
                )
                self._send_json({"ok": False, "code": code, "error": human_msg}, 400)
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/testar-ia":
            try:
                body = self._read_json_body()
                res = orcia.testar_chave_gemini(str(body.get("apiKey") or ""), str(body.get("modelo") or "gemini-2.5-flash"))
                self._send_json(res, 200 if res.get("ok") else 400)
            except Exception as exc:
                self._send_json({"ok": False, "msg": str(exc)}, 500)
            return

        if parsed.path == "/api/exportar-pdf-job":
            try:
                body = self._read_json_body()
                projeto = body.get("projeto") or {}
                ids = body.get("idsSelecionadas")
                pranchas = projeto.get("pranchas", [])
                if ids:
                    id_set = set(ids)
                    total = len([p for p in pranchas if p.get("id") in id_set]) or len(pranchas[:1])
                else:
                    total = len([p for p in pranchas if p.get("selecionada", True)]) or len(pranchas[:1])

                cliente_nome = (projeto.get("orcamento") or {}).get("cliente") or projeto.get("cliente") or "Projeto"
                hoje_str = datetime.date.today().strftime("%d-%m-%Y")
                fname = f"{docexp.limpar_nome_arquivo(cliente_nome)} - Detalhamento - {hoje_str}.pdf"
                job_id = uuid.uuid4().hex[:12]

                with PDF_JOBS_LOCK:
                    if len(PDF_JOBS) > 8:
                        oldest = list(PDF_JOBS.keys())[:-6]
                        for k in oldest:
                            PDF_JOBS.pop(k, None)
                    PDF_JOBS[job_id] = {
                        "status": "running",
                        "done": 0,
                        "total": total,
                        "filename": fname,
                        "savedPath": "",
                        "driveOk": False,
                        "drivePath": "",
                        "driveErro": "",
                        "bytes": b"",
                        "error": "",
                    }

                def _worker():
                    def on_prog(done, tot):
                        with PDF_JOBS_LOCK:
                            if job_id in PDF_JOBS:
                                PDF_JOBS[job_id]["done"] = done
                                PDF_JOBS[job_id]["total"] = tot
                    try:
                        pdf_b = gerar_pdf_bytes(projeto, ids, progress_cb=on_prog)
                        cfg = docexp.carregar_config(str(APP_DIR))
                        pasta_proj = Path(projeto.get("pastaProjeto", "")) if projeto.get("pastaProjeto") else STATE.project_dir
                        saved_path = ""
                        drive_ok = False
                        drive_path = ""
                        drive_erro = ""
                        final_name = fname
                        if pasta_proj and pasta_proj.exists():
                            res = docexp.salvar_local_e_drive(
                                pdf_b, str(cliente_nome), "Detalhamento", ".pdf", None, str(pasta_proj), cfg, empresa=str(projeto.get("empresa") or "")
                            )
                            saved_path = res.get("localPath", "")
                            drive_ok = bool(res.get("driveOk", False))
                            drive_path = res.get("drivePath", "")
                            drive_erro = res.get("driveErro", "")
                            final_name = res.get("filename", fname)
                        with PDF_JOBS_LOCK:
                            if job_id in PDF_JOBS:
                                PDF_JOBS[job_id]["bytes"] = pdf_b
                                PDF_JOBS[job_id]["done"] = total
                                PDF_JOBS[job_id]["filename"] = final_name
                                PDF_JOBS[job_id]["savedPath"] = saved_path
                                PDF_JOBS[job_id]["driveOk"] = drive_ok
                                PDF_JOBS[job_id]["drivePath"] = drive_path
                                PDF_JOBS[job_id]["driveErro"] = drive_erro
                                PDF_JOBS[job_id]["status"] = "ready"
                    except Exception as exc:
                        with PDF_JOBS_LOCK:
                            if job_id in PDF_JOBS:
                                PDF_JOBS[job_id]["status"] = "error"
                                PDF_JOBS[job_id]["error"] = str(exc)

                threading.Thread(target=_worker, daemon=True).start()
                self._send_json({"ok": True, "jobId": job_id, "total": total, "filename": fname})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/abrir-pasta":
            try:
                body = self._read_json_body() if int(self.headers.get("Content-Length", 0)) > 0 else {}
                req_path = body.get("path", "")
                cfg = docexp.carregar_config(str(APP_DIR))
                drive_base = (cfg.get("drive", {}) or {}).get("pastaBase", "").strip()
                req_dir = resolve_request_project_dir({}, body)
                with STATE.lock:
                    proj_dir = STATE.project_dir
                allowed_roots = []
                for cand in (req_dir, proj_dir):
                    if cand and cand.exists():
                        allowed_roots.append(cand.resolve())
                for it in carregar_projetos_recentes():
                    p_dir = Path(it.get("pastaProjeto") or Path(it["path"]).parent)
                    if p_dir.exists():
                        allowed_roots.append(p_dir.resolve())
                if drive_base and os.path.isdir(drive_base):
                    allowed_roots.append(Path(drive_base).resolve())
                if not allowed_roots:
                    self._send_json({"ok": False, "error": "Pasta do projeto indisponível."}, 400)
                    return
                target = Path(req_path).resolve() if req_path else allowed_roots[0]
                if not any(target == r or target.is_relative_to(r) for r in allowed_roots):
                    self._send_json({"ok": False, "error": "Caminho fora das pastas permitidas."}, 403)
                    return
                if not target.exists():
                    target = allowed_roots[0]
                if hasattr(os, "startfile"):
                    os.startfile(str(target))
                self._send_json({"ok": True, "opened": str(target)})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        if parsed.path == "/api/importar-orcamento-arquivo":
            try:
                body = self._read_json_body()
                filename = str(body.get("filename") or "orcamento.xlsx")
                b64 = str(body.get("dataBase64") or "")
                if "," in b64:
                    b64 = b64.split(",", 1)[1]
                raw = base64.b64decode(b64) if b64 else b""
                res = orcimp.importar_orcamento_arquivo(raw, filename)
                self._send_json(res)
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 400)
            return

        if parsed.path == "/api/exportar-pdf":
            try:
                body = self._read_json_body()
                projeto = body.get("projeto") or {}
                ids = body.get("idsSelecionadas")
                pdf_bytes = gerar_pdf_bytes(projeto, ids)
                cli_slug = re.sub(r"[^A-Za-z0-9À-ÿ_\-]+", "-", str(projeto.get("cliente", "Projeto"))).strip("-") or "Projeto"
                self.send_response(200)
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Content-Disposition", f'attachment; filename="Detalhamento-{cli_slug}.pdf"')
                self.send_header("Content-Length", str(len(pdf_bytes)))
                self.end_headers()
                self.wfile.write(pdf_bytes)
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, 500)
            return

        self.send_error(HTTPStatus.NOT_FOUND)


def find_free_port(start_port: int = 8765) -> int:
    for port in range(start_port, start_port + 20):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    return start_port


def main():
    parser = argparse.ArgumentParser(description="Servidor local do Editor de Detalhamento")
    parser.add_argument("--projeto", help="Caminho do arquivo projeto.json", default=None)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open", action="store_true", help="Abre o navegador automaticamente")
    args = parser.parse_args()

    proj_path = None
    if args.projeto and Path(args.projeto).exists():
        proj_path = Path(args.projeto).resolve()
    elif LAST_PROJECT_FILE.exists():
        cand = Path(LAST_PROJECT_FILE.read_text(encoding="utf-8").strip())
        if cand.exists():
            proj_path = cand.resolve()

    if proj_path:
        STATE.project_path = proj_path
        STATE.project_dir = proj_path.parent
        LAST_PROJECT_FILE.write_text(str(proj_path), encoding="utf-8")

    port = find_free_port(args.port)
    server = ThreadingHTTPServer(("127.0.0.1", port), EditorHandler)
    url = f"http://127.0.0.1:{port}/"
    print(f"Editor de Detalhamento rodando em {url}")
    if proj_path:
        print(f"Projeto ativo: {proj_path}")

    if args.open:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.shutdown()


if __name__ == "__main__":
    main()
