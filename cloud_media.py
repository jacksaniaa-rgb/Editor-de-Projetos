#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
cloud_media.py — Helpers thread-safe para carregar mídias (Supabase Storage,
URLs HTTPS restritas ao host do Supabase, data URLs ou disco local) e gerar
PDF vetorial de Detalhamento em memória (compatível com Vercel e servidor local).
"""

from __future__ import annotations

import base64
import contextvars
import io
import math
import os
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import pymupdf
from PIL import Image


DEFAULT_SUPABASE_URL = "https://bevenycwikwbxnvgjspn.supabase.co"
DEFAULT_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_kZkEhOtfgKL_744VraSvFQ_gBq37jtk"
STORAGE_BUCKET = "arquivos"

_REQUEST_BEARER_TOKEN: contextvars.ContextVar[str] = contextvars.ContextVar(
    "request_bearer_token", default=""
)

MM_TO_PT = 72.0 / 25.4
PAGE_W_PT = 297.0 * MM_TO_PT
PAGE_H_PT = 210.0 * MM_TO_PT


def mm(val: float) -> float:
    return float(val) * MM_TO_PT


def get_supabase_config() -> tuple[str, str]:
    url = (
        os.environ.get("SUPABASE_URL")
        or os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
        or DEFAULT_SUPABASE_URL
    ).strip().rstrip("/")
    key = (
        os.environ.get("SUPABASE_PUBLISHABLE_KEY")
        or os.environ.get("SUPABASE_ANON_KEY")
        or os.environ.get("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")
        or DEFAULT_SUPABASE_PUBLISHABLE_KEY
    ).strip()
    return url, key


def set_request_bearer_token(token: str | None) -> contextvars.Token:
    raw = str(token or "").strip()
    if raw.lower().startswith("bearer "):
        raw = raw[7:].strip()
    return _REQUEST_BEARER_TOKEN.set(raw)


def reset_request_bearer_token(ctx_token: contextvars.Token) -> None:
    _REQUEST_BEARER_TOKEN.reset(ctx_token)


def get_request_bearer_token() -> str:
    return _REQUEST_BEARER_TOKEN.get() or ""


def is_allowed_supabase_url(url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme.lower() != "https":
            return False
        sb_url, _ = get_supabase_config()
        allowed_host = (urllib.parse.urlparse(sb_url).hostname or "").lower()
        req_host = (parsed.hostname or "").lower()
        return bool(allowed_host and req_host and req_host == allowed_host)
    except Exception:
        return False


def _download_bytes(url: str, headers: dict[str, str] | None = None, timeout: int = 20) -> bytes | None:
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if 200 <= resp.status < 300:
                return resp.read()
    except Exception:
        return None
    return None


def fetch_media_bytes(
    src: str | None,
    project_dir: str = "",
    app_dir: str = "",
    bearer_token: str | None = None,
) -> bytes | None:
    if not src:
        return None
    s = str(src).strip()
    if not s:
        return None

    # 1) Data URL inline
    if s.startswith("data:") and "," in s:
        try:
            _, b64 = s.split(",", 1)
            return base64.b64decode(b64)
        except Exception:
            return None

    # 2) Supabase Storage privado (storage://<path>)
    if s.startswith("storage://"):
        obj_path = s[len("storage://"):].lstrip("/")
        if not obj_path or ".." in obj_path.split("/"):
            return None
        sb_url, sb_key = get_supabase_config()
        token = (bearer_token if bearer_token is not None else get_request_bearer_token()).strip()
        if token.lower().startswith("bearer "):
            token = token[7:].strip()
        if not token:
            return None
        quoted_path = "/".join(urllib.parse.quote(seg, safe="") for seg in obj_path.split("/"))
        endpoint = f"{sb_url}/storage/v1/object/authenticated/{STORAGE_BUCKET}/{quoted_path}"
        return _download_bytes(
            endpoint,
            headers={
                "apikey": sb_key,
                "Authorization": f"Bearer {token}",
            },
        )

    # 3) URL HTTPS (estritamente restrita ao hostname do Supabase — proteção SSRF)
    if s.lower().startswith("https://") or s.lower().startswith("http://"):
        if not is_allowed_supabase_url(s):
            return None
        return _download_bytes(s)

    # 4) Caminho local no disco (modo desktop)
    cands: list[Path] = []
    if os.path.isabs(s):
        cands.append(Path(s))
    else:
        if project_dir:
            cands.append(Path(project_dir) / s)
        if app_dir:
            cands.append(Path(app_dir) / s)
    for c in cands:
        try:
            if c.is_file():
                return c.read_bytes()
        except Exception:
            continue
    return None


def _hex_to_rgb01(hex_str: str, fallback: tuple[float, float, float] = (0.898, 0.224, 0.208)) -> tuple[float, float, float]:
    s = str(hex_str or "").strip().lstrip("#")
    if len(s) == 6:
        try:
            return int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0
        except Exception:
            pass
    return fallback


def _resolve_font_file(font_family: str, bold: bool = True) -> tuple[str, str | None]:
    fam = str(font_family or "Arial").strip().lower()
    if os.name == "nt":
        win_fonts = Path(r"C:\Windows\Fonts")
        mapping = {
            "arial": ("arialbd.ttf" if bold else "arial.ttf"),
            "helvetica": ("arialbd.ttf" if bold else "arial.ttf"),
            "calibri": ("calibrib.ttf" if bold else "calibri.ttf"),
            "segoe ui": ("segoeuib.ttf" if bold else "segoeui.ttf"),
            "roboto": ("arialbd.ttf" if bold else "arial.ttf"),
        }
        cand = win_fonts / mapping.get(fam, mapping["arial"])
        if cand.exists():
            return f"f_{fam.replace(' ', '_')}_{'b' if bold else 'r'}", str(cand)
    else:
        linux_cands = [
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ]
        for p in linux_cands:
            if os.path.isfile(p):
                return f"f_lin_{'b' if bold else 'r'}", p
    return ("hebo" if bold else "helv"), None


def _ensure_page_font(page: pymupdf.Page, inserted: set[str], font_family: str, bold: bool = True) -> tuple[str, pymupdf.Font]:
    alias, fpath = _resolve_font_file(font_family, bold)
    if fpath:
        if alias not in inserted:
            page.insert_font(fontname=alias, fontfile=fpath)
            inserted.add(alias)
        return alias, pymupdf.Font(fontfile=fpath)
    return alias, pymupdf.Font(alias)


def _wrap_lines(text: str, font_obj: pymupdf.Font, font_pt: float, max_w_pt: float) -> list[str]:
    lines: list[str] = []
    for para in str(text or "").splitlines() or [""]:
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


def _prepare_overlay_png(img_bytes: bytes, opacity: float, rotation_deg: float, box_w_mm: float, box_h_mm: float) -> tuple[bytes, float, float]:
    with Image.open(io.BytesIO(img_bytes)) as im:
        im = im.convert("RGBA")
        if opacity < 0.999:
            alpha = im.getchannel("A").point(lambda a: int(a * max(0.0, min(1.0, opacity))))
            im.putalpha(alpha)
        px_per_mm = 11.8
        tw = max(8, int(round(box_w_mm * px_per_mm)))
        th = max(8, int(round(box_h_mm * px_per_mm)))
        im = im.resize((tw, th), Image.Resampling.LANCZOS)
        if abs(rotation_deg) > 0.05:
            im = im.rotate(-rotation_deg, expand=True, resample=Image.Resampling.BICUBIC)
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        return buf.getvalue(), im.width / px_per_mm, im.height / px_per_mm


def render_detalhamento_pdf_bytes(
    projeto: dict[str, Any],
    ids_selecionadas: list[str] | None,
    app_dir: str,
    project_dir: str = "",
) -> bytes:
    """Gera PDF vetorial A4 paisagem das pranchas selecionadas (local ou nuvem)."""
    pranchas = projeto.get("pranchas") or []
    if ids_selecionadas:
        id_set = set(ids_selecionadas)
        alvo = [p for p in pranchas if p.get("id") in id_set]
    else:
        alvo = [p for p in pranchas if p.get("selecionada", True)]
    if not alvo and pranchas:
        alvo = pranchas[:1]

    doc = pymupdf.open()
    logo_cfg = projeto.get("logo") or {}
    logo_bytes = fetch_media_bytes(logo_cfg.get("src", ""), project_dir, app_dir)
    logo_bg = _hex_to_rgb01(logo_cfg.get("bgColor", "#545454"), (0.33, 0.33, 0.33))

    if not alvo:
        page = doc.new_page(width=PAGE_W_PT, height=PAGE_H_PT)
        page.draw_rect(pymupdf.Rect(0, 0, PAGE_W_PT, PAGE_H_PT), color=None, fill=(1, 1, 1))
        page.insert_text(pymupdf.Point(mm(20), mm(105)), "Nenhuma prancha selecionada para exportacao.", fontsize=14, color=(0.2, 0.2, 0.2))

    for prancha in alvo:
        page = doc.new_page(width=PAGE_W_PT, height=PAGE_H_PT)
        inserted_fonts: set[str] = set()
        page.draw_rect(pymupdf.Rect(0, 0, PAGE_W_PT, PAGE_H_PT), color=None, fill=(1, 1, 1))

        fundo = prancha.get("fundo") or {}
        fit = fundo.get("fit") or {"x": 5.5, "y": 2.5, "w": 286.0, "h": 170.5}
        bg_bytes = fetch_media_bytes(fundo.get("src", ""), project_dir, app_dir)
        if bg_bytes:
            rect_bg = pymupdf.Rect(
                mm(fit["x"]), mm(fit["y"]),
                mm(fit["x"] + fit["w"]), mm(fit["y"] + fit["h"]),
            )
            page.insert_image(rect_bg, stream=bg_bytes, keep_proportion=False)

        def draw_overlays(target_z: str):
            for ov in prancha.get("overlays") or []:
                if ov.get("zOrder", "below_cotas") != target_z:
                    continue
                ov_bytes = fetch_media_bytes(ov.get("src", ""), project_dir, app_dir)
                if not ov_bytes:
                    continue
                ow = float(ov.get("w", 20))
                oh = float(ov.get("h", 20))
                ox = float(ov.get("x", 20))
                oy = float(ov.get("y", 20))
                cx = ox + ow / 2.0
                cy = oy + oh / 2.0
                png_b, nw, nh = _prepare_overlay_png(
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

        draw_overlays("below_cotas")

        for c in prancha.get("cotas") or []:
            x1, y1 = float(c.get("x1", 20)), float(c.get("y1", 20))
            x2, y2 = float(c.get("x2", 60)), float(c.get("y2", 20))
            texto = str(c.get("texto", "")).strip()
            font_mm = float(c.get("fontSize", 3.5))
            font_pt = font_mm * MM_TO_PT
            font_fam = str(c.get("fontFamily", "Arial"))
            font_bold = c.get("fontBold", True) is not False
            c_alias, c_fobj = _ensure_page_font(page, inserted_fonts, font_fam, font_bold)
            tick = float(c.get("tickSize", 1.3))
            cor = _hex_to_rgb01(c.get("cor", "#E53935"))

            dx, dy = x2 - x1, y2 - y1
            L = math.hypot(dx, dy)
            if L < 0.2:
                L, dx, dy = 0.2, 0.2, 0.0
            ux, uy = dx / L, dy / L
            nx, ny = -uy, ux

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

            ang = math.degrees(math.atan2(dy, dx))
            if ang > 90:
                ang -= 180
            elif ang <= -90:
                ang += 180

            tw_pt = c_fobj.text_length(texto, fontsize=font_pt)
            pill_w_mm = (tw_pt / MM_TO_PT) + 1.8
            pill_h_mm = font_mm + 1.1
            cx = 0.5 * (x1 + x2)
            cy = 0.5 * (y1 + y2)
            if L < pill_w_mm + 2.8:
                rad_ang = math.radians(ang)
                cx += math.sin(rad_ang) * 3.4
                cy += -math.cos(rad_ang) * 3.4

            rad = math.radians(ang)
            ca, sa = math.cos(rad), math.sin(rad)
            hw, hh = pill_w_mm / 2.0, pill_h_mm / 2.0
            corners = [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
            poly = [
                pymupdf.Point(mm(cx + px * ca - py * sa), mm(cy + px * sa + py * ca))
                for px, py in corners
            ]
            page.draw_polyline(poly + [poly[0]], color=None, fill=(1, 1, 1), closePath=True)

            pivot = pymupdf.Point(mm(cx), mm(cy))
            start_pt = pymupdf.Point(mm(cx) - tw_pt / 2.0, mm(cy) + font_pt * 0.35)
            page.insert_text(
                start_pt, texto, fontname=c_alias, fontsize=font_pt, color=(0, 0, 0),
                morph=(pivot, pymupdf.Matrix(-ang)),
            )

        for ch in prancha.get("chamadas") or []:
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
            ch_alias, ch_fobj = _ensure_page_font(page, inserted_fonts, font_fam, font_bold)
            cor = _hex_to_rgb01(ch.get("cor", "#E53935"))

            edge_x = max(bx, min(bx + bw, tx))
            edge_y = max(by, min(by + bh, ty))
            if bx <= tx <= bx + bw and by <= ty <= by + bh:
                edge_x, edge_y = bx + bw / 2.0, by

            page.draw_line(pymupdf.Point(mm(edge_x), mm(edge_y)), pymupdf.Point(mm(tx), mm(ty)), color=cor, width=1.15)
            page.draw_circle(pymupdf.Point(mm(tx), mm(ty)), mm(0.95), color=cor, fill=cor)

            inner_w_pt = max(10.0, mm(bw - 2.4))
            lines = _wrap_lines(texto, ch_fobj, font_pt, inner_w_pt)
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
                page.insert_text(pymupdf.Point(lx_pt, ly_pt), ln, fontname=ch_alias, fontsize=font_pt, color=(0, 0, 0))

        draw_overlays("above_cotas")

        cx, cy, cw, ch_h = 5.5, 175.0, 286.0, 30.5
        w_logo, w_mid = 50.5, 89.5
        w_obs = cw - w_logo - w_mid

        rect_logo = pymupdf.Rect(mm(cx), mm(cy), mm(cx + w_logo), mm(cy + ch_h))
        page.draw_rect(rect_logo, color=None, fill=logo_bg)
        if logo_bytes:
            rect_l_img = pymupdf.Rect(mm(cx + 2.0), mm(cy + 1.5), mm(cx + w_logo - 2.0), mm(cy + ch_h - 1.5))
            page.insert_image(rect_l_img, stream=logo_bytes, keep_proportion=True)

        car = prancha.get("carimbo") or {}
        cli_txt = str(car.get("cliente", "")).strip()
        amb_txt = str(car.get("ambiente", "")).strip()
        obs_txt = str(car.get("obs", "")).strip()
        car_fam = str(car.get("fontFamily", "Arial"))
        car_alias, car_fobj = _ensure_page_font(page, inserted_fonts, car_fam, False)

        x_mid = cx + w_logo
        page.draw_rect(pymupdf.Rect(mm(x_mid), mm(cy), mm(x_mid + w_mid), mm(cy + ch_h)), color=(0, 0, 0), fill=(1, 1, 1), width=0.75)

        lbl_pt = float(car.get("infoFontPt", 10.0) or 10.0)
        lbl_c = "Cliente:"
        px_m = mm(x_mid + 3.0)
        py_c = mm(cy + 11.2)
        page.insert_text(pymupdf.Point(px_m, py_c), lbl_c, fontname=car_alias, fontsize=lbl_pt, color=(0, 0, 0))
        uw_c = car_fobj.text_length(lbl_c, fontsize=lbl_pt)
        page.draw_line(pymupdf.Point(px_m, py_c + 1.4), pymupdf.Point(px_m + uw_c, py_c + 1.4), color=(0, 0, 0), width=0.6)
        cli_val_x = px_m + uw_c + mm(2.2)
        cli_lines = _wrap_lines(cli_txt, car_fobj, lbl_pt, max(20.0, mm(x_mid + w_mid - 2.5) - cli_val_x))
        page.insert_text(pymupdf.Point(cli_val_x, py_c), cli_lines[0] if cli_lines else "", fontname=car_alias, fontsize=lbl_pt, color=(0, 0, 0))

        lbl_a = "Ambiente:"
        py_a = mm(cy + 18.0)
        page.insert_text(pymupdf.Point(px_m, py_a), lbl_a, fontname=car_alias, fontsize=lbl_pt, color=(0, 0, 0))
        uw_a = car_fobj.text_length(lbl_a, fontsize=lbl_pt)
        page.draw_line(pymupdf.Point(px_m, py_a + 1.4), pymupdf.Point(px_m + uw_a, py_a + 1.4), color=(0, 0, 0), width=0.6)
        amb_val_x = px_m + uw_a + mm(2.2)
        amb_lines = _wrap_lines(amb_txt, car_fobj, lbl_pt, max(20.0, mm(x_mid + w_mid - 2.5) - amb_val_x))
        for idx, aln in enumerate(amb_lines[:2]):
            page.insert_text(pymupdf.Point(amb_val_x, py_a + idx * (lbl_pt * 1.24)), aln, fontname=car_alias, fontsize=lbl_pt, color=(0, 0, 0))

        x_obs = x_mid + w_mid
        page.draw_rect(pymupdf.Rect(mm(x_obs), mm(cy), mm(x_obs + w_obs), mm(cy + ch_h)), color=(0, 0, 0), fill=(1, 1, 1), width=0.75)

        obs_pt = float(car.get("obsFontPt", 10.5) or 10.5)
        obs_max_w = mm(w_obs - 5.0)
        obs_lines = _wrap_lines(obs_txt, car_fobj, obs_pt, obs_max_w)
        while len(obs_lines) * (obs_pt * 1.22) > mm(ch_h - 4.0) and obs_pt > 6.0:
            obs_pt = max(6.0, obs_pt - 0.35)
            obs_lines = _wrap_lines(obs_txt, car_fobj, obs_pt, obs_max_w)
        for idx, oln in enumerate(obs_lines):
            page.insert_text(
                pymupdf.Point(mm(x_obs + 2.6), mm(cy + 5.6) + idx * (obs_pt * 1.22)),
                oln, fontname=car_alias, fontsize=obs_pt, color=(0, 0, 0),
            )

    out_bytes = doc.tobytes(deflate=True)
    doc.close()
    return out_bytes
