#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
documentos_export.py — Geração de Orçamento (.pdf / .xlsx) e Contrato (.pdf / .docx),
valor por extenso em PT-BR, banner configurável da empresa e cópia local + Google Drive.
"""

from __future__ import annotations

import copy
import datetime
import io
import json
import math
import os
import re
from typing import Any

import openpyxl
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.drawing.image import Image as XLImage
from openpyxl.styles import Alignment, Border, Font as XLFont, PatternFill, Side
from PIL import Image, ImageDraw, ImageFont
import pymupdf
import docx
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_ALIGN_VERTICAL
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Pt, RGBColor


# =============================================================================
# Config & Utilidades
# =============================================================================

DEFAULT_CONFIG: dict[str, Any] = {
    "empresa": {
        "nomeFantasia": "",
        "razaoSocial": "",
        "cnpj": "",
        "endereco": "",
        "bairro": "",
        "cidade": "",
        "uf": "",
        "cidadeEstadoBanner": "",
        "telefone": "",
        "logoPadrao": "logo_empresa.png",
    },
    "conta": {
        "banco": "",
        "agencia": "",
        "conta": "",
        "razaoSocial": "",
        "cnpj": "",
        "pix": "",
    },
    "drive": {
        "pastaBase": "",
        "copiarAutomaticamente": True,
        "subpastaAno": True,
    },
    "numeracao": {
        "ultimoPedido": 0,
    },
    "orcamentoPadrao": {
        "validadeDias": 7,
        "valorLedMetro": 500.0,
        "multiplicadorVidroPadrao": 2,
        "obsItens": [],
        "modelosAmbiente": [],
        "acabamentosFrequentes": [],
    },
    "contratoPadrao": {
        "localAssinatura": "",
        "clausulas": [],
    },
    "ia": {
        "provedor": "gemini",
        "modelo": "gemini-2.5-flash",
        "apiKey": "",
        "instrucoesExtras": "",
    },
    "tabelaPrecos": [],
}


def carregar_config(app_dir: str) -> dict[str, Any]:
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    cfg_path = os.path.join(app_dir, "config.json")
    if os.path.exists(cfg_path):
        try:
            with open(cfg_path, "r", encoding="utf-8") as f:
                loaded = json.load(f)
            if isinstance(loaded, dict):
                for sec, val in loaded.items():
                    if isinstance(val, dict) and isinstance(cfg.get(sec), dict):
                        cfg[sec].update(val)
                    else:
                        cfg[sec] = val
        except Exception:
            pass
    return cfg


def salvar_config(app_dir: str, nova_cfg: dict[str, Any]) -> dict[str, Any]:
    cfg = carregar_config(app_dir)
    if isinstance(nova_cfg, dict):
        for sec, val in nova_cfg.items():
            if isinstance(val, dict) and isinstance(cfg.get(sec), dict):
                cfg[sec].update(val)
            else:
                cfg[sec] = val
    cfg_path = os.path.join(app_dir, "config.json")
    with open(cfg_path, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    return cfg


def proximo_pedido(app_dir: str) -> int:
    cfg = carregar_config(app_dir)
    atual = int(cfg.get("numeracao", {}).get("ultimoPedido", 0) or 0) + 1
    cfg.setdefault("numeracao", {})["ultimoPedido"] = atual
    salvar_config(app_dir, cfg)
    return atual


# =============================================================================
# Moeda e Valor por Extenso (PT-BR)
# =============================================================================

_UNIDADES = [
    "", "UM", "DOIS", "TRÊS", "QUATRO", "CINCO", "SEIS", "SETE", "OITO", "NOVE",
    "DEZ", "ONZE", "DOZE", "TREZE", "QUATORZE", "QUINZE", "DEZESSEIS", "DEZESSETE",
    "DEZOITO", "DEZENOVE",
]
_DEZENAS = [
    "", "", "VINTE", "TRINTA", "QUARENTA", "CINQUENTA",
    "SESSENTA", "SETENTA", "OITENTA", "NOVENTA",
]
_CENTENAS = [
    "", "CENTO", "DUZENTOS", "TREZENTOS", "QUATROCENTOS", "QUINHENTOS",
    "SEISCENTOS", "SETECENTOS", "OITOCENTOS", "NOVECENTOS",
]


def _centena_extenso(n: int) -> str:
    n = int(n) % 1000
    if n == 0:
        return ""
    if n == 100:
        return "CEM"
    partes = []
    c = n // 100
    r = n % 100
    if c > 0:
        partes.append(_CENTENAS[c])
    if r > 0:
        if r < 20:
            partes.append(_UNIDADES[r])
        else:
            d = r // 10
            u = r % 10
            partes.append(_DEZENAS[d])
            if u > 0:
                partes.append(_UNIDADES[u])
    return " E ".join(partes)


def _inteiro_extenso(n: int) -> str:
    if n == 0:
        return "ZERO"
    escalas = [
        ("", ""),
        ("MIL", "MIL"),
        ("MILHÃO", "MILHÕES"),
        ("BILHÃO", "BILHÕES"),
    ]
    grupos = []
    temp = n
    idx = 0
    while temp > 0:
        g = temp % 1000
        grupos.append((idx, g))
        temp //= 1000
        idx += 1

    # Remove grupos zerados mantendo os significativos
    nao_zero = [(i, g) for i, g in grupos if g > 0]
    nao_zero.reverse()

    partes: list[str] = []
    for pos, (escala_idx, g) in enumerate(nao_zero):
        nome_sing, nome_plur = escalas[escala_idx] if escala_idx < len(escalas) else ("", "")
        if escala_idx == 1 and g == 1:
            txt = "MIL"
        else:
            base = _centena_extenso(g)
            if escala_idx == 0:
                txt = base
            else:
                suf = nome_sing if g == 1 else nome_plur
                txt = f"{base} {suf}" if suf else base
        partes.append((escala_idx, g, txt))

    if not partes:
        return "ZERO"

    # Regra gramatical do "E" em PT-BR entre grupos:
    # Junta com ", " exceto o último grupo (ou antes de centena < 100 ou múltipla de 100 com 2 grupos) usando " E "
    if len(partes) == 1:
        resultado = partes[0][2]
    else:
        res = partes[0][2]
        for k in range(1, len(partes)):
            esc_i, g_val, txt = partes[k]
            eh_ultimo = (k == len(partes) - 1)
            if eh_ultimo and (esc_i == 0 and (g_val < 100 or g_val % 100 == 0)):
                res += " E " + txt
            elif esc_i == 1 and len(partes) == 2 and partes[0][0] == 2:
                # ex: 1 milhão e 500 mil
                res += " E " + txt
            else:
                res += ", " + txt
        resultado = res

    # Se terminar em milhão/bilhão e não tiver grupo < 1_000_000 (ou seja, todos abaixo zerados)
    maior_escala = nao_zero[0][0]
    tem_abaixo_milhao = any(i < 2 and g > 0 for i, g in nao_zero)
    if maior_escala >= 2 and not tem_abaixo_milhao:
        resultado += " DE"
    return resultado


def valor_por_extenso_brl(valor: Any) -> str:
    try:
        v = float(valor or 0.0)
    except Exception:
        v = 0.0
    if v < 0:
        v = abs(v)
    centavos_totais = int(round(v * 100))
    reais = centavos_totais // 100
    centavos = centavos_totais % 100

    if centavos_totais == 0:
        return "ZERO REAIS"

    partes = []
    if reais > 0:
        txt_reais = _inteiro_extenso(reais)
        moeda = "REAL" if reais == 1 else "REAIS"
        partes.append(f"{txt_reais} {moeda}")
    if centavos > 0:
        txt_cent = _inteiro_extenso(centavos)
        moeda_c = "CENTAVO" if centavos == 1 else "CENTAVOS"
        partes.append(f"{txt_cent} {moeda_c}")
    return " E ".join(partes)


def formatar_brl(valor: Any) -> str:
    try:
        v = float(valor or 0.0)
    except Exception:
        v = 0.0
    s = f"{v:,.2f}"
    # 170,471.00 -> 170.471,00
    s = s.replace(",", "_").replace(".", ",").replace("_", ".")
    return f"R$ {s}"


def normalizar_data_ddmmyyyy(data_str: str | None = None) -> str:
    if not data_str or not str(data_str).strip():
        return datetime.date.today().strftime("%d/%m/%Y")
    s = re.sub(r"/+", "/", str(data_str).strip())
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{2,4})$", s)
    if m:
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if y < 100:
            y += 2000
        return f"{d:02d}/{mo:02d}/{y:04d}"
    m_iso = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})$", s)
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        return f"{d:02d}/{mo:02d}/{y:04d}"
    return s


def limpar_nome_arquivo(nome: str) -> str:
    s = re.sub(r'[\\/:*?"<>|]+', "-", str(nome or "Cliente")).strip()
    s = re.sub(r"\s+", " ", s).strip(" .")
    return s or "Cliente"


def resolver_empresa_nome_arquivo(
    projeto: dict[str, Any] | None = None,
    config: dict[str, Any] | None = None,
    empresa_override: str = "",
) -> str:
    raw = (
        str(empresa_override or "").strip()
        or str((projeto or {}).get("empresa") or "").strip()
        or str(((config or {}).get("empresa") or {}).get("nomeFantasia") or "").strip()
    )
    if not raw:
        return ""
    curto = re.sub(r"\b(M[oó]veis)\s+Planejados?\b", r"\1", raw, flags=re.IGNORECASE).strip()
    s = re.sub(r'[\\/:*?"<>|]+', "-", curto).strip()
    s = re.sub(r"\s+", " ", s).strip(" .")
    return s


def montar_base_nome_arquivo(
    tipo_doc: str,
    cliente: str,
    data_str: str | None = None,
    projeto: dict[str, Any] | None = None,
    config: dict[str, Any] | None = None,
    empresa_override: str = "",
) -> tuple[str, str, str]:
    data_norm = normalizar_data_ddmmyyyy(data_str)
    data_arq = data_norm.replace("/", "-")
    ano = data_norm.split("/")[-1] if "/" in data_norm else str(datetime.date.today().year)
    cli = limpar_nome_arquivo(cliente)
    emp = resolver_empresa_nome_arquivo(projeto, config, empresa_override)
    prefixo = f"{tipo_doc} {emp} {ano}".strip() if emp else f"{tipo_doc} {ano}".strip()
    base_nome = f"{prefixo} - {cli} - {data_arq}"
    return base_nome, ano, cli


def _caminho_unico(pasta: str, base_sem_ext: str, ext: str) -> str:
    ext = ext if ext.startswith(".") else f".{ext}"
    cand = os.path.join(pasta, f"{base_sem_ext}{ext}")
    if not os.path.exists(cand):
        return cand
    n = 2
    while True:
        cand = os.path.join(pasta, f"{base_sem_ext} ({n}){ext}")
        if not os.path.exists(cand):
            return cand
        n += 1


def salvar_local_e_drive(
    conteudo_bytes: bytes,
    cliente: str,
    tipo_doc: str,
    ext: str,
    data_str: str | None,
    local_dir: str,
    config: dict[str, Any],
    empresa: str = "",
) -> dict[str, Any]:
    base_nome, ano, cliente_limpo = montar_base_nome_arquivo(
        tipo_doc, cliente, data_str, config=config, empresa_override=empresa
    )

    os.makedirs(local_dir, exist_ok=True)
    local_path = _caminho_unico(local_dir, base_nome, ext)
    with open(local_path, "wb") as f:
        f.write(conteudo_bytes)

    drive_cfg = config.get("drive", {}) or {}
    pasta_base = (drive_cfg.get("pastaBase") or "").strip()
    copiar_auto = bool(drive_cfg.get("copiarAutomaticamente", True))
    subpasta_ano = bool(drive_cfg.get("subpastaAno", True))

    drive_ok = False
    drive_path = ""
    drive_erro = ""

    if not copiar_auto:
        drive_erro = "Cópia automática para o Google Drive desativada nas Configurações."
    elif not pasta_base:
        drive_erro = "Pasta base do Google Drive não configurada em Configurações."
    elif not os.path.isdir(pasta_base):
        drive_erro = f"Pasta do Google Drive não encontrada: {pasta_base}"
    else:
        try:
            sub_dir = os.path.join(pasta_base, ano, cliente_limpo) if subpasta_ano else os.path.join(pasta_base, cliente_limpo)
            os.makedirs(sub_dir, exist_ok=True)
            drive_path = _caminho_unico(sub_dir, base_nome, ext)
            with open(drive_path, "wb") as f:
                f.write(conteudo_bytes)
            drive_ok = True
        except Exception as e:
            drive_erro = f"Falha ao copiar para o Drive: {e}"

    return {
        "localPath": local_path,
        "localDir": local_dir,
        "filename": os.path.basename(local_path),
        "driveOk": drive_ok,
        "drivePath": drive_path,
        "driveDir": os.path.dirname(drive_path) if drive_path else "",
        "driveErro": drive_erro,
    }


# =============================================================================
# Banner Cabecalho Dinâmico (Logo + Dados da Empresa em config.json)
# =============================================================================

def _resolver_logo_path(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> str | None:
    candidatos = []
    proj_logo = (projeto.get("logo") or {}).get("src")
    if proj_logo:
        if os.path.isabs(proj_logo):
            candidatos.append(proj_logo)
        else:
            candidatos.append(os.path.join(project_dir, proj_logo))
    cfg_logo = (config.get("empresa") or {}).get("logoPadrao")
    if cfg_logo:
        if os.path.isabs(cfg_logo):
            candidatos.append(cfg_logo)
        else:
            candidatos.append(os.path.join(app_dir, cfg_logo))
            candidatos.append(os.path.join(project_dir, cfg_logo))
    for p in candidatos:
        if p and os.path.isfile(p):
            return p
    return None


_PYMUPDF_FONT_BYTES_CACHE: dict[bool, bytes] = {}


def _load_pil_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    cands = (
        [
            r"C:\Windows\Fonts\arialbd.ttf",
            r"C:\Windows\Fonts\calibrib.ttf",
            r"C:\Windows\Fonts\segoeuib.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ]
        if bold
        else [
            r"C:\Windows\Fonts\arial.ttf",
            r"C:\Windows\Fonts\calibri.ttf",
            r"C:\Windows\Fonts\segoeui.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ]
    )
    for p in cands:
        if os.path.isfile(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    # Fallback escalável garantido via fonte embutida do PyMuPDF (funciona na Vercel/Linux sem TTFs do sistema)
    try:
        buf = _PYMUPDF_FONT_BYTES_CACHE.get(bool(bold))
        if buf is None:
            buf = bytes(pymupdf.Font("hebo" if bold else "helv").buffer)
            _PYMUPDF_FONT_BYTES_CACHE[bool(bold)] = buf
        return ImageFont.truetype(io.BytesIO(buf), size)
    except Exception:
        pass
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _draw_spaced_text(
    draw: ImageDraw.ImageDraw,
    x: float,
    y: float,
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    fill: tuple[int, int, int, int],
    tracking_px: float = 0.0,
) -> float:
    """Desenha texto com espaçamento entre letras (tracking) e retorna a largura total."""
    if not text:
        return 0.0
    if tracking_px <= 0.1:
        draw.text((x, y), text, font=font, fill=fill)
        try:
            return float(draw.textlength(text, font=font))
        except Exception:
            bb = draw.textbbox((0, 0), text, font=font)
            return float(bb[2] - bb[0])
    cur_x = float(x)
    for i, ch in enumerate(text):
        draw.text((cur_x, y), ch, font=font, fill=fill)
        try:
            cw = float(draw.textlength(ch, font=font))
        except Exception:
            bb = draw.textbbox((0, 0), ch, font=font)
            cw = float(bb[2] - bb[0])
        cur_x += cw
        if i < len(text) - 1:
            cur_x += tracking_px
    return cur_x - float(x)


def _measure_spaced_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    tracking_px: float = 0.0,
) -> float:
    if not text:
        return 0.0
    try:
        base_w = float(draw.textlength(text, font=font))
    except Exception:
        bb = draw.textbbox((0, 0), text, font=font)
        base_w = float(bb[2] - bb[0])
    return base_w + max(0, len(text) - 1) * max(0.0, tracking_px)


def _carregar_logo_banner_bytes(
    projeto: dict[str, Any],
    config: dict[str, Any],
    project_dir: str,
    app_dir: str,
) -> tuple[bytes | None, bool]:
    """Retorna (bytes, veio_de_logo_apresentacao)."""
    emp = config.get("empresa") or {}
    cfg_logo_ap = (emp.get("logoApresentacao") or "").strip()
    if cfg_logo_ap:
        try:
            import cloud_media as cm
            b = cm.fetch_media_bytes(cfg_logo_ap, project_dir, app_dir)
            if b:
                return b, True
        except Exception:
            pass
    b = _carregar_logo_bytes(projeto, config, project_dir, app_dir)
    return b, False


def _carregar_logo_bytes(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> bytes | None:
    try:
        import cloud_media as cm
        proj_logo = (projeto.get("logo") or {}).get("src")
        if proj_logo:
            b = cm.fetch_media_bytes(proj_logo, project_dir, app_dir)
            if b:
                return b
        cfg_logo = (config.get("empresa") or {}).get("logoPadrao")
        if cfg_logo:
            b = cm.fetch_media_bytes(cfg_logo, project_dir, app_dir)
            if b:
                return b
    except Exception:
        pass
    logo_path = _resolver_logo_path(projeto, config, project_dir, app_dir)
    if logo_path:
        try:
            with open(logo_path, "rb") as f:
                return f.read()
        except Exception:
            pass
    return None


def gerar_banner_cabecalho_png(
    projeto: dict[str, Any],
    config: dict[str, Any],
    project_dir: str,
    app_dir: str,
    prefixo_cnpj: bool = False,
    largura: int = 2100,
    altura: int = 360,
) -> bytes:
    bg_color = (84, 84, 84, 255)
    gold_bar = (214, 168, 41, 255)
    gold_line = (164, 132, 54, 255)

    img = Image.new("RGBA", (largura, altura), bg_color)
    draw = ImageDraw.Draw(img)

    # Faixas diagonais douradas decorativas na direita (fiel ao padrão)
    bar_h = max(12, int(altura * 0.045))
    body_h = altura - bar_h
    for x_start in range(int(largura * 0.72), largura + body_h, 30):
        draw.line([(x_start, body_h), (x_start + body_h, 0)], fill=gold_line, width=3)

    # Barra dourada inferior
    draw.rectangle([(0, body_h), (largura, altura)], fill=gold_bar)

    emp = config.get("empresa", {}) or {}
    ap_pad = config.get("apresentacaoPadrao", {}) or {}

    # Logo à esquerda (emblema recortado + marca horizontal quando for logo de carimbo)
    logo_bytes, is_custom_ap_logo = _carregar_logo_banner_bytes(projeto, config, project_dir, app_dir)
    logo_path = bool(logo_bytes)
    if logo_bytes:
        try:
            import apresentacao_export as apexp

            raw_im = Image.open(io.BytesIO(logo_bytes)).convert("RGBA")
            rw, rh = raw_im.size
            c00 = raw_im.getpixel((2, 2)) if rw > 4 and rh > 4 else raw_im.getpixel((0, 0))
            is_dark_grey_bg = (
                c00[3] > 200
                and abs(c00[0] - c00[1]) <= 10
                and abs(c00[1] - c00[2]) <= 10
                and 62 <= c00[0] <= 105
            )
            is_carimbo_stacked = (not is_custom_ap_logo) and is_dark_grey_bg and (rw > rh * 1.6)

            if is_carimbo_stacked:
                em_bytes = apexp._preparar_logo_transparente_png(logo_bytes, emblema_only=True)
                lg = Image.open(io.BytesIO(em_bytes)).convert("RGBA") if em_bytes else raw_im
                lw, lh = lg.size
                target_h = int(body_h * 0.88)
                scale = target_h / max(1, lh)
                nw = int(round(lw * scale))
                nh = int(round(lh * scale))
                max_em_w = int(largura * 0.20)
                if nw > max_em_w:
                    scale = max_em_w / max(1, lw)
                    nw = int(round(lw * scale))
                    nh = int(round(lh * scale))
                lg_res = lg.resize((max(1, nw), max(1, nh)), Image.Resampling.LANCZOS)
                lx = 48
                ly = (body_h - nh) // 2
                img.paste(lg_res, (lx, ly), lg_res)

                # Texto horizontal da marca ao lado do emblema (fiel ao cabeçalho DF original)
                titulo_top = str(ap_pad.get("tituloCapa") or emp.get("nomeFantasia") or "").strip().upper()
                subtitulo_bot = str(ap_pad.get("subtituloCapa") or "").strip().upper()
                if titulo_top and titulo_top == subtitulo_bot:
                    subtitulo_bot = ""
                tx = lx + nw + 28
                max_text_w = max(200, int(largura * 0.56) - tx)

                if titulo_top and subtitulo_bot:
                    fs_top = 34
                    tr_top = 3.0
                    fs_bot = 56
                    tr_bot = 5.0
                    f_top = _load_pil_font(fs_top, bold=False)
                    f_bot = _load_pil_font(fs_bot, bold=False)
                    w_bot = _measure_spaced_text(draw, subtitulo_bot, f_bot, tr_bot)
                    w_top = _measure_spaced_text(draw, titulo_top, f_top, tr_top)
                    if max(w_bot, w_top) > max_text_w:
                        fit = max_text_w / max(1.0, max(w_bot, w_top))
                        fs_top = max(18, int(round(fs_top * fit)))
                        fs_bot = max(26, int(round(fs_bot * fit)))
                        tr_top *= fit
                        tr_bot *= fit
                        f_top = _load_pil_font(fs_top, bold=False)
                        f_bot = _load_pil_font(fs_bot, bold=False)
                    gap = 12
                    total_bh = fs_top + gap + fs_bot
                    ty0 = (body_h - total_bh) // 2 - 4
                    _draw_spaced_text(draw, tx, ty0, titulo_top, f_top, (255, 255, 255, 255), tr_top)
                    _draw_spaced_text(draw, tx, ty0 + fs_top + gap, subtitulo_bot, f_bot, (222, 191, 60, 255), tr_bot)
                elif titulo_top:
                    fs_top = 52
                    tr_top = 4.0
                    f_top = _load_pil_font(fs_top, bold=False)
                    w_top = _measure_spaced_text(draw, titulo_top, f_top, tr_top)
                    if w_top > max_text_w:
                        fit = max_text_w / max(1.0, w_top)
                        fs_top = max(24, int(round(fs_top * fit)))
                        tr_top *= fit
                        f_top = _load_pil_font(fs_top, bold=False)
                    ty0 = (body_h - fs_top) // 2 - 4
                    _draw_spaced_text(draw, tx, ty0, titulo_top, f_top, (222, 191, 60, 255), tr_top)
            else:
                clean_bytes = apexp._preparar_logo_transparente_png(logo_bytes, emblema_only=False)
                lg = Image.open(io.BytesIO(clean_bytes)).convert("RGBA") if clean_bytes else raw_im
                lw, lh = lg.size
                target_h = int(body_h * 0.88)
                scale = target_h / max(1, lh)
                nw = int(round(lw * scale))
                nh = int(round(lh * scale))
                max_w = int(largura * 0.48)
                if nw > max_w:
                    scale = max_w / max(1, lw)
                    nw = int(round(lw * scale))
                    nh = int(round(lh * scale))
                lg_res = lg.resize((max(1, nw), max(1, nh)), Image.Resampling.LANCZOS)
                lx = 50
                ly = (body_h - nh) // 2
                img.paste(lg_res, (lx, ly), lg_res)
        except Exception:
            pass

    # Bloco de texto branco à direita (vindo exclusivamente do config.json)
    cnpj = (emp.get("cnpj") or "").strip()
    if prefixo_cnpj and cnpj and not cnpj.upper().startswith("CNPJ"):
        linha_cnpj = f"CNPJ {cnpj}"
    else:
        linha_cnpj = cnpj

    cidade_banner = (emp.get("cidadeEstadoBanner") or "").strip()
    if not cidade_banner:
        cid = (emp.get("cidade") or "").strip()
        uf = (emp.get("uf") or "").strip()
        cidade_banner = f"{cid}-{uf}" if cid and uf else (cid or uf)

    linhas = [
        linha_cnpj,
        (emp.get("endereco") or "").strip(),
        (emp.get("bairro") or "").strip(),
        cidade_banner,
        (emp.get("telefone") or "").strip(),
    ]
    linhas = [ln for ln in linhas if ln]

    if not logo_path and emp.get("nomeFantasia"):
        f_title = _load_pil_font(54, bold=True)
        draw.text((70, body_h // 2 - 30), str(emp.get("nomeFantasia")), font=f_title, fill=(255, 255, 255, 255))

    info_size = 33
    font_info = _load_pil_font(info_size, bold=True)
    if linhas:
        max_right_w = int(largura * 0.41)
        max_lw = 0
        for ln in linhas:
            bbox = draw.textbbox((0, 0), ln, font=font_info)
            max_lw = max(max_lw, bbox[2] - bbox[0])
        if max_lw > max_right_w and max_lw > 0:
            fit_r = max_right_w / float(max_lw)
            info_size = max(24, int(round(info_size * fit_r)))
            font_info = _load_pil_font(info_size, bold=True)
        line_h = int(round(info_size * 1.28))
        total_th = len(linhas) * line_h
        y_cur = max(18, (body_h - total_th) // 2)
        x_center = int(largura * 0.76)
        for ln in linhas:
            bbox = draw.textbbox((0, 0), ln, font=font_info)
            tw = bbox[2] - bbox[0]
            # Sombra sutil para legibilidade sobre listras diagonais
            draw.text((x_center - tw // 2 + 1, y_cur + 1), ln, font=font_info, fill=(45, 45, 45, 130))
            draw.text((x_center - tw // 2, y_cur), ln, font=font_info, fill=(255, 255, 255, 255))
            y_cur += line_h

    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="PNG")
    return buf.getvalue()


# =============================================================================
# Helpers de Texto & Fontes PDF (PyMuPDF)
# =============================================================================

def _split_titulo_desc(item: dict[str, Any]) -> tuple[str, str]:
    """Separa '<Ambiente> 100% MDF:' (negrito) e o restante da descrição."""
    titulo = (item.get("titulo") or item.get("ambiente") or "Ambiente").strip()
    desc = (item.get("descricao") or "").strip()
    # Remove prefixo "OBS:" se veio direto da prancha
    desc_clean = re.sub(r"^\s*OBS\s*:\s*", "", desc, flags=re.IGNORECASE).strip()

    # Se a descrição já começa com "<titulo> 100% MDF:" ou "... 100% MDF:"
    m = re.match(r"^([^:\n]{2,60}?100%\s*MDF\s*:)\s*(.*)$", desc_clean, flags=re.IGNORECASE | re.DOTALL)
    if m:
        return m.group(1).strip(), m.group(2).strip()

    # Caso título já contenha "100% MDF"
    if re.search(r"100%\s*MDF", titulo, flags=re.IGNORECASE):
        prefix = titulo if titulo.endswith(":") else f"{titulo}:"
    else:
        prefix = f"{titulo} 100% MDF:"

    # Evita duplicar "<titulo>:" logo no começo de desc_clean
    m2 = re.match(rf"^{re.escape(titulo)}\s*:?\s*(.*)$", desc_clean, flags=re.IGNORECASE | re.DOTALL)
    if m2 and desc_clean.lower().startswith(titulo.lower()):
        resto = m2.group(1).strip()
        if resto.lower().startswith("100% mdf:"):
            resto = resto[len("100% mdf:"):].strip()
        desc_clean = resto
    return prefix, desc_clean


def _get_pdf_fonts() -> tuple[pymupdf.Font, pymupdf.Font, pymupdf.Font, pymupdf.Font]:
    """Carrega Arial Regular/Bold/Italic/BoldItalic do Windows ou fallback padrão."""
    cands = [
        (r"C:\Windows\Fonts\arial.ttf", "arial-reg"),
        (r"C:\Windows\Fonts\arialbd.ttf", "arial-bld"),
        (r"C:\Windows\Fonts\ariali.ttf", "arial-ita"),
        (r"C:\Windows\Fonts\arialbi.ttf", "arial-bi"),
    ]
    loaded = []
    fallback = ["helv", "hebo", "heit", "hebi"]
    for idx, (fp, _name) in enumerate(cands):
        if os.path.isfile(fp):
            loaded.append(pymupdf.Font(fontfile=fp))
        else:
            loaded.append(pymupdf.Font(fallback[idx]))
    return loaded[0], loaded[1], loaded[2], loaded[3]


def _wrap_tokens(tokens: list[tuple[str, pymupdf.Font, bool]], max_w: float, fontsize: float) -> list[list[tuple[str, pymupdf.Font]]]:
    """Quebra lista de tokens (texto, font, eh_espaco) em linhas respeitando max_w."""
    lines: list[list[tuple[str, pymupdf.Font]]] = [[]]
    cur_w = 0.0

    for text, font, _is_space in tokens:
        if text == "\n":
            lines.append([])
            cur_w = 0.0
            continue
        w = font.text_length(text, fontsize=fontsize)
        if cur_w == 0.0 and text.strip() == "":
            continue
        if cur_w + w <= max_w or cur_w == 0.0:
            lines[-1].append((text, font))
            cur_w += w
        else:
            # Inicia nova linha (pula espaço inicial)
            lines.append([])
            cur_w = 0.0
            if text.strip() != "":
                lines[-1].append((text, font))
                cur_w = w
    if len(lines) > 1 and not lines[-1]:
        lines.pop()
    return lines


def _tokenize_plain(text: str, font: pymupdf.Font) -> list[tuple[str, pymupdf.Font, bool]]:
    out: list[tuple[str, pymupdf.Font, bool]] = []
    for para_i, para in enumerate(str(text or "").split("\n")):
        if para_i > 0:
            out.append(("\n", font, False))
        parts = re.split(r"(\s+)", para)
        for p in parts:
            if not p:
                continue
            out.append((p, font, p.isspace()))
    return out


def _draw_wrapped_lines(
    page: pymupdf.Page,
    x: float,
    y_top: float,
    lines: list[list[tuple[str, pymupdf.Font]]],
    fontsize: float,
    line_height: float,
    color=(0, 0, 0),
    align: str = "left",
    box_w: float = 0.0,
) -> float:
    y = y_top + fontsize
    for ln in lines:
        total_w = sum(f.text_length(t, fontsize=fontsize) for t, f in ln)
        if align == "center":
            cx = x + max(0.0, (box_w - total_w) / 2.0)
        elif align == "right":
            cx = x + max(0.0, box_w - total_w)
        else:
            cx = x
        for t, f in ln:
            if t:
                tw = pymupdf.TextWriter(page.rect)
                tw.append((cx, y), t, font=f, fontsize=fontsize)
                tw.write_text(page, color=color)
                cx += f.text_length(t, fontsize=fontsize)
        y += line_height
    return y_top + len(lines) * line_height


# =============================================================================
# ORÇAMENTO: Formas de Pagamento + .XLSX e .PDF
# =============================================================================

def _calcular_formas_pagamento_orc(orc: dict[str, Any], total_soma: float) -> dict[str, Any] | None:
    fp = orc.get("formasPagamento")
    if not isinstance(fp, dict) or not fp.get("ativo"):
        return None
    opcoes = fp.get("opcoes") or []
    linhas = []
    tot = max(0.0, float(total_soma or 0.0))
    for op in opcoes:
        if not isinstance(op, dict) or not op.get("ativo", True):
            continue
        is_avista = (str(op.get("tipo") or "parcelado").lower() == "avista")
        try:
            d1 = max(0.0, min(99.9, float(str(op.get("desc1") or 0).replace(",", "."))))
        except Exception:
            d1 = 0.0
        try:
            d2 = max(0.0, min(99.9, float(str(op.get("desc2") or 0).replace(",", "."))))
        except Exception:
            d2 = 0.0
        try:
            n_parc = 1 if is_avista else max(1, int(op.get("parcelas") or 1))
        except Exception:
            n_parc = 1
        total_liq = round(tot * (1.0 - d1 / 100.0) * (1.0 - d2 / 100.0), 2)
        val_exibido = total_liq if is_avista else round(total_liq / n_parc, 2)
        label = "À vista:" if is_avista else f"{n_parc}X de:"
        linhas.append({
            "label": label,
            "is_avista": is_avista,
            "parcelas": n_parc,
            "d1": d1,
            "d2": d2,
            "total_liq": total_liq,
            "valor": val_exibido,
        })
    if not linhas:
        return None
    return {
        "titulo": str(fp.get("titulo") or "Formas de pagamentos").strip() or "Formas de pagamentos",
        "linhas": linhas,
        "nota": str(fp.get("nota") or "").strip(),
    }


def gerar_orcamento_xlsx(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> bytes:
    orc = projeto.get("orcamento") or {}
    cliente = (orc.get("cliente") or "").strip() or (projeto.get("pranchas", [{}])[0].get("cliente") if projeto.get("pranchas") else "") or ""
    data_orc = normalizar_data_ddmmyyyy(orc.get("data"))
    validade = int(orc.get("validadeDias") or config.get("orcamentoPadrao", {}).get("validadeDias", 7) or 7)
    itens = orc.get("itens") or []
    obs_itens = orc.get("obsItens")
    if obs_itens is None:
        obs_itens = config.get("orcamentoPadrao", {}).get("obsItens", [])

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Plan1"
    ws.views.sheetView[0].showGridLines = True

    ws.column_dimensions["A"].width = 45
    ws.column_dimensions["B"].width = 16
    ws.column_dimensions["C"].width = 16
    ws.column_dimensions["D"].width = 22

    gold_side = Side(style="thin", color="FFC000")
    gold_border = Border(left=gold_side, right=gold_side, top=gold_side, bottom=gold_side)
    dark_fill = PatternFill(start_color="545454", end_color="545454", fill_type="solid")

    # Banner A1:D2
    ws.row_dimensions[1].height = 54
    ws.row_dimensions[2].height = 54
    for r in (1, 2):
        for c in range(1, 5):
            ws.cell(r, c).fill = dark_fill

    banner_bytes = gerar_banner_cabecalho_png(projeto, config, project_dir, app_dir, prefixo_cnpj=False)
    xl_img = XLImage(io.BytesIO(banner_bytes))
    xl_img.width = 685
    xl_img.height = 138
    ws.add_image(xl_img, "A1")

    # Linha 3: Data | CLIENTE
    ws.row_dimensions[3].height = 22
    c_data = ws.cell(3, 1, data_orc)
    c_data.font = XLFont(name="Calibri", size=11, bold=True, italic=True)
    c_data.alignment = Alignment(horizontal="center", vertical="center")

    ws.merge_cells("B3:D3")
    c_cli = ws.cell(3, 2, f"CLIENTE: {cliente}")
    c_cli.font = XLFont(name="Calibri", size=11, bold=True, italic=True)
    c_cli.alignment = Alignment(horizontal="left", vertical="center")
    for c in range(1, 5):
        ws.cell(3, c).border = gold_border

    # Linha 4: Cabeçalho tabela
    ws.row_dimensions[4].height = 22
    c_h1 = ws.cell(4, 1, "Ambientes")
    c_h1.font = XLFont(name="Calibri", size=11, bold=True)
    c_h1.alignment = Alignment(horizontal="center", vertical="center")
    c_h4 = ws.cell(4, 4, "TOTAL")
    c_h4.font = XLFont(name="Calibri", size=11, bold=True)
    c_h4.alignment = Alignment(horizontal="center", vertical="center")
    for c in range(1, 5):
        ws.cell(4, c).border = gold_border

    # Itens
    font_reg = InlineFont(rFont="Calibri", sz=11, b=False)
    font_bld = InlineFont(rFont="Calibri", sz=11, b=True)
    start_row = 5
    cur_row = start_row

    for it in itens:
        prefix, body = _split_titulo_desc(it)
        if body:
            sep = "\n" if "\n" in body else " "
            rt = CellRichText(TextBlock(font_bld, f"{prefix}{sep}"), TextBlock(font_reg, body))
            full_len_text = f"{prefix}{sep}{body}"
        else:
            rt = CellRichText(TextBlock(font_bld, prefix))
            full_len_text = prefix

        cell_desc = ws.cell(cur_row, 1, rt)
        cell_desc.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)

        val_raw = it.get("valor")
        cell_val = ws.cell(cur_row, 4)
        if val_raw is not None and str(val_raw).strip() != "":
            cell_val.value = _arredondar_real_inteiro_py(val_raw)
        else:
            cell_val.value = 0.0
        cell_val.number_format = '"R$" * #,##0.00'
        cell_val.font = XLFont(name="Calibri", size=11)
        cell_val.alignment = Alignment(horizontal="right", vertical="center")

        for c in range(1, 5):
            ws.cell(cur_row, c).border = gold_border

        # Altura dinâmica para não cortar texto na col A (45 chars de largura útil)
        n_linhas = 0
        for par in full_len_text.split("\n"):
            n_linhas += max(1, (len(par) + 42) // 43)
        ws.row_dimensions[cur_row].height = max(24, n_linhas * 15.5 + 8)
        cur_row += 1

    last_item_row = cur_row - 1
    # Linha TOTAL (com validade à esquerda na col. A e TOTAL em B:C)
    ws.row_dimensions[cur_row].height = 24
    c_val_lbl = ws.cell(cur_row, 1, f"Orçamento válido por {validade} dias.")
    c_val_lbl.font = XLFont(name="Calibri", size=10, italic=True, color="484A50")
    c_val_lbl.alignment = Alignment(horizontal="left", vertical="center")

    ws.merge_cells(start_row=cur_row, start_column=2, end_row=cur_row, end_column=3)
    c_tot_lbl = ws.cell(cur_row, 2, "TOTAL")
    c_tot_lbl.font = XLFont(name="Calibri", size=11, bold=True)
    c_tot_lbl.alignment = Alignment(horizontal="right", vertical="center")

    c_tot_val = ws.cell(cur_row, 4)
    if last_item_row >= start_row:
        c_tot_val.value = f"=SUM(D{start_row}:D{last_item_row})"
    else:
        c_tot_val.value = 0.0
    c_tot_val.number_format = '"R$" * #,##0.00'
    c_tot_val.font = XLFont(name="Calibri", size=11, bold=True)
    c_tot_val.alignment = Alignment(horizontal="right", vertical="center")
    for c in range(1, 5):
        ws.cell(cur_row, c).border = gold_border
    tot_row = cur_row
    total_soma_xl = sum(_arredondar_real_inteiro_py(it.get("valor")) for it in itens)
    cur_row += 1

    # Bloco opcional: Formas de pagamentos (com fórmulas reais do Excel)
    fp_data = _calcular_formas_pagamento_orc(orc, total_soma_xl)
    if fp_data:
        yellow_fill = PatternFill("solid", fgColor="FFC000")
        ws.row_dimensions[cur_row].height = 10
        ws.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=4)
        cur_row += 1

        # Faixa amarela: título
        ws.row_dimensions[cur_row].height = 22
        ws.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=4)
        c_fp_t = ws.cell(cur_row, 1, fp_data["titulo"])
        c_fp_t.font = XLFont(name="Calibri", size=11, bold=True)
        c_fp_t.alignment = Alignment(horizontal="center", vertical="center")
        for c in range(1, 5):
            ws.cell(cur_row, c).fill = yellow_fill
            ws.cell(cur_row, c).border = gold_border
        cur_row += 1

        for ln in fp_data["linhas"]:
            ws.row_dimensions[cur_row].height = 21
            ws.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=3)
            c_lbl = ws.cell(cur_row, 1, ln["label"])
            c_lbl.font = XLFont(name="Calibri", size=11, bold=True)
            c_lbl.alignment = Alignment(horizontal="right", vertical="center")

            c_val = ws.cell(cur_row, 4)
            f1 = f"*(1-{ln['d1']/100.0:.6g})" if ln["d1"] > 0 else ""
            f2 = f"*(1-{ln['d2']/100.0:.6g})" if ln["d2"] > 0 else ""
            if ln["is_avista"]:
                c_val.value = f"=ROUND(D{tot_row}{f1}{f2},2)"
            elif not f1 and not f2:
                c_val.value = f"=ROUND(D{tot_row}/{ln['parcelas']},2)"
            else:
                c_val.value = f"=ROUND((D{tot_row}{f1}{f2})/{ln['parcelas']},2)"
            c_val.number_format = '"R$" * #,##0.00'
            c_val.font = XLFont(name="Calibri", size=11, bold=True)
            c_val.alignment = Alignment(horizontal="right", vertical="center")
            for c in range(1, 5):
                ws.cell(cur_row, c).border = gold_border
            cur_row += 1

        if fp_data["nota"]:
            ws.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=4)
            c_fp_n = ws.cell(cur_row, 1, fp_data["nota"])
            c_fp_n.font = XLFont(name="Calibri", size=10.5, bold=True)
            c_fp_n.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            n_l_fp = max(1, (len(fp_data["nota"]) + 82) // 84)
            ws.row_dimensions[cur_row].height = max(22, n_l_fp * 15 + 6)
            for c in range(1, 5):
                ws.cell(cur_row, c).fill = yellow_fill
                ws.cell(cur_row, c).border = gold_border
            cur_row += 1

        ws.row_dimensions[cur_row].height = 10
        ws.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=4)
        cur_row += 1

    # Observações
    obs_ativas = []
    for obs in obs_itens:
        if isinstance(obs, dict):
            if not obs.get("ativo", True):
                continue
            txt = (obs.get("texto") or "").strip()
        else:
            txt = str(obs).strip()
        if txt:
            obs_ativas.append(txt)

    if obs_ativas:
        ws.row_dimensions[cur_row].height = 20
        c_obs_h = ws.cell(cur_row, 1, "Observações:")
        c_obs_h.font = XLFont(name="Calibri", size=10, bold=True)
        cur_row += 1

        for txt in obs_ativas:
            ws.merge_cells(start_row=cur_row, start_column=1, end_row=cur_row, end_column=4)
            c_o = ws.cell(cur_row, 1, f" - {txt}")
            c_o.font = XLFont(name="Calibri", size=10)
            c_o.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
            n_l = max(1, (len(txt) + 88) // 90)
            ws.row_dimensions[cur_row].height = max(18, n_l * 14.5 + 3)
            cur_row += 1

    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = ws.ORIENTATION_PORTRAIT
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def gerar_orcamento_pdf(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> bytes:
    orc = projeto.get("orcamento") or {}
    cliente = (orc.get("cliente") or "").strip() or (projeto.get("pranchas", [{}])[0].get("cliente") if projeto.get("pranchas") else "") or ""
    data_orc = normalizar_data_ddmmyyyy(orc.get("data"))
    validade = int(orc.get("validadeDias") or config.get("orcamentoPadrao", {}).get("validadeDias", 7) or 7)
    itens = orc.get("itens") or []
    obs_itens = orc.get("obsItens")
    if obs_itens is None:
        obs_itens = config.get("orcamentoPadrao", {}).get("obsItens", [])

    f_reg, f_bld, f_ita, f_bi = _get_pdf_fonts()

    doc = pymupdf.open()
    W, H = 595.28, 841.89  # A4 Portrait
    ML, MR, MT, MB = 26.0, 26.0, 24.0, 26.0
    footer_h = 18.0
    usable_bottom = H - MB - footer_h
    CW = W - ML - MR
    col1_w = CW * 0.795
    col2_w = CW - col1_w
    gold_rgb = (240 / 255.0, 184 / 255.0, 24 / 255.0)
    yellow_rgb = (1.0, 0.753, 0.0)
    tint_bg = (249 / 255.0, 248 / 255.0, 244 / 255.0)
    muted_rgb = (112 / 255.0, 114 / 255.0, 120 / 255.0)
    border_w = 0.85

    # Tipografia padronizada em apenas 2 tamanhos no documento inteiro
    fs_hdr = 10.0
    lh_hdr = 13.0
    fs_body = 9.5
    lh_body = 13.0
    pad_y = 6.0
    pad_x = 7.0

    page = doc.new_page(width=W, height=H)
    y = MT

    def draw_row_borders(pg, ry, rh, cols_x, fill=None):
        for i in range(len(cols_x) - 1):
            r = pymupdf.Rect(cols_x[i], ry, cols_x[i + 1], ry + rh)
            pg.draw_rect(r, color=gold_rgb, fill=fill, width=border_w)

    def draw_table_header(pg, ty):
        rh_hdr = 22.0
        draw_row_borders(pg, ty, rh_hdr, [ML, ML + col1_w, ML + CW], fill=tint_bg)
        vy_hdr = ty + (rh_hdr - lh_hdr) / 2.0
        _draw_wrapped_lines(pg, ML + pad_x, vy_hdr, [[("Ambientes", f_bld)]], fs_hdr, lh_hdr, align="center", box_w=col1_w - pad_x * 2)
        _draw_wrapped_lines(pg, ML + col1_w + pad_x, vy_hdr, [[("TOTAL", f_bld)]], fs_hdr, lh_hdr, align="center", box_w=col2_w - pad_x * 2)
        return ty + rh_hdr

    def start_continuation_page(repeat_table_header: bool = False):
        nonlocal page, y
        page = doc.new_page(width=W, height=H)
        hdr_txt = f"Orçamento — {cliente}" if cliente else "Orçamento"
        tw_l = pymupdf.TextWriter(page.rect)
        tw_l.append((ML, MT + 11.5), hdr_txt, font=f_bld, fontsize=9.0)
        tw_l.write_text(page, color=(0.15, 0.15, 0.15))
        dw_r = f_reg.text_length(data_orc, fontsize=9.0)
        tw_r = pymupdf.TextWriter(page.rect)
        tw_r.append((ML + CW - dw_r, MT + 11.5), data_orc, font=f_reg, fontsize=9.0)
        tw_r.write_text(page, color=muted_rgb)
        page.draw_line((ML, MT + 17.5), (ML + CW, MT + 17.5), color=gold_rgb, width=1.0)
        y = MT + 24.0
        if repeat_table_header:
            y = draw_table_header(page, y)

    # Banner superior colado diretamente na tabela (sem fresta branca)
    banner_bytes = gerar_banner_cabecalho_png(projeto, config, project_dir, app_dir, prefixo_cnpj=False)
    bh = CW * (360.0 / 2100.0)
    page.insert_image(pymupdf.Rect(ML, y, ML + CW, y + bh), stream=banner_bytes)
    y += bh

    # Linha Data | CLIENTE
    row_h = 22.0
    x_mid_hdr = ML + 150.0
    vy_top = y + (row_h - lh_hdr) / 2.0
    draw_row_borders(page, y, row_h, [ML, x_mid_hdr, ML + CW])
    _draw_wrapped_lines(page, ML + pad_x, vy_top, [[(data_orc, f_bi)]], fs_hdr, lh_hdr, align="center", box_w=150.0 - pad_x * 2)
    _draw_wrapped_lines(page, x_mid_hdr + pad_x, vy_top, [[(f"CLIENTE: {cliente}", f_bi)]], fs_hdr, lh_hdr)
    y += row_h

    # Cabeçalho Ambientes | TOTAL
    y = draw_table_header(page, y)

    total_soma = 0.0

    for it in itens:
        prefix, body = _split_titulo_desc(it)
        if body and "\n" in body:
            tokens = _tokenize_plain(prefix, f_bld)
            tokens.append(("\n", f_bld, False))
            tokens.extend(_tokenize_plain(body, f_reg))
        else:
            tokens = _tokenize_plain(f"{prefix} ", f_bld)
            if body:
                tokens.extend(_tokenize_plain(body, f_reg))
        wrapped = _wrap_tokens(tokens, col1_w - pad_x * 2, fs_body)
        desc_h = len(wrapped) * lh_body
        rh = max(25.0, desc_h + pad_y * 2)

        if y + rh > usable_bottom:
            start_continuation_page(repeat_table_header=True)

        draw_row_borders(page, y, rh, [ML, ML + col1_w, ML + CW])
        ty_desc = y + (rh - desc_h) / 2.0
        _draw_wrapped_lines(page, ML + pad_x, ty_desc, wrapped, fs_body, lh_body)

        val = _arredondar_real_inteiro_py(it.get("valor"))
        total_soma += val
        val_txt = formatar_brl(val)
        vy_val = y + (rh - lh_body) / 2.0
        _draw_wrapped_lines(page, ML + col1_w + pad_x, vy_val, [[(val_txt, f_reg)]], fs_body, lh_body, align="right", box_w=col2_w - pad_x * 2)
        y += rh

    # Linha TOTAL (validade à esquerda, TOTAL alinhado à direita próximo ao valor, fundo suave)
    tot_rh = 24.0
    if y + tot_rh > usable_bottom:
        start_continuation_page(repeat_table_header=False)
    draw_row_borders(page, y, tot_rh, [ML, ML + col1_w, ML + CW], fill=tint_bg)
    vy_tot = y + (tot_rh - lh_hdr) / 2.0
    vy_val_txt = y + (tot_rh - lh_body) / 2.0
    _draw_wrapped_lines(
        page,
        ML + pad_x,
        vy_val_txt,
        [[(f"Orçamento válido por {validade} dias.", f_ita)]],
        fs_body,
        lh_body,
        color=(72 / 255.0, 74 / 255.0, 80 / 255.0),
    )
    _draw_wrapped_lines(page, ML + pad_x, vy_tot, [[("TOTAL", f_bld)]], fs_hdr, lh_hdr, align="right", box_w=col1_w - pad_x * 2)
    _draw_wrapped_lines(page, ML + col1_w + pad_x, vy_tot, [[(formatar_brl(total_soma), f_bld)]], fs_hdr, lh_hdr, align="right", box_w=col2_w - pad_x * 2)
    y += tot_rh + 8.0

    # Bloco opcional: Formas de pagamentos (faixas amarelas #FFC000 fiéis ao modelo)
    fp_data = _calcular_formas_pagamento_orc(orc, total_soma)
    if fp_data:
        nota_lines = _wrap_tokens(_tokenize_plain(fp_data["nota"], f_bld), CW - 16.0, fs_body) if fp_data["nota"] else []
        nota_h = max(21.0, len(nota_lines) * lh_body + 8.0) if nota_lines else 0.0
        t_h = 21.0
        l_h = 20.0
        est_h = t_h + len(fp_data["linhas"]) * l_h + nota_h
        if y + est_h > usable_bottom:
            start_continuation_page(repeat_table_header=False)

        page.draw_rect(pymupdf.Rect(ML, y, ML + CW, y + t_h), color=gold_rgb, fill=yellow_rgb, width=border_w)
        _draw_wrapped_lines(page, ML + pad_x, y + (t_h - lh_hdr) / 2.0, [[(fp_data["titulo"], f_bld)]], fs_hdr, lh_hdr, align="center", box_w=CW - pad_x * 2)
        y += t_h

        for ln in fp_data["linhas"]:
            draw_row_borders(page, y, l_h, [ML, ML + col1_w, ML + CW])
            vy_fp = y + (l_h - lh_body) / 2.0
            _draw_wrapped_lines(page, ML + pad_x, vy_fp, [[(ln["label"], f_bld)]], fs_body, lh_body, align="right", box_w=col1_w - pad_x * 2)
            _draw_wrapped_lines(page, ML + col1_w + pad_x, vy_fp, [[(formatar_brl(ln["valor"]), f_bld)]], fs_body, lh_body, align="right", box_w=col2_w - pad_x * 2)
            y += l_h

        if nota_lines:
            page.draw_rect(pymupdf.Rect(ML, y, ML + CW, y + nota_h), color=gold_rgb, fill=yellow_rgb, width=border_w)
            _draw_wrapped_lines(page, ML + 8.0, y + (nota_h - len(nota_lines) * lh_body) / 2.0, nota_lines, fs_body, lh_body, align="center", box_w=CW - 16.0)
            y += nota_h

        y += 8.0

    # Bloco de Observações em caixa dourada (mantido inteiro na mesma página sempre que couber)
    obs_wrapped: list[list[list[tuple[str, pymupdf.Font]]]] = []
    for obs in obs_itens:
        if isinstance(obs, dict):
            if not obs.get("ativo", True):
                continue
            txt = (obs.get("texto") or "").strip()
        else:
            txt = str(obs).strip()
        if not txt:
            continue
        obs_wrapped.append(_wrap_tokens(_tokenize_plain(f"- {txt}", f_reg), CW - 16.0, fs_body))

    if obs_wrapped:
        obs_inner_h = lh_hdr + 4.0 + sum(len(lns) * lh_body + 2.0 for lns in obs_wrapped)
        obs_box_h = 8.0 + obs_inner_h + 8.0
        max_cont_body = usable_bottom - (MT + 24.0)

        if y + obs_box_h > usable_bottom and obs_box_h <= max_cont_body:
            start_continuation_page(repeat_table_header=False)

        if obs_box_h <= max_cont_body or y + obs_box_h <= usable_bottom:
            page.draw_rect(pymupdf.Rect(ML, y, ML + CW, y + obs_box_h), color=gold_rgb, width=border_w)
            oy = y + 8.0
            _draw_wrapped_lines(page, ML + 8.0, oy, [[("Observações:", f_bld)]], fs_hdr, lh_hdr)
            oy += lh_hdr + 4.0
            for lns in obs_wrapped:
                _draw_wrapped_lines(page, ML + 8.0, oy, lns, fs_body, lh_body)
                oy += len(lns) * lh_body + 2.0
            y += obs_box_h
        else:
            # Caso raro de lista de observações maior que uma folha inteira
            box_y0 = y
            if y + 40.0 > usable_bottom:
                start_continuation_page(repeat_table_header=False)
                box_y0 = y
            oy = y + 8.0
            _draw_wrapped_lines(page, ML + 8.0, oy, [[("Observações:", f_bld)]], fs_hdr, lh_hdr)
            oy += lh_hdr + 4.0
            for lns in obs_wrapped:
                oh = len(lns) * lh_body + 2.0
                if oy + oh + 8.0 > usable_bottom:
                    page.draw_rect(pymupdf.Rect(ML, box_y0, ML + CW, oy + 4.0), color=gold_rgb, width=border_w)
                    start_continuation_page(repeat_table_header=False)
                    box_y0 = y
                    oy = y + 8.0
                _draw_wrapped_lines(page, ML + 8.0, oy, lns, fs_body, lh_body)
                oy += oh
            page.draw_rect(pymupdf.Rect(ML, box_y0, ML + CW, oy + 8.0), color=gold_rgb, width=border_w)
            y = oy + 8.0

    # Rodapé discreto quando houver mais de 1 página
    total_pages = len(doc)
    if total_pages > 1:
        for pi in range(total_pages):
            pg = doc[pi]
            fy = H - MB
            pg.draw_line((ML, fy - 11.0), (ML + CW, fy - 11.0), color=(0.82, 0.82, 0.84), width=0.45)
            foot_l = f"Orçamento — {cliente}" if cliente else "Orçamento"
            tw_fl = pymupdf.TextWriter(pg.rect)
            tw_fl.append((ML, fy - 1.0), foot_l, font=f_reg, fontsize=8.0)
            tw_fl.write_text(pg, color=muted_rgb)
            pg_lbl = f"Página {pi + 1} de {total_pages}"
            pw_r = f_reg.text_length(pg_lbl, fontsize=8.0)
            tw_fr = pymupdf.TextWriter(pg.rect)
            tw_fr.append((ML + CW - pw_r, fy - 1.0), pg_lbl, font=f_reg, fontsize=8.0)
            tw_fr.write_text(pg, color=muted_rgb)

    out = io.BytesIO()
    doc.save(out)
    doc.close()
    return out.getvalue()


# =============================================================================
# CONTRATO: Helpers + .DOCX + .PDF
# =============================================================================

def _preparar_dados_contrato(projeto: dict[str, Any], config: dict[str, Any]) -> dict[str, Any]:
    orc = projeto.get("orcamento") or {}
    con = projeto.get("contrato") or {}
    itens = orc.get("itens") or []

    total_bruto = 0.0
    itens_calc = []
    for idx, it in enumerate(itens, start=1):
        q_raw = it.get("quantidade", 1)
        try:
            quant = float(q_raw if q_raw not in (None, "") else 1)
        except Exception:
            quant = 1.0
        val_unit = float(it.get("valor") or 0.0)
        sub = round(val_unit * quant, 2)
        total_bruto += sub
        prefix, body = _split_titulo_desc(it)
        desc_full = f"{prefix} {body}".strip() if body else prefix
        itens_calc.append({
            "item": idx,
            "quant": int(quant) if quant == int(quant) else quant,
            "descricao": desc_full,
            "prefix": prefix,
            "body": body,
            "total": sub,
        })

    total_bruto = round(total_bruto, 2)
    val_final_raw = con.get("valorFinal")
    if val_final_raw is None or str(val_final_raw).strip() == "":
        valor_final = total_bruto
    else:
        valor_final = round(float(val_final_raw), 2)

    nome_contrato = (con.get("nome") or "").strip() or (orc.get("cliente") or "").strip()
    data_fech = normalizar_data_ddmmyyyy(con.get("dataFechamento"))
    data_assin = normalizar_data_ddmmyyyy(con.get("dataAssinatura") or data_fech)
    prazo_raw = (con.get("prazoEntrega") or "").strip()
    if prazo_raw and not prazo_raw.lower().startswith("até"):
        prazo_fmt = f"Até {normalizar_data_ddmmyyyy(prazo_raw)}" if re.match(r"^\d", prazo_raw) else prazo_raw
    else:
        prazo_fmt = prazo_raw or ""

    parcelas = con.get("parcelas") or []
    soma_parcelas = round(sum(float(p.get("valor") or 0.0) for p in parcelas), 2)

    clausulas = con.get("clausulas")
    if clausulas is None:
        clausulas = config.get("contratoPadrao", {}).get("clausulas", [])

    extras = con.get("extras") or {}

    return {
        "pedidoNumero": str(con.get("pedidoNumero") or "").strip(),
        "dataFechamento": data_fech,
        "dataAssinatura": data_assin,
        "localAssinatura": (con.get("localAssinatura") or config.get("contratoPadrao", {}).get("localAssinatura") or "").strip(),
        "nome": nome_contrato,
        "cpf": (con.get("cpf") or "").strip(),
        "endereco": (con.get("endereco") or "").strip(),
        "cidade": (con.get("cidade") or "").strip(),
        "uf": (con.get("uf") or "").strip(),
        "cep": (con.get("cep") or "").strip(),
        "dataNascimento": (con.get("dataNascimento") or "").strip(),
        "celular": (con.get("celular") or "").strip(),
        "email": (con.get("email") or "").strip(),
        "itens": itens_calc,
        "totalBruto": total_bruto,
        "valorFinal": valor_final,
        "valorExtenso": valor_por_extenso_brl(valor_final),
        "prazoEntrega": prazo_fmt,
        "parcelas": parcelas,
        "somaParcelas": soma_parcelas,
        "clausulas": clausulas,
        "extras": extras,
    }


def _docx_set_table_borders(table, color_hex: str = "FFC000", sz: str = "6"):
    tblPr = table._tbl.tblPr
    borders = parse_xml(
        f'<w:tblBorders {nsdecls("w")}>'
        f'<w:top w:val="single" w:sz="{sz}" w:space="0" w:color="{color_hex}"/>'
        f'<w:left w:val="single" w:sz="{sz}" w:space="0" w:color="{color_hex}"/>'
        f'<w:bottom w:val="single" w:sz="{sz}" w:space="0" w:color="{color_hex}"/>'
        f'<w:right w:val="single" w:sz="{sz}" w:space="0" w:color="{color_hex}"/>'
        f'<w:insideH w:val="single" w:sz="{sz}" w:space="0" w:color="{color_hex}"/>'
        f'<w:insideV w:val="single" w:sz="{sz}" w:space="0" w:color="{color_hex}"/>'
        f'</w:tblBorders>'
    )
    tblPr.append(borders)


def _docx_clear_borders(table):
    tblPr = table._tbl.tblPr
    borders = parse_xml(
        f'<w:tblBorders {nsdecls("w")}>'
        f'<w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/>'
        f'<w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/>'
        f'</w:tblBorders>'
    )
    tblPr.append(borders)


def _docx_cell_pad(cell, top=55, bottom=55, left=90, right=90):
    tcPr = cell._tc.get_or_add_tcPr()
    tcMar = parse_xml(
        f'<w:tcMar {nsdecls("w")}>'
        f'<w:top w:w="{top}" w:type="dxa"/>'
        f'<w:bottom w:w="{bottom}" w:type="dxa"/>'
        f'<w:left w:w="{left}" w:type="dxa"/>'
        f'<w:right w:w="{right}" w:type="dxa"/>'
        f'</w:tcMar>'
    )
    tcPr.append(tcMar)


def _docx_write_cell(cell, text: str, bold: bool = False, size: float = 9.5, align=WD_ALIGN_PARAGRAPH.LEFT):
    cell.text = ""
    cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
    _docx_cell_pad(cell)
    p = cell.paragraphs[0]
    p.alignment = align
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.space_after = Pt(0)
    run = p.add_run(str(text or ""))
    run.font.name = "Arial"
    run.font.size = Pt(size)
    run.bold = bold
    return p


def gerar_contrato_docx(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> bytes:
    d = _preparar_dados_contrato(projeto, config)
    emp = config.get("empresa", {}) or {}
    conta = config.get("conta", {}) or {}

    doc = docx.Document()
    sec = doc.sections[0]
    sec.page_width = Cm(21.0)
    sec.page_height = Cm(29.7)
    sec.left_margin = Cm(1.0)
    sec.right_margin = Cm(0.8)
    sec.top_margin = Cm(0.6)
    sec.bottom_margin = Cm(0.8)

    # Banner
    p_ban = doc.add_paragraph()
    p_ban.paragraph_format.space_before = Pt(0)
    p_ban.paragraph_format.space_after = Pt(4)
    banner_bytes = gerar_banner_cabecalho_png(projeto, config, project_dir, app_dir, prefixo_cnpj=True)
    p_ban.add_run().add_picture(io.BytesIO(banner_bytes), width=Cm(19.2))

    # Tabela 1: Dados do pedido e cliente (7 colunas lógicas em grade de largura 19.2cm)
    # Cols: 0=2.8cm, 1=2.0cm, 2=4.5cm, 3=2.7cm, 4=2.2cm, 5=2.4cm, 6=2.6cm (soma = 19.2cm)
    widths_hdr = [Cm(2.6), Cm(2.4), Cm(4.8), Cm(2.4), Cm(2.2), Cm(2.2), Cm(2.6)]
    t1 = doc.add_table(rows=0, cols=7)
    t1.alignment = WD_TABLE_ALIGNMENT.CENTER
    t1.autofit = False
    _docx_set_table_borders(t1, "FFC000", "6")

    def add_row_merged(specs):
        row = t1.add_row()
        for c_i, w in enumerate(widths_hdr):
            row.cells[c_i].width = w
        for c_start, c_end, txt, bold, align in specs:
            cell = row.cells[c_start]
            if c_end > c_start:
                cell.merge(row.cells[c_end])
            _docx_write_cell(cell, txt, bold=bold, size=9.5, align=align)
        return row

    add_row_merged([(0, 1, "Pedido nº.:", True, WD_ALIGN_PARAGRAPH.LEFT), (2, 6, d["pedidoNumero"], True, WD_ALIGN_PARAGRAPH.LEFT)])
    add_row_merged([(0, 1, "Data Fechamento:", True, WD_ALIGN_PARAGRAPH.LEFT), (2, 6, d["dataFechamento"], True, WD_ALIGN_PARAGRAPH.RIGHT)])
    add_row_merged([(0, 0, "Nome:", True, WD_ALIGN_PARAGRAPH.LEFT), (1, 6, d["nome"], True, WD_ALIGN_PARAGRAPH.LEFT)])
    add_row_merged([(0, 0, "CPF:", True, WD_ALIGN_PARAGRAPH.LEFT), (1, 6, d["cpf"], True, WD_ALIGN_PARAGRAPH.LEFT)])
    add_row_merged([(0, 0, "End:", True, WD_ALIGN_PARAGRAPH.LEFT), (1, 6, d["endereco"], True, WD_ALIGN_PARAGRAPH.LEFT)])
    add_row_merged([
        (0, 0, "Cidade:", True, WD_ALIGN_PARAGRAPH.LEFT),
        (1, 4, d["cidade"], True, WD_ALIGN_PARAGRAPH.LEFT),
        (5, 6, f"UF: {d['uf']}", True, WD_ALIGN_PARAGRAPH.LEFT),
    ])
    add_row_merged([
        (0, 0, "Cep:", True, WD_ALIGN_PARAGRAPH.LEFT),
        (1, 2, d["cep"], True, WD_ALIGN_PARAGRAPH.LEFT),
        (3, 4, "Data de nascimento:", True, WD_ALIGN_PARAGRAPH.LEFT),
        (5, 6, d["dataNascimento"], False, WD_ALIGN_PARAGRAPH.LEFT),
    ])
    add_row_merged([
        (0, 0, "Celular:", True, WD_ALIGN_PARAGRAPH.LEFT),
        (1, 2, d["celular"], True, WD_ALIGN_PARAGRAPH.LEFT),
        (3, 3, "Email:", True, WD_ALIGN_PARAGRAPH.LEFT),
        (4, 6, d["email"], False, WD_ALIGN_PARAGRAPH.LEFT),
    ])

    extras = d["extras"] or {}
    if extras.get("rg") or extras.get("estadoCivilProfissao"):
        add_row_merged([
            (0, 0, "RG:", True, WD_ALIGN_PARAGRAPH.LEFT),
            (1, 2, extras.get("rg", ""), False, WD_ALIGN_PARAGRAPH.LEFT),
            (3, 4, "Estado civil / Prof.:", True, WD_ALIGN_PARAGRAPH.LEFT),
            (5, 6, extras.get("estadoCivilProfissao", ""), False, WD_ALIGN_PARAGRAPH.LEFT),
        ])
    if extras.get("enderecoEntrega"):
        add_row_merged([
            (0, 1, "End. Entrega/Montagem:", True, WD_ALIGN_PARAGRAPH.LEFT),
            (2, 6, extras.get("enderecoEntrega", ""), False, WD_ALIGN_PARAGRAPH.LEFT),
        ])
    if extras.get("vendedor") or extras.get("dataMedicao") or extras.get("prazoMontagem"):
        add_row_merged([
            (0, 0, "Vendedor:", True, WD_ALIGN_PARAGRAPH.LEFT),
            (1, 2, extras.get("vendedor", ""), False, WD_ALIGN_PARAGRAPH.LEFT),
            (3, 4, "Medição / Montagem:", True, WD_ALIGN_PARAGRAPH.LEFT),
            (5, 6, " / ".join(x for x in [extras.get("dataMedicao", ""), extras.get("prazoMontagem", "")] if x), False, WD_ALIGN_PARAGRAPH.LEFT),
        ])

    # Espaçamento sutil antes da tabela de itens
    p_sp = doc.add_paragraph()
    p_sp.paragraph_format.space_before = Pt(2)
    p_sp.paragraph_format.space_after = Pt(2)

    # Tabela 2: Itens (ITEM | QUANT. | DESCRIÇÃO | TOTAL) — 19.2 cm
    w_itens = [Cm(1.2), Cm(1.5), Cm(13.3), Cm(3.2)]
    t2 = doc.add_table(rows=1, cols=4)
    t2.alignment = WD_TABLE_ALIGNMENT.CENTER
    t2.autofit = False
    _docx_set_table_borders(t2, "FFC000", "6")
    headers_it = ["ITEM", "QUANT.", "DESCRIÇÃO", "TOTAL"]
    for idx, txt in enumerate(headers_it):
        t2.rows[0].cells[idx].width = w_itens[idx]
        _docx_write_cell(t2.rows[0].cells[idx], txt, bold=False, size=8.5, align=WD_ALIGN_PARAGRAPH.CENTER)

    for it in d["itens"]:
        r = t2.add_row()
        for idx, w in enumerate(w_itens):
            r.cells[idx].width = w
        _docx_write_cell(r.cells[0], str(it["item"]), size=9.0, align=WD_ALIGN_PARAGRAPH.CENTER)
        _docx_write_cell(r.cells[1], str(it["quant"]), size=9.0, align=WD_ALIGN_PARAGRAPH.CENTER)
        p_d = r.cells[2].paragraphs[0]
        r.cells[2].vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        _docx_cell_pad(r.cells[2])
        p_d.paragraph_format.space_before = Pt(0)
        p_d.paragraph_format.space_after = Pt(0)
        rb = p_d.add_run(f"{it['prefix']} ")
        rb.font.name = "Arial"
        rb.font.size = Pt(9.0)
        rb.bold = True
        if it["body"]:
            rn = p_d.add_run(it["body"])
            rn.font.name = "Arial"
            rn.font.size = Pt(9.0)
        _docx_write_cell(r.cells[3], formatar_brl(it["total"]), size=9.0, align=WD_ALIGN_PARAGRAPH.RIGHT)

    # TOTAL e VALOR FINAL COM DESCONTO
    r_tot = t2.add_row()
    for idx, w in enumerate(w_itens):
        r_tot.cells[idx].width = w
    r_tot.cells[0].merge(r_tot.cells[2])
    _docx_write_cell(r_tot.cells[0], "TOTAL:", bold=True, size=9.5, align=WD_ALIGN_PARAGRAPH.RIGHT)
    _docx_write_cell(r_tot.cells[3], formatar_brl(d["totalBruto"]), bold=True, size=9.5, align=WD_ALIGN_PARAGRAPH.RIGHT)

    r_fin = t2.add_row()
    for idx, w in enumerate(w_itens):
        r_fin.cells[idx].width = w
    r_fin.cells[0].merge(r_fin.cells[2])
    _docx_write_cell(r_fin.cells[0], "VALOR FINAL COM DESCONTO:", bold=True, size=9.5, align=WD_ALIGN_PARAGRAPH.RIGHT)
    _docx_write_cell(r_fin.cells[3], formatar_brl(d["valorFinal"]), bold=True, size=9.5, align=WD_ALIGN_PARAGRAPH.RIGHT)

    # CONDIÇÕES GERAIS
    p_cg = doc.add_paragraph()
    p_cg.paragraph_format.space_before = Pt(8)
    p_cg.paragraph_format.space_after = Pt(3)
    rcg = p_cg.add_run("CONDIÇÕES GERAIS:")
    rcg.font.name = "Arial"
    rcg.font.size = Pt(9.5)
    rcg.bold = True

    for cl in d["clausulas"]:
        if isinstance(cl, dict):
            if not cl.get("ativa", True):
                continue
            letra = (cl.get("letra") or "").strip()
            txt = (cl.get("texto") or "").strip()
            linha = f"{letra}) {txt}" if letra and not txt.lower().startswith(f"{letra})") else txt
        else:
            linha = str(cl).strip()
        if not linha:
            continue
        pc = doc.add_paragraph()
        pc.paragraph_format.space_before = Pt(1)
        pc.paragraph_format.space_after = Pt(1)
        rc = pc.add_run(linha)
        rc.font.name = "Arial"
        rc.font.size = Pt(8.5)

    # VALOR DO PRODUTO + PRAZO DE ENTREGA
    p_vp = doc.add_paragraph()
    p_vp.paragraph_format.space_before = Pt(6)
    p_vp.paragraph_format.space_after = Pt(3)
    rvp = p_vp.add_run(f"VALOR DO PRODUTO: {d['valorExtenso']}.")
    rvp.font.name = "Arial"
    rvp.font.size = Pt(9.5)
    rvp.bold = True

    p_pe = doc.add_paragraph()
    p_pe.paragraph_format.space_before = Pt(2)
    p_pe.paragraph_format.space_after = Pt(5)
    rpe = p_pe.add_run(f"PRAZO DE ENTREGA: {d['prazoEntrega']}")
    rpe.font.name = "Arial"
    rpe.font.size = Pt(9.5)
    rpe.bold = True

    # Condições de pagamento
    p_cp = doc.add_paragraph()
    p_cp.paragraph_format.space_before = Pt(2)
    p_cp.paragraph_format.space_after = Pt(3)
    rcp = p_cp.add_run("Condições de pagamento:")
    rcp.font.name = "Arial"
    rcp.font.size = Pt(9.5)
    rcp.bold = True

    w_pag = [Cm(1.6), Cm(3.2), Cm(4.2), Cm(3.1), Cm(3.3), Cm(3.8)]
    t3 = doc.add_table(rows=1, cols=6)
    t3.alignment = WD_TABLE_ALIGNMENT.CENTER
    t3.autofit = False
    _docx_set_table_borders(t3, "FFC000", "6")
    for idx, txt in enumerate(["PARC.", "BANCO", "CONDIÇÃO", "CHEQUE Nº", "VENCIMENTO", "VALOR"]):
        t3.rows[0].cells[idx].width = w_pag[idx]
        _docx_write_cell(t3.rows[0].cells[idx], txt, bold=False, size=8.5, align=WD_ALIGN_PARAGRAPH.CENTER)

    for p_item in d["parcelas"]:
        r = t3.add_row()
        for idx, w in enumerate(w_pag):
            r.cells[idx].width = w
        _docx_write_cell(r.cells[0], p_item.get("parc", ""), size=9.0, align=WD_ALIGN_PARAGRAPH.CENTER)
        _docx_write_cell(r.cells[1], p_item.get("banco", ""), size=9.0, align=WD_ALIGN_PARAGRAPH.CENTER)
        _docx_write_cell(r.cells[2], p_item.get("condicao", ""), bold=True, size=9.0, align=WD_ALIGN_PARAGRAPH.CENTER)
        _docx_write_cell(r.cells[3], p_item.get("cheque", ""), size=9.0, align=WD_ALIGN_PARAGRAPH.CENTER)
        _docx_write_cell(r.cells[4], p_item.get("vencimento", ""), size=9.0, align=WD_ALIGN_PARAGRAPH.CENTER)
        _docx_write_cell(r.cells[5], formatar_brl(p_item.get("valor") or 0), size=9.0, align=WD_ALIGN_PARAGRAPH.RIGHT)

    r_pt = t3.add_row()
    for idx, w in enumerate(w_pag):
        r_pt.cells[idx].width = w
    r_pt.cells[0].merge(r_pt.cells[4])
    _docx_write_cell(r_pt.cells[0], "TOTAL", bold=True, size=9.0, align=WD_ALIGN_PARAGRAPH.RIGHT)
    _docx_write_cell(r_pt.cells[5], formatar_brl(d["somaParcelas"]), bold=True, size=9.0, align=WD_ALIGN_PARAGRAPH.RIGHT)

    # DADOS DA CONTA
    p_dc_h = doc.add_paragraph()
    p_dc_h.paragraph_format.space_before = Pt(10)
    p_dc_h.paragraph_format.space_after = Pt(2)
    rdc = p_dc_h.add_run("DADOS DA CONTA")
    rdc.font.name = "Arial"
    rdc.font.size = Pt(9.5)
    rdc.bold = True

    linhas_conta = [
        f"BANCO: {conta.get('banco', '')}",
        f"AGÊNCIA: {conta.get('agencia', '')}",
        f"CONTA: {conta.get('conta', '')}",
        f"RAZÃO SOCIAL: {conta.get('razaoSocial', '')}",
        f"CNPJ: {conta.get('cnpj', '')}",
        f"{conta.get('pix', '')}",
    ]
    for lc in linhas_conta:
        if not lc.strip().endswith(":") and lc.strip():
            pl = doc.add_paragraph()
            pl.paragraph_format.space_before = Pt(1)
            pl.paragraph_format.space_after = Pt(1)
            rl = pl.add_run(lc)
            rl.font.name = "Arial"
            rl.font.size = Pt(9.0)

    if extras.get("foro"):
        pf = doc.add_paragraph()
        pf.paragraph_format.space_before = Pt(6)
        pf.paragraph_format.space_after = Pt(2)
        rf = pf.add_run(f"FORO: {extras['foro']}")
        rf.font.name = "Arial"
        rf.font.size = Pt(8.5)

    # Local e Data
    p_loc = doc.add_paragraph()
    p_loc.paragraph_format.space_before = Pt(12)
    p_loc.paragraph_format.space_after = Pt(28)
    loc_str = f"{d['localAssinatura']}, {d['dataAssinatura']}" if d["localAssinatura"] else d["dataAssinatura"]
    rloc = p_loc.add_run(loc_str)
    rloc.font.name = "Arial"
    rloc.font.size = Pt(9.5)

    # Assinaturas
    t_sig = doc.add_table(rows=1, cols=2)
    t_sig.alignment = WD_TABLE_ALIGNMENT.CENTER
    t_sig.autofit = False
    _docx_clear_borders(t_sig)
    t_sig.rows[0].cells[0].width = Cm(9.6)
    t_sig.rows[0].cells[1].width = Cm(9.6)
    _docx_write_cell(
        t_sig.rows[0].cells[0],
        f"_____________________________\nAssinatura do cliente\n{d['nome']}",
        bold=False, size=9.5, align=WD_ALIGN_PARAGRAPH.CENTER,
    )
    cnpj_emp = (emp.get("cnpj") or "").strip()
    emp_sig = "_____________________________\nAssinatura da empresa"
    if cnpj_emp:
        emp_sig += f"\nCNPJ {cnpj_emp}"
    _docx_write_cell(
        t_sig.rows[0].cells[1],
        emp_sig,
        bold=True, size=9.5, align=WD_ALIGN_PARAGRAPH.CENTER,
    )

    if extras.get("testemunha1") or extras.get("testemunha2"):
        p_tw = doc.add_paragraph()
        p_tw.paragraph_format.space_before = Pt(18)
        t_w = doc.add_table(rows=1, cols=2)
        t_w.alignment = WD_TABLE_ALIGNMENT.CENTER
        t_w.autofit = False
        _docx_clear_borders(t_w)
        t_w.rows[0].cells[0].width = Cm(9.6)
        t_w.rows[0].cells[1].width = Cm(9.6)
        _docx_write_cell(t_w.rows[0].cells[0], f"_____________________________\nTestemunha 1: {extras.get('testemunha1', '')}", size=8.5, align=WD_ALIGN_PARAGRAPH.CENTER)
        _docx_write_cell(t_w.rows[0].cells[1], f"_____________________________\nTestemunha 2: {extras.get('testemunha2', '')}", size=8.5, align=WD_ALIGN_PARAGRAPH.CENTER)

    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def gerar_contrato_pdf(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> bytes:
    d = _preparar_dados_contrato(projeto, config)
    emp = config.get("empresa", {}) or {}
    conta = config.get("conta", {}) or {}
    f_reg, f_bld, f_ita, f_bi = _get_pdf_fonts()

    doc = pymupdf.open()
    W, H = 595.28, 841.89
    ML, MR, MT, MB = 26.0, 22.0, 22.0, 28.0
    CW = W - ML - MR
    gold_rgb = (242 / 255.0, 188 / 255.0, 28 / 255.0)
    bw = 0.85

    page = doc.new_page(width=W, height=H)
    y = MT

    def ensure_space(needed_h: float):
        nonlocal page, y
        if y + needed_h > H - MB:
            page = doc.new_page(width=W, height=H)
            y = MT

    # Banner
    banner_bytes = gerar_banner_cabecalho_png(projeto, config, project_dir, app_dir, prefixo_cnpj=True)
    bh = CW * (360.0 / 2100.0)
    page.insert_image(pymupdf.Rect(ML, y, ML + CW, y + bh), stream=banner_bytes)
    y += bh + 4

    def draw_cells(spans_specs, fs=9.0, lh=12.5, pad_y=4.5, pad_x=5.0, min_h=19.0):
        nonlocal y
        # Calcula largura e linhas de cada célula mesclada
        rendered = []
        max_h = min_h
        for x0, x1, txt_parts, align in spans_specs:
            w_cell = x1 - x0
            toks = []
            for seg_txt, seg_font in txt_parts:
                toks.extend(_tokenize_plain(seg_txt, seg_font))
            wrapped = _wrap_tokens(toks, max(20.0, w_cell - pad_x * 2), fs)
            if not wrapped:
                wrapped = [[("", f_reg)]]
            h_cell = len(wrapped) * lh + pad_y * 2
            if h_cell > max_h:
                max_h = h_cell
            rendered.append((x0, x1, wrapped, align))

        ensure_space(max_h)
        for x0, x1, wrapped, align in rendered:
            page.draw_rect(pymupdf.Rect(x0, y, x1, y + max_h), color=gold_rgb, width=bw)
            cy = y + (max_h - len(wrapped) * lh) / 2.0
            _draw_wrapped_lines(page, x0 + pad_x, cy, wrapped, fs, lh, align=align, box_w=(x1 - x0 - pad_x * 2))
        y += max_h

    # Cabeçalho dados cliente
    x_lbl = ML + 105.0
    x_mid = ML + 255.0
    x_lbl2 = ML + 365.0
    x_end = ML + CW

    draw_cells([(ML, x_lbl, [("Pedido nº.:", f_bld)], "left"), (x_lbl, x_end, [(d["pedidoNumero"], f_bld)], "left")])
    draw_cells([(ML, x_lbl, [("Data Fechamento:", f_bld)], "left"), (x_lbl, x_end, [(d["dataFechamento"], f_bld)], "right")])
    draw_cells([(ML, x_lbl, [("Nome:", f_bld)], "left"), (x_lbl, x_end, [(d["nome"], f_bld)], "left")])
    draw_cells([(ML, x_lbl, [("CPF:", f_bld)], "left"), (x_lbl, x_end, [(d["cpf"], f_bld)], "left")])
    draw_cells([(ML, x_lbl, [("End:", f_bld)], "left"), (x_lbl, x_end, [(d["endereco"], f_bld)], "left")])
    draw_cells([
        (ML, x_lbl, [("Cidade:", f_bld)], "left"),
        (x_lbl, x_lbl2, [(d["cidade"], f_bld)], "left"),
        (x_lbl2, x_end, [(f"UF: {d['uf']}", f_bld)], "left"),
    ])
    draw_cells([
        (ML, x_lbl, [("Cep:", f_bld)], "left"),
        (x_lbl, x_mid, [(d["cep"], f_bld)], "left"),
        (x_mid, x_lbl2, [("Data de nascimento:", f_bld)], "left"),
        (x_lbl2, x_end, [(d["dataNascimento"], f_reg)], "left"),
    ])
    draw_cells([
        (ML, x_lbl, [("Celular:", f_bld)], "left"),
        (x_lbl, x_mid, [(d["celular"], f_bld)], "left"),
        (x_mid, x_lbl2, [("Email:", f_bld)], "left"),
        (x_lbl2, x_end, [(d["email"], f_reg)], "left"),
    ])

    extras = d["extras"] or {}
    if extras.get("rg") or extras.get("estadoCivilProfissao"):
        draw_cells([
            (ML, x_lbl, [("RG:", f_bld)], "left"),
            (x_lbl, x_mid, [(extras.get("rg", ""), f_reg)], "left"),
            (x_mid, x_lbl2, [("Est. Civil / Prof.:", f_bld)], "left"),
            (x_lbl2, x_end, [(extras.get("estadoCivilProfissao", ""), f_reg)], "left"),
        ])
    if extras.get("enderecoEntrega"):
        draw_cells([(ML, x_lbl, [("End. Entrega:", f_bld)], "left"), (x_lbl, x_end, [(extras.get("enderecoEntrega", ""), f_reg)], "left")])
    if extras.get("vendedor") or extras.get("dataMedicao") or extras.get("prazoMontagem"):
        det = " / ".join(x for x in [extras.get("dataMedicao", ""), extras.get("prazoMontagem", "")] if x)
        draw_cells([
            (ML, x_lbl, [("Vendedor:", f_bld)], "left"),
            (x_lbl, x_mid, [(extras.get("vendedor", ""), f_reg)], "left"),
            (x_mid, x_lbl2, [("Medição / Montagem:", f_bld)], "left"),
            (x_lbl2, x_end, [(det, f_reg)], "left"),
        ])

    # Pequena faixa divisória vazia como no modelo
    y += 4

    # Tabela Itens
    w_i = [34.0, 44.0, CW - 166.0, 88.0]
    xi = [ML, ML + w_i[0], ML + w_i[0] + w_i[1], ML + w_i[0] + w_i[1] + w_i[2], ML + CW]
    draw_cells([
        (xi[0], xi[1], [("ITEM", f_reg)], "center"),
        (xi[1], xi[2], [("QUANT.", f_reg)], "center"),
        (xi[2], xi[3], [("DESCRIÇÃO", f_reg)], "center"),
        (xi[3], xi[4], [("TOTAL", f_reg)], "center"),
    ], fs=8.0, min_h=17.0)

    for it in d["itens"]:
        desc_parts = [(f"{it['prefix']} ", f_bld)]
        if it["body"]:
            desc_parts.append((it["body"], f_reg))
        draw_cells([
            (xi[0], xi[1], [(str(it["item"]), f_reg)], "center"),
            (xi[1], xi[2], [(str(it["quant"]), f_reg)], "center"),
            (xi[2], xi[3], desc_parts, "left"),
            (xi[3], xi[4], [(formatar_brl(it["total"]), f_reg)], "right"),
        ], fs=8.8, lh=12.0, min_h=20.0)

    draw_cells([
        (xi[0], xi[3], [("TOTAL:", f_bld)], "right"),
        (xi[3], xi[4], [(formatar_brl(d["totalBruto"]), f_bld)], "right"),
    ], fs=9.5, min_h=20.0)
    draw_cells([
        (xi[0], xi[3], [("VALOR FINAL COM DESCONTO:", f_bld)], "right"),
        (xi[3], xi[4], [(formatar_brl(d["valorFinal"]), f_bld)], "right"),
    ], fs=9.5, min_h=20.0)

    # CONDIÇÕES GERAIS
    y += 8
    ensure_space(22)
    _draw_wrapped_lines(page, ML, y, [[("CONDIÇÕES GERAIS:", f_bld)]], 9.5, 13)
    y += 16

    for cl in d["clausulas"]:
        if isinstance(cl, dict):
            if not cl.get("ativa", True):
                continue
            letra = (cl.get("letra") or "").strip()
            txt = (cl.get("texto") or "").strip()
            linha = f"{letra}) {txt}" if letra and not txt.lower().startswith(f"{letra})") else txt
        else:
            linha = str(cl).strip()
        if not linha:
            continue
        wrapped_cl = _wrap_tokens(_tokenize_plain(linha, f_reg), CW - 4, 8.5)
        ch = len(wrapped_cl) * 11.4 + 2.0
        ensure_space(ch)
        _draw_wrapped_lines(page, ML, y, wrapped_cl, 8.5, 11.4)
        y += ch

    # VALOR DO PRODUTO + PRAZO
    y += 5
    wrapped_vp = _wrap_tokens(_tokenize_plain(f"VALOR DO PRODUTO: {d['valorExtenso']}.", f_bld), CW, 9.5)
    ensure_space(len(wrapped_vp) * 13 + 22)
    _draw_wrapped_lines(page, ML, y, wrapped_vp, 9.5, 13)
    y += len(wrapped_vp) * 13 + 4

    _draw_wrapped_lines(page, ML, y, [[(f"PRAZO DE ENTREGA: {d['prazoEntrega']}", f_bld)]], 9.5, 13)
    y += 18

    # Condições de pagamento
    ensure_space(60)
    _draw_wrapped_lines(page, ML, y, [[("Condições de pagamento:", f_bld)]], 9.5, 13)
    y += 16

    wp = [42.0, 92.0, 118.0, 88.0, 96.0, CW - 436.0]
    xp = [ML]
    for w_val in wp:
        xp.append(xp[-1] + w_val)

    draw_cells([
        (xp[0], xp[1], [("PARC.", f_reg)], "center"),
        (xp[1], xp[2], [("BANCO", f_reg)], "center"),
        (xp[2], xp[3], [("CONDIÇÃO", f_reg)], "center"),
        (xp[3], xp[4], [("CHEQUE Nº", f_reg)], "center"),
        (xp[4], xp[5], [("VENCIMENTO", f_reg)], "center"),
        (xp[5], xp[6], [("VALOR", f_reg)], "center"),
    ], fs=8.3, min_h=18.0)

    for p_it in d["parcelas"]:
        draw_cells([
            (xp[0], xp[1], [(str(p_it.get("parc", "")), f_reg)], "center"),
            (xp[1], xp[2], [(str(p_it.get("banco", "")), f_reg)], "center"),
            (xp[2], xp[3], [(str(p_it.get("condicao", "")), f_bld)], "center"),
            (xp[3], xp[4], [(str(p_it.get("cheque", "")), f_reg)], "center"),
            (xp[4], xp[5], [(str(p_it.get("vencimento", "")), f_reg)], "center"),
            (xp[5], xp[6], [(formatar_brl(p_it.get("valor") or 0), f_reg)], "right"),
        ], fs=9.0, min_h=19.0)

    draw_cells([
        (xp[0], xp[5], [("TOTAL", f_bld)], "right"),
        (xp[5], xp[6], [(formatar_brl(d["somaParcelas"]), f_bld)], "right"),
    ], fs=9.2, min_h=20.0)

    # DADOS DA CONTA + Local + Assinaturas
    y += 14
    ensure_space(170)
    _draw_wrapped_lines(page, ML, y, [[("DADOS DA CONTA", f_bld)]], 9.5, 13)
    y += 15
    linhas_conta = [
        f"BANCO: {conta.get('banco', '')}",
        f"AGÊNCIA: {conta.get('agencia', '')}",
        f"CONTA: {conta.get('conta', '')}",
        f"RAZÃO SOCIAL: {conta.get('razaoSocial', '')}",
        f"CNPJ: {conta.get('cnpj', '')}",
        f"{conta.get('pix', '')}",
    ]
    for lc in linhas_conta:
        if lc.strip():
            _draw_wrapped_lines(page, ML, y, [[(lc, f_reg)]], 9.2, 13)
            y += 13

    if extras.get("foro"):
        y += 6
        _draw_wrapped_lines(page, ML, y, [[(f"FORO: {extras['foro']}", f_reg)]], 8.5, 12)
        y += 14

    y += 14
    loc_str = f"{d['localAssinatura']}, {d['dataAssinatura']}" if d["localAssinatura"] else d["dataAssinatura"]
    _draw_wrapped_lines(page, ML, y, [[(loc_str, f_reg)]], 9.5, 13)
    y += 42

    ensure_space(55)
    sig_w = (CW - 40.0) / 2.0
    x_s1 = ML + 10.0
    x_s2 = ML + CW - sig_w - 10.0
    page.draw_line((x_s1, y), (x_s1 + sig_w, y), color=(0, 0, 0), width=0.9)
    page.draw_line((x_s2, y), (x_s2 + sig_w, y), color=(0, 0, 0), width=0.9)

    _draw_wrapped_lines(page, x_s1, y + 5, [[("Assinatura do cliente", f_reg)], [(d["nome"], f_reg)]], 9.5, 13, align="center", box_w=sig_w)
    emp_lines = [[("Assinatura da empresa", f_reg)]]
    cnpj_emp = (emp.get("cnpj") or "").strip()
    if cnpj_emp:
        emp_lines.append([(f"CNPJ {cnpj_emp}", f_bld)])
    _draw_wrapped_lines(page, x_s2, y + 5, emp_lines, 9.5, 13, align="center", box_w=sig_w)
    y += 42

    if extras.get("testemunha1") or extras.get("testemunha2"):
        ensure_space(45)
        y += 14
        page.draw_line((x_s1, y), (x_s1 + sig_w, y), color=(0, 0, 0), width=0.8)
        page.draw_line((x_s2, y), (x_s2 + sig_w, y), color=(0, 0, 0), width=0.8)
        _draw_wrapped_lines(page, x_s1, y + 4, [[(f"Testemunha 1: {extras.get('testemunha1', '')}", f_reg)]], 8.5, 12, align="center", box_w=sig_w)
        _draw_wrapped_lines(page, x_s2, y + 4, [[(f"Testemunha 2: {extras.get('testemunha2', '')}", f_reg)]], 8.5, 12, align="center", box_w=sig_w)

    out = io.BytesIO()
    doc.save(out)
    doc.close()
    return out.getvalue()


# =============================================================================
# PLANILHA DE CUSTOS (USO INTERNO): .PDF A4 PAISAGEM
# =============================================================================

def _parse_num_br_py(val: Any) -> float:
    if val is None or isinstance(val, bool):
        return 0.0
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(float(val)) else 0.0
    s = str(val).strip()
    if not s:
        return 0.0
    s = re.sub(r"[R$\s]", "", s, flags=re.IGNORECASE)
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        v = float(s)
        return v if math.isfinite(v) else 0.0
    except Exception:
        return 0.0


def _arredondar_real_inteiro_py(valor: Any) -> float:
    v = _parse_num_br_py(valor)
    if v <= 0.0:
        return 0.0
    cents = int(round(v * 100.0))
    return float((cents + 50) // 100)


def _fmt_num_br_py(val: float, decimals: int = 1) -> str:
    return f"{val:,.{decimals}f}".replace(",", "_").replace(".", ",").replace("_", ".")


def _fmt_pct_short_py(val: float) -> str:
    if abs(val - round(val)) < 1e-6:
        return str(int(round(val)))
    return f"{val:.1f}".replace(".", ",")


def _fmt_margem_label_py(pct1: float, pct2: float) -> str:
    p1 = max(0.0, float(pct1 or 0.0))
    p2 = max(0.0, float(pct2 or 0.0))
    if p1 == 0 and p2 == 0:
        return "Sem (0%)"
    if p2 == 0:
        return f"{_fmt_pct_short_py(p1)}%"
    if p1 == 0:
        return f"{_fmt_pct_short_py(p2)}%"
    return f"{_fmt_pct_short_py(p1)}% + {_fmt_pct_short_py(p2)}%"


def _calc_mdf_com_margem_py(bruto: float, pct1: float, pct2: float = 0.0) -> float:
    v = max(0.0, float(bruto or 0.0))
    p1 = max(0.0, float(pct1 or 0.0))
    p2 = max(0.0, float(pct2 or 0.0))
    if p1 > 0:
        v = round(v * (1.0 + p1 / 100.0), 2)
    if p2 > 0:
        v = round(v * (1.0 + p2 / 100.0), 2)
    return round(v, 2)


def _get_margem_padrao_py(orc: dict[str, Any], cfg: dict[str, Any]) -> tuple[float, float]:
    mp = orc.get("margemPadrao")
    if not isinstance(mp, dict):
        mp = (cfg.get("orcamentoPadrao") or {}).get("margemPadrao")
    if not isinstance(mp, dict):
        return 12.0, 12.0
    if mp.get("pct1") is None and mp.get("etapas") is not None:
        try:
            et = int(mp.get("etapas"))
        except Exception:
            et = 2
        pc = _parse_num_br_py(mp.get("pct"))
        p_base = pc if pc >= 0 else 12.0
        if et == 0:
            return 0.0, 0.0
        if et == 1:
            return p_base, 0.0
        return p_base, p_base
    raw_p1 = mp.get("pct1")
    raw_p2 = mp.get("pct2")
    p1 = max(0.0, _parse_num_br_py(raw_p1)) if raw_p1 not in (None, "") else 12.0
    p2 = max(0.0, _parse_num_br_py(raw_p2)) if raw_p2 not in (None, "") else 0.0
    return p1, p2


def _get_margem_item_py(it: dict[str, Any], padrao: tuple[float, float]) -> tuple[float, float]:
    p1_pad, p2_pad = padrao
    m_tipo = str(it.get("margemTipo") or "").strip().lower()
    if m_tipo == "sem":
        return 0.0, 0.0
    if it.get("margemPct1") not in (None, "") and str(it.get("margemPct1")).strip() != "":
        p1 = max(0.0, _parse_num_br_py(it.get("margemPct1")))
        p2 = max(0.0, _parse_num_br_py(it.get("margemPct2") or 0))
        return p1, p2
    if it.get("margemEtapas") not in (None, "") and str(it.get("margemEtapas")).strip() != "":
        try:
            et = max(0, int(it.get("margemEtapas") or 0))
        except Exception:
            et = 2
        raw_pc = it.get("margemPct")
        pc = max(0.0, _parse_num_br_py(raw_pc)) if raw_pc not in (None, "") and str(raw_pc).strip() != "" else p1_pad
        if et == 0:
            return 0.0, 0.0
        if et == 1:
            return pc, 0.0
        return pc, pc
    return p1_pad, p2_pad


def gerar_custos_pdf(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> bytes:
    """Gera PDF A4 Paisagem interno da Planilha de Custos (NÃO enviar ao cliente)."""
    orc = projeto.get("orcamento") or {}
    orc_pad = (config or {}).get("orcamentoPadrao") or {}
    cliente = (orc.get("cliente") or projeto.get("cliente") or "").strip() or "Cliente"
    data_orc = normalizar_data_ddmmyyyy(orc.get("data"))
    itens = orc.get("itens") or []

    mp1, mp2 = _get_margem_padrao_py(orc, config or {})
    fator_pad = (1.0 + mp1 / 100.0) * (1.0 + mp2 / 100.0)
    pct_total_pad = (fator_pad - 1.0) * 100.0
    led_padrao = _parse_num_br_py(orc_pad.get("valorLedMetro"))
    if led_padrao <= 0:
        led_padrao = 500.0
    mult_vidro_pad = 1 if str(orc_pad.get("multiplicadorVidroPadrao")) == "1" else 2

    rows_data: list[dict[str, Any]] = []
    total_mdf_bruto = 0.0
    total_mdf_1x = 0.0
    total_mdf_com_margem = 0.0
    total_led = 0.0
    total_vidro = 0.0
    total_metalon = 0.0
    total_extras = 0.0
    total_acess = 0.0
    total_calculado = 0.0
    total_com_1x = 0.0
    total_geral = 0.0
    qtd_manuais = 0
    qtd_a_cotar = 0
    tem_mdf_bruto = False

    for it in itens:
        if not isinstance(it, dict):
            continue
        nome = (it.get("titulo") or it.get("ambiente") or "Ambiente").strip()
        ac = it.get("acessorios") if isinstance(it.get("acessorios"), dict) else {}

        led_m = max(0.0, _parse_num_br_py(ac.get("ledMetros")))
        raw_led_u = ac.get("ledValorMetro")
        led_unit = max(0.0, _parse_num_br_py(raw_led_u)) if raw_led_u not in (None, "") and str(raw_led_u).strip() != "" else led_padrao
        led_total = round(led_m * led_unit, 2)

        vidro_liq = max(0.0, _parse_num_br_py(ac.get("vidroLiquido")))
        raw_vm = ac.get("vidroMult")
        if raw_vm in (None, ""):
            raw_vm = ac.get("vidroMultiplicador")
        if raw_vm in (None, ""):
            vidro_mult = mult_vidro_pad
        else:
            vidro_mult = 1 if str(raw_vm).strip() == "1" else 2
        vidro_total = round(vidro_liq * vidro_mult, 2)

        metalon_total = round(max(0.0, _parse_num_br_py(ac.get("metalonValor"))), 2)
        extras_arr = ac.get("extras") if isinstance(ac.get("extras"), list) else []
        extras_total = round(sum(max(0.0, _parse_num_br_py(ex.get("valor"))) for ex in extras_arr if isinstance(ex, dict)), 2)
        acess_line = round(led_total + vidro_total + metalon_total + extras_total, 2)

        p1, p2 = _get_margem_item_py(it, (mp1, mp2))
        has_bruto = it.get("valorMdfBruto") not in (None, "") and str(it.get("valorMdfBruto")).strip() != ""
        has_manual = it.get("valorManual") not in (None, "") and str(it.get("valorManual")).strip() != ""
        a_cotar = bool(it.get("aCotar"))

        if has_bruto:
            tem_mdf_bruto = True
            mdf_bruto = max(0.0, _parse_num_br_py(it.get("valorMdfBruto")))
            mdf_1x = _calc_mdf_com_margem_py(mdf_bruto, p1, 0.0)
            mdf_com_marg = _calc_mdf_com_margem_py(mdf_bruto, p1, p2)
            bruto_line = mdf_bruto
        else:
            mdf_bruto = None
            raw_marc = it.get("valorMarcenaria")
            if raw_marc not in (None, "") and str(raw_marc).strip() != "":
                mdf_com_marg = max(0.0, _parse_num_br_py(raw_marc))
            else:
                mdf_com_marg = max(0.0, _parse_num_br_py(it.get("valor")) - acess_line)
            mdf_1x = mdf_com_marg
            bruto_line = mdf_com_marg

        calc_line = _arredondar_real_inteiro_py(mdf_com_marg + acess_line)
        com_1x_line = round(mdf_1x + acess_line, 2)

        if has_manual:
            final_line = _arredondar_real_inteiro_py(it.get("valorManual"))
            qtd_manuais += 1
        elif it.get("valor") not in (None, "") and str(it.get("valor")).strip() != "":
            final_line = _arredondar_real_inteiro_py(it.get("valor"))
        else:
            final_line = calc_line

        if a_cotar:
            qtd_a_cotar += 1

        folga_1x_reais = round(final_line - com_1x_line, 2) if mdf_bruto is not None else None
        folga_1x_pct = round((folga_1x_reais / final_line) * 100.0, 1) if (folga_1x_reais is not None and final_line > 0) else None

        total_mdf_bruto += bruto_line
        total_mdf_1x += mdf_1x
        total_mdf_com_margem += mdf_com_marg
        total_led += led_total
        total_vidro += vidro_total
        total_metalon += metalon_total
        total_extras += extras_total
        total_acess += acess_line
        total_calculado += calc_line
        total_com_1x += com_1x_line
        total_geral += final_line

        rows_data.append({
            "nome": nome,
            "a_cotar": a_cotar,
            "is_manual": has_manual,
            "mdf_bruto": mdf_bruto,
            "mdf_com_marg": mdf_com_marg,
            "margem_lbl": _fmt_margem_label_py(p1, p2) if mdf_bruto is not None else "—",
            "p1": p1,
            "led_m": led_m,
            "led_total": led_total,
            "vidro_liq": vidro_liq,
            "vidro_mult": vidro_mult,
            "vidro_total": vidro_total,
            "metalon_total": metalon_total,
            "extras_total": extras_total,
            "extras_count": len(extras_arr),
            "final_line": final_line,
            "calc_line": calc_line,
            "folga_1x_pct": folga_1x_pct,
        })

    total_mdf_bruto = round(total_mdf_bruto, 2)
    total_mdf_1x = round(total_mdf_1x, 2)
    total_mdf_com_margem = round(total_mdf_com_margem, 2)
    total_led = round(total_led, 2)
    total_vidro = round(total_vidro, 2)
    total_metalon = round(total_metalon, 2)
    total_extras = round(total_extras, 2)
    total_acess = round(total_acess, 2)
    total_calculado = round(total_calculado, 2)
    total_com_1x = round(total_com_1x, 2)
    total_geral = round(total_geral, 2)

    mdf_alvo_geral = total_geral - total_acess
    extra_pct_sobre_1x = round(((mdf_alvo_geral / total_mdf_1x) - 1.0) * 100.0, 1) if (tem_mdf_bruto and total_mdf_1x > 0 and total_geral > 0) else None
    folga_pad_reais = round(total_geral - total_calculado, 2)
    folga_pad_pct = round((folga_pad_reais / total_geral) * 100.0, 1) if total_geral > 0 else 0.0
    folga_1x_reais_g = round(total_geral - total_com_1x, 2) if tem_mdf_bruto else None
    folga_1x_pct_g = round((folga_1x_reais_g / total_geral) * 100.0, 1) if (folga_1x_reais_g is not None and total_geral > 0) else None

    # Layout A4 Paisagem
    PW, PH = 842.0, 595.0
    ML, MR, MT, MB = 28.0, 28.0, 24.0, 30.0
    CW = PW - ML - MR  # 786.0

    # 8 colunas somando exatamente 786 pt
    col_defs = [
        ("Ambiente", 186.0, "left"),
        ("MDF Promob", 95.0, "right"),
        ("Margem", 78.0, "center"),
        ("LED", 82.0, "right"),
        ("Vidro", 86.0, "right"),
        ("Metalon", 78.0, "right"),
        ("Extras", 78.0, "right"),
        ("Final p/ Cliente", 103.0, "right"),
    ]
    col_x = [ML]
    for _lbl, cw, _al in col_defs:
        col_x.append(col_x[-1] + cw)

    f_reg, f_bld, f_ita, _f_bi = _get_pdf_fonts()

    # Paleta
    c_dark = (58 / 255.0, 58 / 255.0, 58 / 255.0)
    c_gold = (214 / 255.0, 168 / 255.0, 41 / 255.0)
    c_red_bg = (185 / 255.0, 28 / 255.0, 48 / 255.0)
    c_border = (212 / 255.0, 212 / 255.0, 218 / 255.0)
    c_hdr_bg = (243 / 255.0, 243 / 255.0, 246 / 255.0)
    c_zebra = (250 / 255.0, 250 / 255.0, 252 / 255.0)
    c_tot_bg = (239 / 255.0, 240 / 255.0, 244 / 255.0)
    c_kpi_bg = (255 / 255.0, 255 / 255.0, 255 / 255.0)
    c_kpi_hi_bg = (255 / 255.0, 245 / 255.0, 246 / 255.0)
    c_kpi_hi_bd = (214 / 255.0, 82 / 255.0, 102 / 255.0)
    c_warn_bg = (254 / 255.0, 246 / 255.0, 224 / 255.0)
    c_warn_bd = (224 / 255.0, 182 / 255.0, 84 / 255.0)
    c_warn_tx = (132 / 255.0, 86 / 255.0, 12 / 255.0)
    c_muted = (105 / 255.0, 110 / 255.0, 120 / 255.0)
    c_green = (22 / 255.0, 118 / 255.0, 62 / 255.0)
    c_ink = (28 / 255.0, 30 / 255.0, 36 / 255.0)
    c_white = (1.0, 1.0, 1.0)
    c_soft_w = (226 / 255.0, 228 / 255.0, 232 / 255.0)

    def _put_text(page: pymupdf.Page, x: float, y_base: float, text: str, font: pymupdf.Font, fs: float, color=c_ink) -> None:
        if not text:
            return
        tw = pymupdf.TextWriter(page.rect)
        tw.append((x, y_base), text, font=font, fontsize=fs)
        tw.write_text(page, color=color)

    def _put_aligned(page: pymupdf.Page, x0: float, x1: float, y_base: float, text: str, font: pymupdf.Font, fs: float, align: str = "left", color=c_ink, pad: float = 6.0) -> None:
        if not text:
            return
        w_txt = font.text_length(text, fontsize=fs)
        if align == "right":
            tx = x1 - pad - w_txt
        elif align == "center":
            tx = x0 + max(pad, ((x1 - x0) - w_txt) / 2.0)
        else:
            tx = x0 + pad
        _put_text(page, tx, y_base, text, font, fs, color)

    def _fit_text_ellipsis(text: str, font: pymupdf.Font, fs: float, max_w: float) -> str:
        s = str(text or "")
        if font.text_length(s, fontsize=fs) <= max_w:
            return s
        while len(s) > 1 and font.text_length(s + "…", fontsize=fs) > max_w:
            s = s[:-1]
        return s.rstrip() + "…"

    def _draw_header_bar(page: pymupdf.Page, compact: bool = False) -> float:
        bh = 34.0 if compact else 48.0
        rect = pymupdf.Rect(ML, MT, ML + CW, MT + bh)
        page.draw_rect(rect, color=None, fill=c_dark)
        page.draw_rect(pymupdf.Rect(ML, MT + bh - 3.0, ML + CW, MT + bh), color=None, fill=c_gold)

        title = "PLANILHA DE CUSTOS — USO INTERNO"
        _put_text(page, ML + 12.0, MT + (19.0 if compact else 22.0), title, f_bld, 11.5 if compact else 13.0, c_white)
        tw_t = f_bld.text_length(title, fontsize=11.5 if compact else 13.0)
        pill_x = ML + 12.0 + tw_t + 10.0
        pill_lbl = "NÃO ENVIAR AO CLIENTE"
        pw_p = f_bld.text_length(pill_lbl, fontsize=6.8) + 12.0
        py0 = MT + (8.0 if compact else 11.5)
        page.draw_rect(pymupdf.Rect(pill_x, py0, pill_x + pw_p, py0 + 13.5), color=None, fill=c_red_bg, radius=0.25)
        _put_text(page, pill_x + 6.0, py0 + 9.3, pill_lbl, f_bld, 6.8, c_white)

        if not compact:
            sub_left = f"Cliente: {cliente}   ·   Data: {data_orc}"
            _put_text(page, ML + 12.0, MT + 37.5, _fit_text_ellipsis(sub_left, f_reg, 8.6, 390.0), f_reg, 8.6, c_soft_w)

            fator_str = f"{fator_pad:.4f}".replace(".", ",")
            pct_str = f"{pct_total_pad:.2f}".replace(".", ",")
            r1 = f"Margem padrão: {_fmt_margem_label_py(mp1, mp2)} (= ×{fator_str} / +{pct_str}%)"
            r2 = f"LED padrão: {formatar_brl(led_padrao)}/m  ·  Vidro padrão: ×{mult_vidro_pad}"
            _put_aligned(page, ML + 400.0, ML + CW, MT + 20.5, r1, f_bld, 8.4, "right", c_white, pad=12.0)
            _put_aligned(page, ML + 400.0, ML + CW, MT + 35.5, r2, f_reg, 7.8, "right", c_soft_w, pad=12.0)
        else:
            _put_aligned(page, ML + 400.0, ML + CW, MT + 19.5, f"Cliente: {cliente} · {data_orc}", f_reg, 8.2, "right", c_soft_w, pad=12.0)
        return MT + bh + 10.0

    def _draw_table_header(page: pymupdf.Page, y_top: float) -> float:
        hh = 22.0
        page.draw_rect(pymupdf.Rect(ML, y_top, ML + CW, y_top + hh), color=c_border, fill=c_hdr_bg, width=0.6)
        for i, (lbl, _cw, al) in enumerate(col_defs):
            _put_aligned(page, col_x[i], col_x[i + 1], y_top + 14.0, lbl.upper(), f_bld, 7.4, al, c_muted, pad=6.0)
            if i > 0:
                page.draw_line((col_x[i], y_top), (col_x[i], y_top + hh), color=c_border, width=0.45)
        return y_top + hh

    doc = pymupdf.open()
    page = doc.new_page(width=PW, height=PH)
    y = _draw_header_bar(page, compact=False)

    # 4 KPI cards
    gap_k = 8.0
    kw = (CW - gap_k * 3) / 4.0
    kh = 48.0
    kpis = [
        ("MDF BRUTO (PROMOB)", formatar_brl(total_mdf_bruto), "Soma base antes da margem", False),
        ("MDF COM MARGEM", formatar_brl(total_mdf_com_margem), f"Acréscimo: {formatar_brl(total_mdf_com_margem - total_mdf_bruto)}", False),
        ("COMPLEMENTOS", formatar_brl(total_acess), f"LED {formatar_brl(total_led)} · Vid. {formatar_brl(total_vidro)} · Met. {formatar_brl(total_metalon)}", False),
        ("TOTAL FINAL P/ CLIENTE", formatar_brl(total_geral), f"{qtd_manuais} manual(is) ajustado(s)" if qtd_manuais > 0 else "Sincronizado c/ Orçamento e Contrato", True),
    ]
    for i, (k_lbl, k_val, k_sub, is_hi) in enumerate(kpis):
        kx = ML + i * (kw + gap_k)
        page.draw_rect(
            pymupdf.Rect(kx, y, kx + kw, y + kh),
            color=c_kpi_hi_bd if is_hi else c_border,
            fill=c_kpi_hi_bg if is_hi else c_kpi_bg,
            width=0.9 if is_hi else 0.6,
        )
        _put_text(page, kx + 9.0, y + 13.0, k_lbl, f_bld, 6.8, c_red_bg if is_hi else c_muted)
        _put_text(page, kx + 9.0, y + 31.0, k_val, f_bld, 13.2, c_ink)
        _put_text(page, kx + 9.0, y + 42.5, _fit_text_ellipsis(k_sub, f_reg, 6.6, kw - 16.0), f_reg, 6.6, c_muted)
    y += kh + 8.0

    # Barra compacta de margem equivalente / folga / desconto limite
    if tem_mdf_bruto and total_geral > 0:
        mh = 30.0
        page.draw_rect(pymupdf.Rect(ML, y, ML + CW, y + mh), color=c_border, fill=c_hdr_bg, width=0.55)
        seg_w = CW / 3.0
        if extra_pct_sobre_1x is not None:
            if extra_pct_sobre_1x >= 0:
                eq_txt = f"{_fmt_pct_short_py(mp1)}% + {_fmt_num_br_py(extra_pct_sobre_1x, 1)}%"
            else:
                eq_txt = f"{_fmt_pct_short_py(mp1)}% ({_fmt_num_br_py(extra_pct_sobre_1x, 1)}%)"
        else:
            eq_txt = "—"
        folga_sign = "+" if folga_pad_reais > 0 else ""
        folga_txt = f"{folga_sign}{formatar_brl(folga_pad_reais)} ({folga_sign}{_fmt_num_br_py(folga_pad_pct, 1)}%)"
        desc_txt = (
            f"{formatar_brl(max(0.0, folga_1x_reais_g or 0.0))} ({_fmt_num_br_py(max(0.0, folga_1x_pct_g or 0.0), 1)}%)"
            if folga_1x_reais_g is not None and folga_1x_reais_g >= 0
            else f"Abaixo de {_fmt_pct_short_py(mp1)}% ({formatar_brl(folga_1x_reais_g or 0.0)})"
        )
        meter_cols = [
            ("EQUIVALENTE NO MDF", eq_txt, c_ink),
            (f"FOLGA ATÉ O PADRÃO ({_fmt_margem_label_py(mp1, mp2)})", folga_txt, c_ink),
            (f"DESCONTO LIMITE ATÉ {_fmt_pct_short_py(mp1)}%", desc_txt, c_green if (folga_1x_reais_g or 0.0) >= 0 else c_red_bg),
        ]
        for i, (m_lbl, m_val, m_col) in enumerate(meter_cols):
            mx = ML + i * seg_w
            if i > 0:
                page.draw_line((mx, y + 5.0), (mx, y + mh - 5.0), color=c_border, width=0.5)
            _put_text(page, mx + 10.0, y + 11.2, m_lbl, f_bld, 6.4, c_muted)
            _put_text(page, mx + 10.0, y + 23.0, m_val, f_bld, 9.2, m_col)
        y += mh + 7.0

    # Aviso de itens "A cotar"
    if qtd_a_cotar > 0:
        ah = 19.0
        page.draw_rect(pymupdf.Rect(ML, y, ML + CW, y + ah), color=c_warn_bd, fill=c_warn_bg, width=0.6)
        _put_text(
            page,
            ML + 9.0,
            y + 12.6,
            f"Atenção: há {qtd_a_cotar} ambiente(s) marcado(s) como A cotar (aguardando vidro / metalon / extras).",
            f_bld,
            7.8,
            c_warn_tx,
        )
        y += ah + 8.0

    y = _draw_table_header(page, y)

    row_h = 28.0
    max_y = PH - MB - 10.0

    if not rows_data:
        page.draw_rect(pymupdf.Rect(ML, y, ML + CW, y + 32.0), color=c_border, fill=c_white, width=0.5)
        _put_aligned(page, ML, ML + CW, y + 19.0, "Nenhum ambiente cadastrado neste orçamento.", f_ita, 9.0, "center", c_muted)
        y += 32.0
    else:
        for idx, rd in enumerate(rows_data):
            if y + row_h > max_y:
                page = doc.new_page(width=PW, height=PH)
                y = _draw_header_bar(page, compact=True)
                y = _draw_table_header(page, y)

            bg = c_warn_bg if rd["is_manual"] else (c_zebra if idx % 2 == 1 else c_white)
            page.draw_rect(pymupdf.Rect(ML, y, ML + CW, y + row_h), color=c_border, fill=bg, width=0.45)
            for ci in range(1, len(col_defs)):
                page.draw_line((col_x[ci], y), (col_x[ci], y + row_h), color=c_border, width=0.35)

            # Col 0: Ambiente + tags
            nm_txt = _fit_text_ellipsis(rd["nome"], f_bld, 8.5, col_defs[0][1] - 12.0)
            _put_text(page, col_x[0] + 6.0, y + 11.8, nm_txt, f_bld, 8.5, c_ink)
            tags = []
            if rd["a_cotar"]:
                tags.append("A cotar")
            if rd["is_manual"]:
                tags.append("Manual")
            if rd["extras_count"] > 1:
                tags.append(f"{rd['extras_count']} extras")
            if tags:
                _put_text(page, col_x[0] + 6.0, y + 22.0, " · ".join(tags), f_bld, 6.6, c_warn_tx)
            else:
                _put_text(page, col_x[0] + 6.0, y + 22.0, f"Item #{idx + 1}", f_reg, 6.4, c_muted)

            # Col 1: MDF Promob
            if rd["mdf_bruto"] is not None:
                _put_aligned(page, col_x[1], col_x[2], y + 11.8, formatar_brl(rd["mdf_bruto"]), f_reg, 8.2, "right", c_ink)
                _put_aligned(page, col_x[1], col_x[2], y + 22.0, f"c/ marg: {formatar_brl(rd['mdf_com_marg'])}", f_reg, 6.2, "right", c_green)
            else:
                _put_aligned(page, col_x[1], col_x[2], y + 15.5, "—", f_reg, 8.2, "right", c_muted)

            # Col 2: Margem
            _put_aligned(page, col_x[2], col_x[3], y + 15.5, rd["margem_lbl"], f_reg, 7.6, "center", c_ink if rd["mdf_bruto"] is not None else c_muted)

            # Col 3: LED
            if rd["led_total"] > 0 or rd["led_m"] > 0:
                _put_aligned(page, col_x[3], col_x[4], y + 11.8, formatar_brl(rd["led_total"]), f_reg, 8.1, "right", c_ink)
                _put_aligned(page, col_x[3], col_x[4], y + 22.0, f"{_fmt_num_br_py(rd['led_m'], 1)} m", f_reg, 6.3, "right", c_muted)
            else:
                _put_aligned(page, col_x[3], col_x[4], y + 15.5, "—", f_reg, 8.1, "right", c_muted)

            # Col 4: Vidro
            if rd["vidro_total"] > 0 or rd["vidro_liq"] > 0:
                _put_aligned(page, col_x[4], col_x[5], y + 11.8, formatar_brl(rd["vidro_total"]), f_reg, 8.1, "right", c_ink)
                _put_aligned(page, col_x[4], col_x[5], y + 22.0, f"Líq. {formatar_brl(rd['vidro_liq'])} ×{rd['vidro_mult']}", f_reg, 6.0, "right", c_muted)
            else:
                _put_aligned(page, col_x[4], col_x[5], y + 15.5, "—", f_reg, 8.1, "right", c_muted)

            # Col 5: Metalon
            if rd["metalon_total"] > 0:
                _put_aligned(page, col_x[5], col_x[6], y + 15.5, formatar_brl(rd["metalon_total"]), f_reg, 8.1, "right", c_ink)
            else:
                _put_aligned(page, col_x[5], col_x[6], y + 15.5, "—", f_reg, 8.1, "right", c_muted)

            # Col 6: Extras
            if rd["extras_total"] > 0:
                _put_aligned(page, col_x[6], col_x[7], y + 11.8 if rd["extras_count"] > 1 else y + 15.5, formatar_brl(rd["extras_total"]), f_reg, 8.1, "right", c_ink)
                if rd["extras_count"] > 1:
                    _put_aligned(page, col_x[6], col_x[7], y + 22.0, f"{rd['extras_count']} itens", f_reg, 6.2, "right", c_muted)
            else:
                _put_aligned(page, col_x[6], col_x[7], y + 15.5, "—", f_reg, 8.1, "right", c_muted)

            # Col 7: Final p/ Cliente
            _put_aligned(page, col_x[7], col_x[8], y + 11.8, formatar_brl(rd["final_line"]), f_bld, 8.5, "right", c_ink)
            mode_lbl = "Manual" if rd["is_manual"] else "Auto"
            if rd["folga_1x_pct"] is not None:
                sub_fin = f"{mode_lbl} · Desc. {_fmt_pct_short_py(rd['p1'])}%: {_fmt_num_br_py(rd['folga_1x_pct'], 1)}%"
                sub_col = c_green if rd["folga_1x_pct"] >= 0 else c_red_bg
            else:
                sub_fin = mode_lbl
                sub_col = c_muted
            _put_aligned(page, col_x[7], col_x[8], y + 22.0, sub_fin, f_reg, 6.1, "right", sub_col)

            y += row_h

    # Linha TOTAL
    tot_h = 26.0
    if y + tot_h > max_y:
        page = doc.new_page(width=PW, height=PH)
        y = _draw_header_bar(page, compact=True)
        y = _draw_table_header(page, y)

    page.draw_rect(pymupdf.Rect(ML, y, ML + CW, y + tot_h), color=c_dark, fill=c_tot_bg, width=0.8)
    for ci in range(1, len(col_defs)):
        page.draw_line((col_x[ci], y), (col_x[ci], y + tot_h), color=c_border, width=0.4)
    _put_text(page, col_x[0] + 6.0, y + 16.0, f"TOTAL ({len(rows_data)})", f_bld, 8.8, c_ink)
    _put_aligned(page, col_x[1], col_x[2], y + 16.0, formatar_brl(total_mdf_bruto), f_bld, 8.3, "right", c_ink)
    _put_aligned(page, col_x[2], col_x[3], y + 16.0, _fmt_margem_label_py(mp1, mp2), f_reg, 7.2, "center", c_muted)
    _put_aligned(page, col_x[3], col_x[4], y + 16.0, formatar_brl(total_led), f_bld, 8.2, "right", c_ink)
    _put_aligned(page, col_x[4], col_x[5], y + 16.0, formatar_brl(total_vidro), f_bld, 8.2, "right", c_ink)
    _put_aligned(page, col_x[5], col_x[6], y + 16.0, formatar_brl(total_metalon), f_bld, 8.2, "right", c_ink)
    _put_aligned(page, col_x[6], col_x[7], y + 16.0, formatar_brl(total_extras), f_bld, 8.2, "right", c_ink)
    _put_aligned(page, col_x[7], col_x[8], y + 16.0, formatar_brl(total_geral), f_bld, 8.8, "right", c_red_bg)

    # Rodapé em todas as páginas
    total_pages = len(doc)
    for pi in range(total_pages):
        pg = doc[pi]
        fy = PH - 16.0
        pg.draw_line((ML, fy - 7.0), (ML + CW, fy - 7.0), color=c_border, width=0.45)
        _put_text(pg, ML, fy + 2.0, "Documento interno — uso exclusivo da equipe · NÃO ENVIAR AO CLIENTE", f_ita, 7.2, c_muted)
        _put_aligned(pg, ML + 400.0, ML + CW, fy + 2.0, f"Página {pi + 1} / {total_pages}", f_reg, 7.2, "right", c_muted, pad=0.0)

    out = io.BytesIO()
    doc.save(out)
    doc.close()
    return out.getvalue()
