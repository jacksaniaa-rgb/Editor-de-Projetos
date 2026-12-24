#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
apresentacao_export.py — Exportação vetorial editável (PDF via PyMuPDF e PowerPoint .pptx via python-pptx)
para slides 16:9 (1920x1080) do módulo Apresentação no padrão DF Móveis / Referência Canva.
"""

from __future__ import annotations

import base64
import io
import math
import os
import re
import unicodedata
from typing import Any

import pymupdf
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.oxml import parse_xml
from pptx.util import Inches, Pt


CANVAS_W = 1920.0
CANVAS_H = 1080.0
PDF_SCALE = 0.5  # 1920x1080 px -> 960x540 pt (16:9 widescreen)
PPTX_W_IN = 13.333333
PPTX_H_IN = 7.5
PX_TO_IN = PPTX_W_IN / CANVAS_W  # 1/144 in por px


# =============================================================================
# Utilitários de Cor, Fontes e Assets
# =============================================================================

def _hex_to_rgb255(hex_str: str | None, fallback: tuple[int, int, int] = (84, 84, 84)) -> tuple[int, int, int]:
    s = str(hex_str or "").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) == 6:
        try:
            return int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16)
        except Exception:
            pass
    return fallback


def _hex_to_rgb01(hex_str: str | None, fallback: tuple[float, float, float] = (84/255, 84/255, 84/255)) -> tuple[float, float, float]:
    r, g, b = _hex_to_rgb255(hex_str, (int(fallback[0]*255), int(fallback[1]*255), int(fallback[2]*255)))
    return r / 255.0, g / 255.0, b / 255.0


def _resolver_arquivo_ou_data(src: str | None, project_dir: str, app_dir: str) -> bytes | None:
    if not src:
        return None
    try:
        import cloud_media as cm
        raw = cm.fetch_media_bytes(src, project_dir, app_dir)
        if raw:
            return raw
    except Exception:
        pass
    s = str(src).strip()
    if s.startswith("data:") and "," in s:
        try:
            _, b64 = s.split(",", 1)
            return base64.b64decode(b64)
        except Exception:
            return None
    candidatos = [s] if os.path.isabs(s) else [
        os.path.join(project_dir, s),
        os.path.join(app_dir, s),
    ]
    for p in candidatos:
        if p and os.path.isfile(p):
            try:
                with open(p, "rb") as f:
                    return f.read()
            except Exception:
                return None
    return None


def _preparar_logo_transparente_png(raw: bytes | None, emblema_only: bool = False) -> bytes | None:
    if not raw:
        return None
    try:
        im = Image.open(io.BytesIO(raw)).convert("RGBA")
        px = im.load()
        w, h = im.size
        c00 = px[2, 2] if w > 4 and h > 4 else px[0, 0]
        is_dark_grey_bg = (c00[3] > 200 and abs(c00[0] - c00[1]) <= 10 and abs(c00[1] - c00[2]) <= 10 and 62 <= c00[0] <= 105)

        if is_dark_grey_bg:
            bg = float(c00[0])
            # Se emblema_only e proporcao horizontal larga com texto branco na base (como logo_carimbo 776x360), recorta apenas o emblema central
            if emblema_only and w > h * 1.6:
                top_xs = [
                    x for y in range(4, int(h * 0.50)) for x in range(4, w - 4)
                    if max(abs(px[x, y][0] - bg), abs(px[x, y][1] - bg), abs(px[x, y][2] - bg)) > 16
                ]
                x_lo = max(4, min(top_xs) - 10) if top_xs else 4
                x_hi = min(w - 4, max(top_xs) + 10) if top_xs else w - 4

                # Localiza faixa horizontal vazia entre o emblema superior e o texto inferior (se houver)
                y_cut = int(h * 0.67)
                row_has_fg = []
                for yy in range(int(h * 0.45), int(h * 0.72)):
                    has_fg = any(
                        max(abs(px[xx, yy][0] - bg), abs(px[xx, yy][1] - bg), abs(px[xx, yy][2] - bg)) > 16
                        for xx in range(x_lo, x_hi, 2)
                    )
                    row_has_fg.append((yy, has_fg))
                # Escolhe a primeira linha vazia após o losango (onde houve pixels acima)
                seen_fg = False
                for yy, has_fg in row_has_fg:
                    if has_fg:
                        seen_fg = True
                    elif seen_fg:
                        y_cut = yy
                        break
                xs = [
                    x for y in range(4, y_cut) for x in range(x_lo, x_hi)
                    if max(abs(px[x, y][0] - bg), abs(px[x, y][1] - bg), abs(px[x, y][2] - bg)) > 16
                ]
                ys = [
                    y for y in range(4, y_cut) for x in range(x_lo, x_hi)
                    if max(abs(px[x, y][0] - bg), abs(px[x, y][1] - bg), abs(px[x, y][2] - bg)) > 16
                ]
                if xs and ys:
                    pad = 6
                    im = im.crop((max(0, min(xs) - pad), max(0, min(ys) - pad), min(w, max(xs) + pad), min(y_cut, max(ys) + pad)))
                    px = im.load()
                    w, h = im.size

            # Desmescla suavemente o fundo cinza para zero serrilhado tanto em fundo escuro quanto branco
            for y in range(h):
                for x in range(w):
                    r, g, b, a = px[x, y]
                    if a == 0:
                        continue
                    dist = max(abs(r - bg), abs(g - bg), abs(b - bg))
                    if dist <= 10:
                        px[x, y] = (r, g, b, 0)
                    else:
                        alpha_f = min(1.0, (dist - 10.0) / 48.0)
                        nr = int(max(0, min(255, round((r - (1.0 - alpha_f) * bg) / alpha_f))))
                        ng = int(max(0, min(255, round((g - (1.0 - alpha_f) * bg) / alpha_f))))
                        nb = int(max(0, min(255, round((b - (1.0 - alpha_f) * bg) / alpha_f))))
                        px[x, y] = (nr, ng, nb, int(round(alpha_f * 255)))

        # Tight-crop pelo bounding box não-transparente (evita bordas vazias que deixam a logo pequena)
        alpha_ch = im.getchannel("A")
        bbox = alpha_ch.point(lambda a: 255 if a > 12 else 0).getbbox()
        if bbox:
            pad = 4
            cw, ch = im.size
            im = im.crop((
                max(0, bbox[0] - pad),
                max(0, bbox[1] - pad),
                min(cw, bbox[2] + pad),
                min(ch, bbox[3] + pad),
            ))

        buf = io.BytesIO()
        im.save(buf, format="PNG")
        return buf.getvalue()
    except Exception:
        return raw


preparar_logo_transparente_png = _preparar_logo_transparente_png


def _resolver_logo_bytes(projeto: dict, config: dict, project_dir: str, app_dir: str, src_override: str | None = None, emblema_only: bool = False) -> bytes | None:
    cands = []
    emp = config.get("empresa") or {}
    cfg_logo_ap = (emp.get("logoApresentacao") or "").strip()
    if cfg_logo_ap:
        cands.append(cfg_logo_ap)
    if src_override:
        cands.append(src_override)
    proj_logo = (projeto.get("logo") or {}).get("src")
    if proj_logo:
        cands.append(proj_logo)
    cfg_logo = emp.get("logoPadrao")
    if cfg_logo:
        cands.append(cfg_logo)
    cands.append("logo_empresa.png")
    for c in cands:
        raw = _resolver_arquivo_ou_data(c, project_dir, app_dir)
        if raw:
            return _preparar_logo_transparente_png(raw, emblema_only=emblema_only)
    return None


def _processar_imagem_para_bloco(
    raw: bytes,
    box_w: float,
    box_h: float,
    ajuste: str = "contain",
    opacidade: float = 1.0,
    max_side: int = 2400,
) -> tuple[bytes, float, float, float, float]:
    """
    Ajusta imagem para caber em (0, 0, box_w, box_h) conforme 'contain' ou 'cover',
    aplica opacidade se < 1.0, e retorna (png_or_jpg_bytes, off_x, off_y, draw_w, draw_h).
    """
    im = Image.open(io.BytesIO(raw))
    if im.mode not in ("RGB", "RGBA"):
        im = im.convert("RGBA")
    ow, oh = im.size
    if max(ow, oh) > max_side:
        sc = max_side / float(max(ow, oh))
        im = im.resize((max(1, int(ow * sc)), max(1, int(oh * sc))), Image.Resampling.LANCZOS)
        ow, oh = im.size

    bw = max(1.0, float(box_w))
    bh = max(1.0, float(box_h))
    box_ratio = bw / bh
    img_ratio = ow / float(max(1, oh))

    if ajuste == "cover":
        if img_ratio > box_ratio:
            new_w = max(1, int(oh * box_ratio))
            x0 = (ow - new_w) // 2
            im = im.crop((x0, 0, x0 + new_w, oh))
        elif img_ratio < box_ratio:
            new_h = max(1, int(ow / box_ratio))
            y0 = (oh - new_h) // 2
            im = im.crop((0, y0, ow, y0 + new_h))
        off_x, off_y, draw_w, draw_h = 0.0, 0.0, bw, bh
    else:
        scale = min(bw / ow, bh / oh)
        draw_w = ow * scale
        draw_h = oh * scale
        off_x = (bw - draw_w) / 2.0
        off_y = (bh - draw_h) / 2.0

    op = max(0.0, min(1.0, float(opacidade if opacidade is not None else 1.0)))
    if op < 0.999:
        im = im.convert("RGBA")
        r, g, b, a = im.split()
        a = a.point(lambda p: int(p * op))
        im = Image.merge("RGBA", (r, g, b, a))

    buf = io.BytesIO()
    if im.mode == "RGBA":
        im.save(buf, format="PNG")
    else:
        im.save(buf, format="JPEG", quality=92)
    return buf.getvalue(), off_x, off_y, draw_w, draw_h


_CANVA_DF_BG_CACHE: bytes | None = None
_CANVA_DF_DEFAULT_BGS = {"#545454", "#4f4f4f", "#676765", "#686868", "#666666"}


def _norm_wm_text(s: str | None) -> str:
    raw = unicodedata.normalize("NFKD", str(s or ""))
    clean = "".join(ch for ch in raw if not unicodedata.combining(ch))
    return clean.lower().strip()


def _obter_fundo_canva_df(pag: dict[str, Any], tema: dict[str, Any], config: dict[str, Any], app_dir: str) -> bytes | None:
    global _CANVA_DF_BG_CACHE
    if not (pag.get("marcaDagua") and tema.get("marcaDaguaAtiva", True)):
        return None
    bg_hex = str(pag.get("fundoCor") or tema.get("corFundo") or "#545454").strip().lower()
    if bg_hex not in _CANVA_DF_DEFAULT_BGS:
        return None
    wm_txt = _norm_wm_text(tema.get("marcaDaguaTexto") or (config.get("empresa") or {}).get("nomeFantasia") or "DF Móveis Planejados")
    if wm_txt not in {"", "df moveis planejados", "df moveis"}:
        return None
    if _CANVA_DF_BG_CACHE is None:
        fp = os.path.join(app_dir, "static", "fundo_canva_df.jpg")
        if os.path.isfile(fp):
            try:
                with open(fp, "rb") as f:
                    _CANVA_DF_BG_CACHE = f.read()
            except Exception:
                return None
    return _CANVA_DF_BG_CACHE


def _load_serif_pil_font(size: int):
    cands = [
        r"C:\Windows\Fonts\georgia.ttf",
        r"C:\Windows\Fonts\times.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
    ]
    for p in cands:
        if os.path.isfile(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    try:
        buf = bytes(pymupdf.Font("tiro").buffer)
        return ImageFont.truetype(io.BytesIO(buf), size)
    except Exception:
        try:
            import documentos_export as _docex
            return _docex._load_pil_font(size, bold=False)
        except Exception:
            try:
                return ImageFont.load_default(size=size)
            except TypeError:
                return ImageFont.load_default()


def _gerar_marcadagua_png(texto: str, opacidade: float = 0.14) -> bytes:
    """Cria overlay RGBA diagonal transparente (serifada 45° estilo Canva) para marca d'água 1920x1080."""
    txt = str(texto or "").strip() or "DF Móveis Planejados"
    op = max(0.02, min(0.6, float(opacidade or 0.14)))
    alpha = int(255 * op)

    img = Image.new("RGBA", (int(CANVAS_W), int(CANVAS_H)), (0, 0, 0, 0))
    tile = Image.new("RGBA", (int(CANVAS_W * 1.6), int(CANVAS_H * 1.6)), (0, 0, 0, 0))
    draw = ImageDraw.Draw(tile)
    font = _load_serif_pil_font(28)

    tw = draw.textlength(txt, font=font) if hasattr(draw, "textlength") else len(txt) * 14
    step_x = int(max(310, tw + 90))
    step_y = 140
    for row_i, y in enumerate(range(-200, tile.height + 200, step_y)):
        x_off = (row_i % 2) * (step_x // 2)
        for x in range(-300 + x_off, tile.width + 300, step_x):
            draw.text((x, y), txt, font=font, fill=(255, 255, 255, alpha))

    rot = tile.rotate(45, resample=Image.Resampling.BICUBIC, expand=False)
    cx = (rot.width - img.width) // 2
    cy = (rot.height - img.height) // 2
    cropped = rot.crop((cx, cy, cx + img.width, cy + img.height))
    buf = io.BytesIO()
    cropped.save(buf, format="PNG")
    return buf.getvalue()


def _clip_diagonal_lines(bx: float, by: float, bw: float, bh: float, step: float = 42.0) -> list[tuple[float, float, float, float]]:
    """Retorna segmentos diagonais 45° no triângulo inferior direito dentro do retângulo (bx, by, bw, bh)."""
    x0, y0, x1, y1 = bx, by, bx + bw, by + bh
    c_min = max(x0 + y0 + step * 0.5, x1 + y0)
    c_max = x1 + y1 - step * 0.5
    segs = []
    c = c_min
    while c <= c_max:
        pts = []
        # Interseções de x + y = c com as 4 bordas do retângulo
        # x = x0 -> y = c - x0
        yy = c - x0
        if y0 <= yy <= y1:
            pts.append((x0, yy))
        # x = x1 -> y = c - x1
        yy = c - x1
        if y0 <= yy <= y1:
            pts.append((x1, yy))
        # y = y0 -> x = c - y0
        xx = c - y0
        if x0 < xx < x1:
            pts.append((xx, y0))
        # y = y1 -> x = c - y1
        xx = c - y1
        if x0 < xx < x1:
            pts.append((xx, y1))
        if len(pts) >= 2:
            # Remove duplicatas mantendo extremos distintos
            p_a = pts[0]
            p_b = next((p for p in pts[1:] if math.hypot(p[0] - p_a[0], p[1] - p_a[1]) > 1.0), None)
            if p_b:
                segs.append((p_a[0], p_a[1], p_b[0], p_b[1]))
        c += step
    return segs


def _get_pdf_font(font_family: str, bold: bool) -> pymupdf.Font:
    fam = (font_family or "Arial").lower()
    if "calibri" in fam:
        fp = r"C:\Windows\Fonts\calibrib.ttf" if bold else r"C:\Windows\Fonts\calibri.ttf"
    elif "segoe" in fam:
        fp = r"C:\Windows\Fonts\segoeuib.ttf" if bold else r"C:\Windows\Fonts\segoeui.ttf"
    else:
        fp = r"C:\Windows\Fonts\arialbd.ttf" if bold else r"C:\Windows\Fonts\arial.ttf"
    if os.path.isfile(fp):
        return pymupdf.Font(fontfile=fp)
    return pymupdf.Font("hebo" if bold else "helv")


def _wrap_text_pdf(text: str, font: pymupdf.Font, fontsize: float, max_w: float) -> list[str]:
    lines: list[str] = []
    for para in (str(text or "").splitlines() or [""]):
        words = para.split(" ")
        cur = ""
        for w in words:
            cand = f"{cur} {w}".strip() if cur else w
            if font.text_length(cand, fontsize=fontsize) <= max_w or not cur:
                cur = cand
            else:
                lines.append(cur)
                cur = w
        lines.append(cur)
    return lines


def _draw_text_with_spacing(
    page: pymupdf.Page,
    x: float,
    y_baseline: float,
    txt: str,
    font: pymupdf.Font,
    fontsize: float,
    color: tuple[float, float, float],
    spacing_em: float = 0.0,
):
    if not txt:
        return
    extra = float(spacing_em or 0.0) * fontsize
    tw = pymupdf.TextWriter(page.rect)
    if abs(extra) < 0.05:
        tw.append((x, y_baseline), txt, font=font, fontsize=fontsize)
    else:
        cx = x
        for ch in txt:
            tw.append((cx, y_baseline), ch, font=font, fontsize=fontsize)
            cx += font.text_length(ch, fontsize=fontsize) + extra
    tw.write_text(page, color=color)


def _text_width_with_spacing(txt: str, font: pymupdf.Font, fontsize: float, spacing_em: float = 0.0) -> float:
    if not txt:
        return 0.0
    extra = float(spacing_em or 0.0) * fontsize
    w = font.text_length(txt, fontsize=fontsize)
    if abs(extra) >= 0.05 and len(txt) > 1:
        w += extra * (len(txt) - 1)
    return w


# =============================================================================
# Exportação PDF Vetorial (16:9 - 960 x 540 pt)
# =============================================================================

def gerar_apresentacao_pdf(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> bytes:
    ap = projeto.get("apresentacao") or {}
    tema = ap.get("tema") or {}
    paginas = [p for p in (ap.get("paginas") or []) if p.get("incluirNoPdf", True) is not False]
    if not paginas:
        paginas = (ap.get("paginas") or [])[:1]

    doc = pymupdf.open()
    W = CANVAS_W * PDF_SCALE  # 960 pt
    H = CANVAS_H * PDF_SCALE  # 540 pt

    wm_cache: dict[tuple[str, float], bytes] = {}

    for pag in paginas:
        page = doc.new_page(width=W, height=H)
        bg_hex = pag.get("fundoCor") or tema.get("corFundo") or "#545454"
        bg_rgb = _hex_to_rgb01(bg_hex, (84/255, 84/255, 84/255))
        page.draw_rect(pymupdf.Rect(0, 0, W, H), color=None, fill=bg_rgb)

        # Fundo oficial Canva (DF) ou marca d'água dinâmica
        canva_bg = _obter_fundo_canva_df(pag, tema, config, app_dir)
        if canva_bg:
            page.insert_image(pymupdf.Rect(0, 0, W, H), stream=canva_bg, keep_proportion=False)
        elif pag.get("marcaDagua") and tema.get("marcaDaguaAtiva", True):
            wm_txt = str(tema.get("marcaDaguaTexto") or (config.get("empresa") or {}).get("nomeFantasia") or "DF Móveis Planejados")
            wm_op = float(tema.get("marcaDaguaOpacidade", 0.14) or 0.14)
            key = (wm_txt, wm_op)
            if key not in wm_cache:
                wm_cache[key] = _gerar_marcadagua_png(wm_txt, wm_op)
            page.insert_image(pymupdf.Rect(0, 0, W, H), stream=wm_cache[key], keep_proportion=False)

        for bl in (pag.get("blocos") or []):
            tipo = bl.get("tipo", "")
            bx = float(bl.get("x", 0)) * PDF_SCALE
            by = float(bl.get("y", 0)) * PDF_SCALE
            bw = max(1.0, float(bl.get("w", 100)) * PDF_SCALE)
            bh = max(1.0, float(bl.get("h", 40)) * PDF_SCALE)

            if tipo == "imagem":
                raw = _resolver_arquivo_ou_data(bl.get("src"), project_dir, app_dir)
                if not raw:
                    continue
                try:
                    img_b, ox, oy, dw, dh = _processar_imagem_para_bloco(
                        raw, bw / PDF_SCALE, bh / PDF_SCALE,
                        ajuste=bl.get("ajuste", "contain"),
                        opacidade=bl.get("opacidade", 1.0),
                    )
                    rx = bx + ox * PDF_SCALE
                    ry = by + oy * PDF_SCALE
                    rw = dw * PDF_SCALE
                    rh = dh * PDF_SCALE
                    page.insert_image(pymupdf.Rect(rx, ry, rx + rw, ry + rh), stream=img_b, keep_proportion=False)
                except Exception:
                    pass

            elif tipo == "forma_retangulo":
                fill_c = _hex_to_rgb01(bl.get("cor") or tema.get("corDestaque") or "#DEBF3C")
                page.draw_rect(pymupdf.Rect(bx, by, bx + bw, by + bh), color=None, fill=fill_c)

            elif tipo == "decoracao_linhas_diagonais":
                line_c = _hex_to_rgb01(bl.get("cor") or tema.get("corDestaque") or "#DEBF3C")
                esp = max(0.5, float(bl.get("espessura", 2.0)) * PDF_SCALE)
                step_px = float(bl.get("espacamento", 40.0) or 40.0)
                for sx0, sy0, sx1, sy1 in _clip_diagonal_lines(float(bl.get("x", 0)), float(bl.get("y", 0)), float(bl.get("w", 400)), float(bl.get("h", 400)), step=step_px):
                    page.draw_line(
                        pymupdf.Point(sx0 * PDF_SCALE, sy0 * PDF_SCALE),
                        pymupdf.Point(sx1 * PDF_SCALE, sy1 * PDF_SCALE),
                        color=line_c, width=esp,
                    )

            elif tipo == "logo_empresa":
                logo_b = _resolver_logo_bytes(projeto, config, project_dir, app_dir, bl.get("src"), emblema_only=(bl.get("variante") == "emblema"))
                if logo_b:
                    page.insert_image(pymupdf.Rect(bx, by, bx + bw, by + bh), stream=logo_b, keep_proportion=True)

            elif tipo == "faixa_titulo":
                fill_c = _hex_to_rgb01(bl.get("corFundo") or tema.get("corDestaque") or "#DEBF3C")
                txt_c = _hex_to_rgb01(bl.get("corTexto") or tema.get("corTextoFaixa") or "#EDE8E3")
                page.draw_rect(pymupdf.Rect(bx, by, bx + bw, by + bh), color=None, fill=fill_c)
                txt = str(bl.get("texto") or "").strip()
                if bl.get("caixaAlta", True):
                    txt = txt.upper()
                fs = float(bl.get("tamanhoPx", 42) or 42) * PDF_SCALE * 0.86
                fobj = _get_pdf_font(bl.get("fonte", "Arial"), int(bl.get("peso", 700) or 700) >= 600)
                pad_l = float(bl.get("paddingLeft", 20) or 20) * PDF_SCALE
                sp_em = float(bl.get("espacamentoEm", 0.06) or 0.0)
                align = bl.get("alinhamento", "left")
                tw = _text_width_with_spacing(txt, fobj, fs, sp_em)
                if align == "center":
                    tx = bx + max(0.0, (bw - tw) / 2.0)
                elif align == "right":
                    tx = bx + max(0.0, bw - tw - pad_l)
                else:
                    tx = bx + pad_l
                ty = by + bh / 2.0 + fs * 0.34
                _draw_text_with_spacing(page, tx, ty, txt, fobj, fs, txt_c, sp_em)

            elif tipo == "texto":
                txt_raw = str(bl.get("texto") or "")
                if bl.get("caixaAlta"):
                    txt_raw = txt_raw.upper()
                txt_c = _hex_to_rgb01(bl.get("cor") or "#FFFFFF")
                fs = float(bl.get("tamanhoPx", 32) or 32) * PDF_SCALE * 0.86
                bold = int(bl.get("peso", 400) or 400) >= 600
                fobj = _get_pdf_font(bl.get("fonte", "Arial"), bold)
                sp_em = float(bl.get("espacamentoEm", 0.0) or 0.0)
                align = bl.get("alinhamento", "left")
                lines = _wrap_text_pdf(txt_raw, fobj, fs, max(20.0, bw - 4.0))
                lh = fs * 1.24
                y_cur = by + fs
                for ln in lines:
                    if y_cur > by + bh + fs * 0.3:
                        break
                    tw = _text_width_with_spacing(ln, fobj, fs, sp_em)
                    if align == "center":
                        tx = bx + (bw - tw) / 2.0
                    elif align == "right":
                        tx = bx + (bw - tw)
                    else:
                        tx = bx
                    _draw_text_with_spacing(page, tx, y_cur, ln, fobj, fs, txt_c, sp_em)
                    y_cur += lh

    out = io.BytesIO()
    doc.save(out, deflate=True)
    doc.close()
    return out.getvalue()


# =============================================================================
# Exportação PowerPoint Editável (.pptx 16:9 - 13.333 x 7.5 in)
# =============================================================================

def _pptx_set_bg(slide, hex_color: str):
    r, g, b = _hex_to_rgb255(hex_color, (84, 84, 84))
    bg = slide.background
    fill = bg.fill
    fill.solid()
    fill.fore_color.rgb = RGBColor(r, g, b)


def _pptx_set_char_spacing(run, spacing_em: float):
    """Define espaçamento entre letras (spc em centésimos de pt) no OOXML quando > 0."""
    if not spacing_em or abs(spacing_em) < 0.01:
        return
    try:
        sz_pt = run.font.size.pt if run.font.size else 18.0
        spc = int(round(spacing_em * sz_pt * 100))
        rPr = run._r.get_or_add_rPr()
        rPr.set("spc", str(spc))
    except Exception:
        pass


def gerar_apresentacao_pptx(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> bytes:
    ap = projeto.get("apresentacao") or {}
    tema = ap.get("tema") or {}
    paginas = [p for p in (ap.get("paginas") or []) if p.get("incluirNoPdf", True) is not False]
    if not paginas:
        paginas = (ap.get("paginas") or [])[:1]

    prs = Presentation()
    prs.slide_width = Inches(PPTX_W_IN)
    prs.slide_height = Inches(PPTX_H_IN)
    blank_layout = prs.slide_layouts[6]

    wm_cache: dict[tuple[str, float], bytes] = {}

    for pag in paginas:
        slide = prs.slides.add_slide(blank_layout)
        bg_hex = pag.get("fundoCor") or tema.get("corFundo") or "#545454"
        _pptx_set_bg(slide, bg_hex)

        # Fundo oficial Canva (DF) ou marca d'água dinâmica transparente
        canva_bg = _obter_fundo_canva_df(pag, tema, config, app_dir)
        if canva_bg:
            slide.shapes.add_picture(io.BytesIO(canva_bg), Inches(0), Inches(0), width=Inches(PPTX_W_IN), height=Inches(PPTX_H_IN))
        elif pag.get("marcaDagua") and tema.get("marcaDaguaAtiva", True):
            wm_txt = str(tema.get("marcaDaguaTexto") or (config.get("empresa") or {}).get("nomeFantasia") or "DF Móveis Planejados")
            wm_op = float(tema.get("marcaDaguaOpacidade", 0.14) or 0.14)
            key = (wm_txt, wm_op)
            if key not in wm_cache:
                wm_cache[key] = _gerar_marcadagua_png(wm_txt, wm_op)
            slide.shapes.add_picture(io.BytesIO(wm_cache[key]), Inches(0), Inches(0), width=Inches(PPTX_W_IN), height=Inches(PPTX_H_IN))

        for bl in (pag.get("blocos") or []):
            tipo = bl.get("tipo", "")
            x_px = float(bl.get("x", 0))
            y_px = float(bl.get("y", 0))
            w_px = max(1.0, float(bl.get("w", 100)))
            h_px = max(1.0, float(bl.get("h", 40)))

            if tipo == "imagem":
                raw = _resolver_arquivo_ou_data(bl.get("src"), project_dir, app_dir)
                if not raw:
                    continue
                try:
                    img_b, ox, oy, dw, dh = _processar_imagem_para_bloco(
                        raw, w_px, h_px,
                        ajuste=bl.get("ajuste", "contain"),
                        opacidade=bl.get("opacidade", 1.0),
                    )
                    slide.shapes.add_picture(
                        io.BytesIO(img_b),
                        Inches((x_px + ox) * PX_TO_IN),
                        Inches((y_px + oy) * PX_TO_IN),
                        width=Inches(dw * PX_TO_IN),
                        height=Inches(dh * PX_TO_IN),
                    )
                except Exception:
                    pass

            elif tipo == "forma_retangulo":
                r, g, b = _hex_to_rgb255(bl.get("cor") or tema.get("corDestaque") or "#DEBF3C")
                shp = slide.shapes.add_shape(
                    MSO_SHAPE.RECTANGLE,
                    Inches(x_px * PX_TO_IN), Inches(y_px * PX_TO_IN),
                    Inches(w_px * PX_TO_IN), Inches(h_px * PX_TO_IN),
                )
                shp.fill.solid()
                shp.fill.fore_color.rgb = RGBColor(r, g, b)
                shp.line.fill.background()

            elif tipo == "decoracao_linhas_diagonais":
                r, g, b = _hex_to_rgb255(bl.get("cor") or tema.get("corDestaque") or "#DEBF3C")
                esp = max(0.75, float(bl.get("espessura", 2.0)) * 0.6)
                step_px = float(bl.get("espacamento", 40.0) or 40.0)
                for sx0, sy0, sx1, sy1 in _clip_diagonal_lines(x_px, y_px, w_px, h_px, step=step_px):
                    conn = slide.shapes.add_connector(
                        MSO_CONNECTOR.STRAIGHT,
                        Inches(sx0 * PX_TO_IN), Inches(sy0 * PX_TO_IN),
                        Inches(sx1 * PX_TO_IN), Inches(sy1 * PX_TO_IN),
                    )
                    conn.line.color.rgb = RGBColor(r, g, b)
                    conn.line.width = Pt(esp)

            elif tipo == "logo_empresa":
                logo_b = _resolver_logo_bytes(projeto, config, project_dir, app_dir, bl.get("src"), emblema_only=(bl.get("variante") == "emblema"))
                if logo_b:
                    try:
                        img_b, ox, oy, dw, dh = _processar_imagem_para_bloco(logo_b, w_px, h_px, ajuste="contain", opacidade=1.0)
                        slide.shapes.add_picture(
                            io.BytesIO(img_b),
                            Inches((x_px + ox) * PX_TO_IN), Inches((y_px + oy) * PX_TO_IN),
                            width=Inches(dw * PX_TO_IN), height=Inches(dh * PX_TO_IN),
                        )
                    except Exception:
                        pass

            elif tipo == "faixa_titulo":
                fr, fg, fb = _hex_to_rgb255(bl.get("corFundo") or tema.get("corDestaque") or "#DEBF3C")
                tr, tg, tb = _hex_to_rgb255(bl.get("corTexto") or tema.get("corTextoFaixa") or "#EDE8E3")
                shp = slide.shapes.add_shape(
                    MSO_SHAPE.RECTANGLE,
                    Inches(x_px * PX_TO_IN), Inches(y_px * PX_TO_IN),
                    Inches(w_px * PX_TO_IN), Inches(h_px * PX_TO_IN),
                )
                shp.fill.solid()
                shp.fill.fore_color.rgb = RGBColor(fr, fg, fb)
                shp.line.fill.background()

                tf = shp.text_frame
                tf.word_wrap = False
                tf.vertical_anchor = MSO_ANCHOR.MIDDLE
                tf.margin_left = Inches(float(bl.get("paddingLeft", 20) or 20) * PX_TO_IN)
                tf.margin_right = Inches(0.1)
                tf.margin_top = Inches(0.02)
                tf.margin_bottom = Inches(0.02)
                p = tf.paragraphs[0]
                align = bl.get("alinhamento", "left")
                p.alignment = PP_ALIGN.CENTER if align == "center" else (PP_ALIGN.RIGHT if align == "right" else PP_ALIGN.LEFT)
                txt = str(bl.get("texto") or "").strip()
                if bl.get("caixaAlta", True):
                    txt = txt.upper()
                run = p.add_run()
                run.text = txt
                run.font.name = bl.get("fonte") or "Arial"
                run.font.size = Pt(float(bl.get("tamanhoPx", 42) or 42) * 0.56)
                run.font.bold = int(bl.get("peso", 700) or 700) >= 600
                run.font.color.rgb = RGBColor(tr, tg, tb)
                _pptx_set_char_spacing(run, float(bl.get("espacamentoEm", 0.06) or 0.0))

            elif tipo == "texto":
                tr, tg, tb = _hex_to_rgb255(bl.get("cor") or "#FFFFFF")
                tb_shape = slide.shapes.add_textbox(
                    Inches(x_px * PX_TO_IN), Inches(y_px * PX_TO_IN),
                    Inches(w_px * PX_TO_IN), Inches(h_px * PX_TO_IN),
                )
                tf = tb_shape.text_frame
                tf.word_wrap = True
                tf.margin_left = Inches(0.02)
                tf.margin_right = Inches(0.02)
                tf.margin_top = Inches(0.02)
                tf.margin_bottom = Inches(0.02)
                txt = str(bl.get("texto") or "")
                if bl.get("caixaAlta"):
                    txt = txt.upper()
                align = bl.get("alinhamento", "left")
                p_align = PP_ALIGN.CENTER if align == "center" else (PP_ALIGN.RIGHT if align == "right" else PP_ALIGN.LEFT)
                fs_pt = float(bl.get("tamanhoPx", 32) or 32) * 0.56
                bold = int(bl.get("peso", 400) or 400) >= 600
                sp_em = float(bl.get("espacamentoEm", 0.0) or 0.0)

                for li, ln in enumerate(txt.splitlines() or [""]):
                    p = tf.paragraphs[0] if li == 0 else tf.add_paragraph()
                    p.alignment = p_align
                    run = p.add_run()
                    run.text = ln
                    run.font.name = bl.get("fonte") or "Arial"
                    run.font.size = Pt(fs_pt)
                    run.font.bold = bold
                    run.font.color.rgb = RGBColor(tr, tg, tb)
                    _pptx_set_char_spacing(run, sp_em)

    out = io.BytesIO()
    prs.save(out)
    return out.getvalue()
