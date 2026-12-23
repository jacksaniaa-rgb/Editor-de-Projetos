#!/usr/bin/env python3
"""
Gerador Automático de Projeto — Editor de Detalhamento
Lê a pasta de qualquer cliente (.sav do Promob, prints .png/.jpg e Contrato .docx/.pdf),
extrai medidas e textos de acabamento, detecta contornos reais nas imagens e gera `projeto.json`.
"""

import argparse
import base64
import glob
import io
import json
import math
import os
import re
import subprocess
import sys
import unicodedata
import uuid
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

try:
    import cv2
    import numpy as np
    _HAS_CV2 = True
except ImportError:
    cv2 = None  # type: ignore[assignment]
    np = None  # type: ignore[assignment]
    _HAS_CV2 = False
import pymupdf
from PIL import Image

# Folha A4 Paisagem em milímetros (297 x 210 mm)
PAGE_W = 297.0
PAGE_H = 210.0
PRINT_ZONE = (5.5, 2.5, 286.0, 170.5)  # x, y, w, h
CARIMBO_RECT = (5.5, 175.0, 286.0, 30.5)

IGNORE_LAYERS = {
    "decore", "1-decor", "decore promob", "decore promob-aberturas",
    "parede", "piso", "teto", "luz", "luzes", "gaya iluminacao",
    "catalog3d items", "electrolux", "passagens", "torralba", "zen",
    "hettich", "contatto", "alternativa componentes", "artetilica",
    "luz - acessorios artetilica", "acessorios", "hidraulica", "eletrica",
    "esquadrias", "janelas", "portas",
}

IGNORE_ID_PREFIXES = (
    "salgado", "zen_", "tor_", "ace_", "aces_", "wur_", "ocu_",
    "plus_ace_", "sem_pux", "dorm_comp_acess_cab", "dec_", "ele_",
)

FINISH_MAP = {
    "coz_branco": "Branco",
    "dor_branco": "Branco",
    "coz_gre_nat_hor_ipe_gua": "Ipê Guarani",
    "coz_gre_nat_ipe_gua": "Ipê Guarani",
    "coz_gre_fita_nat_ipe_gua": "Ipê Guarani",
    "coz_gre_toc_gre": "Greige",
    "coz_gre_fita_toc_gre": "Greige",
    "coz_gre_fita_fro_toc_gre": "Greige",
    "dor_gre_int_toc_gre": "Greige",
    "dor_gre_fita_toc_gre": "Greige",
    "dor_gre_fita_fro_toc_gre": "Greige",
    "coz_gre_toc_col_rom": "Granile / Roma",
    "coz_gre_toc_col_bel": "Cinza Puro",
    "coz_gre_mat_lon": "Londres / Cinza Puro",
}

CANONICAL_ALIASES = [
    ("planta_geral", ["planta geral", "apartamento", "planta baixa geral"]),
    ("sala_buffet", ["buffet", "cristaleira", "jantar"]),
    ("sala", ["sala", "home", "tv sala", "living", "estar"]),
    ("cozinha", ["cozinha", "kitchen"]),
    ("gourmet", ["gourmet", "churrasqueira", "varanda"]),
    ("lavanderia", ["lavanderia", "area de servico", "servico"]),
    ("lavabo", ["lavabo"]),
    ("rouparia", ["rouparia", "roupeiro", "circulacao"]),
    ("wc_suite_1", ["wc suite 1", "suite 1 wc", "banheiro suite 1", "bwc suite 1"]),
    ("suite_1", ["suite 1", "dormitorio 1", "quarto 1"]),
    ("wc_suite_2", ["wc suite 2", "suite 2 wc", "banheiro suite 2", "bwc suite 2"]),
    ("suite_2", ["suite 2", "dormitorio 2", "quarto 2"]),
    ("wc_suite_casal", ["wc suite casal", "suite master wc", "suite casal wc", "banheiro casal", "bwc casal", "banho casal"]),
    ("closet", ["closet"]),
    ("suite_casal", ["suite casal", "suite master", "master", "casal"]),
    ("wc_social", ["wc social", "banheiro social", "bwc social"]),
]


def strip_accents(s: str) -> str:
    nf = unicodedata.normalize("NFD", str(s or ""))
    return "".join(ch for ch in nf if unicodedata.category(ch) != "Mn")


def norm_text(s: str) -> str:
    s = strip_accents(s).lower()
    s = re.sub(r"[_\-/\\]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _compact_slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", strip_accents(s).lower())


def _clean_print_stem(filename: str) -> str:
    stem = Path(str(filename or "")).stem.strip()
    prev = None
    while stem and stem != prev:
        prev = stem
        # Remove sufixos de numeração de vista: "(1)", "-01", "_02", sem remover o "1" de "Suite 1"
        stem = re.sub(r"(?:\s*\(\d+\)|\s*[\-_]\s*\d+)$", "", stem).strip()
    return stem


def _clean_sav_stem_label(sav_path: Path | None) -> str:
    if sav_path is None:
        return ""
    stem = sav_path.stem.strip()
    if not stem or re.fullmatch(r"[0-9a-f]{16,}", stem.lower()):
        return ""
    cleaned = re.sub(r"^\d+[\s\-_]+", "", stem).strip()
    cleaned = re.sub(r"(?i)[\s\-_]+(?:v\d+|final|atualizado|backup)$", "", cleaned).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned


_GENERIC_PRINT_WORDS = {
    "print", "foto", "imagem", "img", "vista", "perspectiva",
    "whatsapp", "image", "captura", "screenshot", "render",
    "detalhe", "ambiente", "planta", "baixa", "interna", "interno",
    "fechada", "aberta", "frente", "frontal", "lateral", "corte",
}


def _is_generic_print_name(filename: str) -> bool:
    stem = _clean_print_stem(filename)
    n = norm_text(stem)
    if not n or re.fullmatch(r"[\d\s]+", n):
        return True
    tokens = [t for t in n.split() if not t.isdigit()]
    if not tokens:
        return True
    return all(t in _GENERIC_PRINT_WORDS for t in tokens)


def _match_key_in_candidates(
    target_raw: str,
    candidates: list[str],
    room_labels: dict[str, str] | None = None,
) -> str | None:
    if not target_raw or not candidates:
        return None
    cand_set = set(candidates)
    ckey = canonical_room_key(target_raw)
    if ckey in cand_set:
        return ckey

    t_slug = _compact_slug(target_raw)
    if not t_slug:
        return None

    labels = room_labels or {}
    # 1) Igualdade exata de slug compacto
    for c in candidates:
        if t_slug == _compact_slug(c) or t_slug == _compact_slug(labels.get(c, "")):
            return c

    # 2) Melhor substring por slug compacto (prioriza candidato contido no alvo: ex. "sala" em "salapisoinferior")
    best_key = None
    best_score = 0
    for c in candidates:
        for raw_c in (c, labels.get(c, "")):
            c_slug = _compact_slug(raw_c)
            if len(c_slug) < 4 or len(t_slug) < 4:
                continue
            if c_slug in t_slug:
                score = len(c_slug) * 2
                if score > best_score:
                    best_score = score
                    best_key = c
    return best_key


_PRETTY_ROOM_NAMES = {
    "planta_geral": "Apartamento (Planta Geral)",
    "sala": "Sala",
    "sala_buffet": "Sala / Buffet",
    "gourmet": "Gourmet",
    "cozinha": "Cozinha",
    "lavanderia": "Lavanderia",
    "lavabo": "Lavabo",
    "rouparia": "Circulação / Rouparia",
    "suite_1": "Suíte 1",
    "wc_suite_1": "WC Suíte 1",
    "suite_2": "Suíte 2",
    "wc_suite_2": "WC Suíte 2",
    "suite_casal": "Suíte Casal",
    "closet": "Closet (Suíte Casal)",
    "wc_suite_casal": "WC Suíte Casal",
    "wc_social": "WC Social",
}


def _format_room_label(key: str, raw_fallback: str = "") -> str:
    if key in _PRETTY_ROOM_NAMES:
        return _PRETTY_ROOM_NAMES[key]
    raw = re.sub(r"^\d+[\s\-_]*", "", str(raw_fallback or "")).strip()
    if raw:
        return raw.title() if raw.islower() else raw
    return pretty_room_name(key, raw_fallback)


def natural_key(s: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", str(s))]


def fmt_medida(val: float) -> str:
    """Arredondamento limpo: inteiros ou ,5 apenas quando próximo de meia unidade."""
    v = float(val)
    whole = math.floor(v)
    frac = v - whole
    if 0.35 <= frac <= 0.65:
        return f"{whole},5"
    return str(int(round(v)))


def fmt_medida_str(s: str) -> str:
    s = str(s).strip()
    if not s:
        return s
    try:
        v = float(s.replace(",", "."))
        return fmt_medida(v)
    except ValueError:
        return s


def canonical_room_key(raw_name: str) -> str:
    n = norm_text(raw_name)
    # Checks compostos antes dos simples
    ordered = sorted(
        [(k, al) for k, aliases in CANONICAL_ALIASES for al in aliases],
        key=lambda item: len(item[1]),
        reverse=True,
    )
    for key, alias in ordered:
        if alias in n:
            return key
    return re.sub(r"[^a-z0-9]+", "_", n).strip("_") or "ambiente"


def pretty_room_name(key: str, raw_fallback: str = "") -> str:
    if key in _PRETTY_ROOM_NAMES:
        return _PRETTY_ROOM_NAMES[key]
    cleaned = re.sub(r"^\d+[\s\-_]*", "", raw_fallback or key).strip()
    return cleaned.title() if cleaned else "Ambiente"


# ---------------------------------------------------------------------------
# 1. LEITURA E LOCALIZAÇÃO DO CONTRATO (.pdf ou .docx)
# ---------------------------------------------------------------------------

def localizar_contrato(pasta_cliente: Path, explicit_path: str | None = None) -> Path | None:
    if explicit_path:
        p = Path(explicit_path)
        return p if p.exists() else None

    candidatos = []
    ignore_tokens = ("arq-", "detalhamento", "geanne", "projeto-", "ficha_", "cozinha-")
    for root, dirs, files in os.walk(pasta_cliente):
        rel_depth = len(Path(root).relative_to(pasta_cliente).parts)
        if rel_depth > 3:
            dirs[:] = []
            continue
        for fn in files:
            ext = Path(fn).suffix.lower()
            if ext not in (".pdf", ".docx"):
                continue
            low = norm_text(fn)
            if any(tok in low for tok in ignore_tokens):
                continue
            score = 0
            if "contrato" in low:
                score += 100
            if "assinado" in low:
                score += 20
            if "orcamento" in low:
                score += 10
            if ext == ".docx":
                score += 2
            if score > 0:
                full = Path(root) / fn
                candidatos.append((score, -rel_depth, full.stat().st_mtime, full))

    if not candidatos:
        return None
    candidatos.sort(reverse=True)
    return candidatos[0][3]


def ler_texto_docx(path: Path) -> str:
    """Extrai texto de .docx via stdlib zipfile + xml (parágrafos e tabelas)."""
    lines = []
    with zipfile.ZipFile(path, "r") as z:
        if "word/document.xml" not in z.namelist():
            return ""
        xml_bytes = z.read("word/document.xml")
    root = ET.fromstring(xml_bytes)
    ns_w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    for p in root.iter(f"{ns_w}p"):
        texts = [t.text for t in p.iter(f"{ns_w}t") if t.text]
        line = "".join(texts).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def ler_texto_pdf(path: Path) -> str:
    doc = pymupdf.open(str(path))
    pages = []
    for page in doc:
        pages.append(page.get_text("text"))
    doc.close()
    return "\n".join(pages)


def extrair_contrato(contrato_path: Path | None, pasta_cliente: Path) -> dict:
    fallback_cliente = re.sub(r"^\d+[\s\-_]*", "", pasta_cliente.name).strip() or "Cliente"
    info = {
        "cliente": fallback_cliente,
        "ambientes_obs": {},   # key -> full contract text
        "ambientes_raw": {},   # raw_title -> full text
        "condicoes_gerais": "",
        "texto_bruto": "",
    }
    if not contrato_path or not contrato_path.exists():
        return info

    ext = contrato_path.suffix.lower()
    raw_text = ler_texto_pdf(contrato_path) if ext == ".pdf" else ler_texto_docx(contrato_path)
    info["texto_bruto"] = raw_text

    # 1) Nome do cliente
    lines = [re.sub(r"\s+", " ", ln).strip() for ln in raw_text.splitlines()]
    lines = [ln for ln in lines if ln]

    for i, ln in enumerate(lines):
        m = re.match(r"^(?:Nome|Cliente|Contratante)\s*[:\-]?\s*(.*)$", ln, flags=re.IGNORECASE)
        if m:
            val = m.group(1).strip()
            if not val and i + 1 < len(lines):
                nxt = lines[i + 1]
                if not re.match(r"^(CPF|CNPJ|RG|End|Cidade|Data|Celular|Email)\b", nxt, re.I):
                    val = nxt
            if val and len(val) > 2:
                info["cliente"] = val.strip(" :-")
                break

    # 2) Itens por ambiente antes de TOTAL / CONDIÇÕES GERAIS
    body_lines = []
    stop_markers = ("TOTAL:", "VALOR FINAL", "CONDICOES GERAIS", "CONDIÇÕES GERAIS")
    for ln in lines:
        up = norm_text(ln).upper()
        if any(up.startswith(norm_text(st).upper()) for st in stop_markers):
            break
        if re.match(r"^(?:ITEM|QUANT\.?|DESCRI[ÇC][ÃA]O|TOTAL)$", ln.strip(), flags=re.IGNORECASE):
            continue
        if re.match(r"^\d+(?:\s+\d+)*$", ln.strip()):
            continue
        body_lines.append(ln)

    joined = "\n".join(body_lines)
    # Match padrão: "<Ambiente> 100% MDF: <descricao>" (parando antes de R$ valor ou próximo item)
    pattern = re.compile(
        r"([^\n]+?)\s+100%\s*MDF\s*:\s*(.*?)(?=\n?\s*R\$\s*[\d\.,]+|\Z)",
        flags=re.IGNORECASE | re.DOTALL,
    )
    for m in pattern.finditer(joined):
        raw_env = re.sub(r"\s+", " ", m.group(1)).strip(" -:\n")
        raw_env = re.sub(r"^(?:\d+\s+)+", "", raw_env).strip()
        desc = re.sub(r"\s+", " ", m.group(2)).strip()
        if not raw_env or not desc:
            continue
        # Reconstrói linha limpa no estilo do carimbo
        obs_entry = f"{raw_env} 100% MDF: {desc}"
        key = canonical_room_key(raw_env)
        info["ambientes_raw"][raw_env] = obs_entry
        if key in info["ambientes_obs"]:
            if obs_entry not in info["ambientes_obs"][key]:
                info["ambientes_obs"][key] = f"{info['ambientes_obs'][key]} | {obs_entry}"
        else:
            info["ambientes_obs"][key] = obs_entry

    # 3) Ferragens nas Condições Gerais para a Planta Geral
    ferragens = []
    low_full = norm_text(raw_text)
    if "corredica invisivel" in low_full:
        ferragens.append("Corrediça invisível")
    if "dobradicas com amortecimento" in low_full or "dobradicas com amortecedor" in low_full:
        ferragens.append("dobradiças com amortecimento")
    if "pistao a gas" in low_full:
        ferragens.append("pistão a gás")
    if ferragens:
        info["condicoes_gerais"] = (
            f"OBS: Projeto 100% MDF — {info['cliente']}. "
            + ", ".join(ferragens)
            + "."
        )
    else:
        info["condicoes_gerais"] = f"OBS: Projeto 100% MDF — {info['cliente']}."

    return info


# ---------------------------------------------------------------------------
# 2. LOCALIZAÇÃO E LEITURA GENÉRICA DO .sav (PROMOB)
# ---------------------------------------------------------------------------

def sav_has_ambient3d(path: Path) -> str | None:
    try:
        if not zipfile.is_zipfile(path):
            return None
        with zipfile.ZipFile(path, "r") as z:
            names = z.namelist()
            if "solucao/container1/document0/document0.ambient3d" in names:
                return "solucao/container1/document0/document0.ambient3d"
            for n in names:
                if n.lower().endswith(".ambient3d"):
                    return n
    except Exception:
        return None
    return None


def localizar_sav(pasta_cliente: Path, explicit_sav: str | None = None) -> tuple[Path | None, str | None]:
    if explicit_sav:
        p = Path(explicit_sav)
        if not p.exists():
            raise ValueError(f"Arquivo do Promob não encontrado: {p}")
        entry = sav_has_ambient3d(p)
        if entry:
            return p, entry
        if p.suffix.lower() == ".promob":
            procad_root = Path(r"C:\ProgramData\Procad")
            pref = norm_text(p.stem)[:7]
            if procad_root.exists() and pref:
                savs = []
                for sav_file in procad_root.glob("**/Connect/tempSav/**/*.sav"):
                    e2 = sav_has_ambient3d(sav_file)
                    if e2 and pref in norm_text(str(sav_file)):
                        savs.append((sav_file.stat().st_mtime, sav_file.stat().st_size, sav_file, e2))
                if savs:
                    savs.sort(reverse=True)
                    _, _, best_p, best_e = savs[0]
                    return best_p, best_e
        raise ValueError(
            "O arquivo do Promob selecionado não possui XML .ambient3d legível "
            "(dica: selecione o arquivo .sav exportado em Connect\\tempSav se o .promob for apenas um atalho)."
        )

    # 1) Procurar .sav locais e atalhos .promob na pasta do cliente
    promob_hints = []
    local_savs = []
    local_promobs = []
    for root, dirs, files in os.walk(pasta_cliente):
        rel_depth = len(Path(root).relative_to(pasta_cliente).parts)
        if rel_depth > 3:
            dirs[:] = []
            continue
        r_low = norm_text(root)
        is_aux_dir = any(tok in r_low for tok in ("ficha", "start", "teste", "backup"))
        for fn in files:
            ext = Path(fn).suffix.lower()
            full = Path(root) / fn
            if ext == ".sav":
                entry = sav_has_ambient3d(full)
                if entry:
                    local_savs.append((0 if is_aux_dir else 10, full.stat().st_mtime, full.stat().st_size, full, entry))
            elif ext == ".promob":
                entry = sav_has_ambient3d(full)
                if entry and not is_aux_dir:
                    local_promobs.append((10, full.stat().st_mtime, full.stat().st_size, full, entry))
                else:
                    promob_hints.append(full.stem)
                    if entry:
                        local_promobs.append((0, full.stat().st_mtime, full.stat().st_size, full, entry))

    if local_savs:
        local_savs.sort(reverse=True)
        _, _, _, best_p, best_e = local_savs[0]
        return best_p, best_e

    # 2) Priorizar .sav em Connect\tempSav quando existir atalho .promob na pasta de apresentação
    procad_root = Path(r"C:\ProgramData\Procad")
    if procad_root.exists():
        hint_prefixes = [norm_text(h)[:7] for h in promob_hints if h]
        savs = []
        for sav_file in procad_root.glob("**/Connect/tempSav/**/*.sav"):
            entry = sav_has_ambient3d(sav_file)
            if not entry:
                continue
            score = 0
            pnorm = norm_text(str(sav_file))
            for pref in hint_prefixes:
                if pref and pref in pnorm:
                    score += 50
            savs.append((score, sav_file.stat().st_mtime, sav_file.stat().st_size, sav_file, entry))
        if savs:
            savs.sort(reverse=True)
            _, _, _, best_p, best_e = savs[0]
            return best_p, best_e

    if local_promobs:
        local_promobs.sort(reverse=True)
        _, _, _, best_p, best_e = local_promobs[0]
        return best_p, best_e

    return None, None


def get_xml_area(el) -> str:
    al = el.find("AREALAYER")
    if al is not None:
        l = al.find("LAYER")
        if l is not None:
            return l.attrib.get("DESCRIPTION", "")
    return ""


def get_xml_layer(el) -> str:
    l = el.find("LAYER")
    return l.attrib.get("DESCRIPTION", "") if l is not None else ""


def get_xml_dim(el) -> tuple[float, float, float]:
    d = el.find("INSERTDIMENSION")
    if d is not None:
        return (
            float(d.attrib.get("WIDTH", 0) or 0),
            float(d.attrib.get("HEIGHT", 0) or 0),
            float(d.attrib.get("DEPTH", 0) or 0),
        )
    return (0.0, 0.0, 0.0)


def get_xml_pos(el) -> tuple[float, float, float]:
    p = el.find("POSICAOINSERCAO/PONTOBASE")
    if p is not None:
        return (
            float(p.attrib.get("X", 0) or 0),
            float(p.attrib.get("Y", 0) or 0),
            float(p.attrib.get("Z", 0) or 0),
        )
    return (0.0, 0.0, 0.0)


def get_xml_desc(el) -> str:
    iid = el.attrib.get("ID", "")
    desc = ""
    for at in el.findall("ATTRIBUTES/ATTRIBUTE"):
        if at.attrib.get("ID") == "DESCRIPTION":
            desc = at.attrib.get("VALUE", "")
            break
    if not desc:
        desc = iid
    gav_cnt = sum(
        1 for s in el.iter("INFORMACOES")
        if s.attrib.get("ID", "").startswith(("coz_cai_gav_", "coz_cai_div_gavetao"))
    )
    desc = (
        desc.replace("$H$", "")
        .replace("#QUANT_GAVETA#", str(max(1, gav_cnt)))
        .replace("#QUANT_GAVETAO#", str(max(1, gav_cnt)))
    )
    desc = re.sub(r"\s+", " ", desc).strip()
    overrides = {
        "coz_ocultos_mol_v_lar_2015": "Moldura / Fechamento Vertical",
        "coz_ocultos_mol_h_lar_agr_2015": "Painel / Chapa MDF Horizontal",
        "coz_ocultos_mol_v_pro_2015": "Moldura / Fechamento Profundidade",
        "coz_tampprat_tampon_inf_2015": "Tamponamento MDF",
        "DOR_ARM_ARM_2P_v1": "Armário / Guarda-Roupa 2 Portas",
        "DOR_ARM_ARM_1P_v1": "Armário / Roupeiro 1 Porta",
        "dor_arm_can_cre_2p_v1": "Armário de Canto 2 Portas",
    }
    return overrides.get(iid, desc)


def get_xml_finishes(el) -> list[str]:
    found = []
    for m in el.iter("MODEL"):
        mt = m.attrib.get("IDMODELTYPE", "").lower()
        if mt in FINISH_MAP:
            name = FINISH_MAP[mt]
            if name not in found:
                found.append(name)
    return found[:3]


def extract_subdetails(el) -> dict:
    doors, drawers, shelves, thicks = [], [], [], set()
    for sub in el.iter("INFORMACOES"):
        if sub is el or sub.attrib.get("VISIBLE", "Y") == "N":
            continue
        sid = sub.attrib.get("ID", "").lower()
        w, h, d = get_xml_dim(sub)
        if any(k in sid for k in ("port_fre", "dor_por", "dorm_por")):
            if w > 30 and h > 30:
                doors.append((round(w, 1), round(h, 1)))
        elif any(k in sid for k in ("coz_cai_gav", "coz_cai_div_gavetao", "gav_int", "dorm_caixa_sap", "dorm_comp_fgav")):
            if "fgav" in sid or "gav" in sid:
                drawers.append((round(w, 1), round(h, 1)))
        elif "prat" in sid and w > 50 and d > 50:
            shelves.append((round(w, 1), round(d, 1), round(h, 1)))
            if 25 <= h <= 36:
                thicks.add(30)
            elif 14 <= h <= 19:
                thicks.add(int(round(h)))
        for val in (w, h, d):
            if abs(val - 15) <= 0.6:
                thicks.add(15)
            elif abs(val - 18) <= 0.6:
                thicks.add(18)
            elif abs(val - 30) <= 0.6:
                thicks.add(30)
    return {
        "portas": doors,
        "gavetas": drawers,
        "prateleiras": shelves,
        "espessuras": sorted(thicks),
    }


def _computar_resumo_por_chave(por_chave: dict) -> dict:
    resumo_por_chave = {}
    for k, mods in por_chave.items():
        paineis = []
        moveis = []
        espessuras = set()
        rodapes = set()
        profundidades = []

        for m in mods:
            desc_low = norm_text(m["descricao"])
            is_painel = (
                m["is_flat_panel"]
                or m["d"] <= 60.0
                or "painel" in desc_low
                or "ripado" in desc_low
                or "frisad" in desc_low
                or "cabec" in desc_low
            )
            pw_eff = m["painel_w"] if m["is_flat_panel"] else m["w"]
            ph_eff = m["painel_h"] if m["is_flat_panel"] else m["h"]
            if is_painel and ph_eff >= 450 and pw_eff >= 200:
                paineis.append(m)
            elif m["w"] >= 150 and m["h"] >= 120:
                moveis.append(m)

            if 100 <= m["d"] <= 850:
                profundidades.append(m["d"])
            if 50 <= m["z"] <= 260 and m["h"] >= 450:
                rodapes.add(int(round(m["z"])))
            for t in m["sub"]["espessuras"]:
                espessuras.add(t)
            if 26 <= m["h"] <= 35:
                espessuras.add(30)
            if "engross" in desc_low or "30mm" in desc_low:
                espessuras.add(30)

        tiras_friso = [
            m for m in mods
            if (10 <= m["w"] <= 40 and m["h"] >= 400) or (10 <= m["h"] <= 40 and m["w"] >= 400)
        ]

        total_largura = max((m["painel_w"] if m["is_flat_panel"] else m["w"] for m in mods), default=0.0)
        total_altura = max((m["painel_h"] if m["is_flat_panel"] else m["h"] for m in mods), default=0.0)

        resumo_por_chave[k] = {
            "modulos": mods,
            "paineis": paineis,
            "moveis": moveis,
            "tiras_friso": tiras_friso,
            "espessuras": sorted(espessuras),
            "rodapes": sorted(rodapes),
            "profundidade_principal": fmt_medida(max(profundidades)) if profundidades else "",
            "total_largura": fmt_medida(total_largura),
            "total_altura": fmt_medida(total_altura),
            "tem_painel_complexo": len(paineis) >= 2 or any((p["painel_w"] if p["is_flat_panel"] else p["w"]) >= 1500 for p in paineis),
            "tem_movel_complexo": len(moveis) >= 3,
        }
    return resumo_por_chave


def extrair_promob_sav(sav_path: Path | None, entry_name: str | None, default_ambiente: str | None = None) -> dict:
    if not sav_path or not entry_name:
        return {"modulos": [], "por_chave": {}, "resumo": {}, "areas_ordem": [], "room_labels": {}}

    with zipfile.ZipFile(sav_path, "r") as z:
        amb = z.read(entry_name).decode("utf-8", errors="replace")
    root = ET.fromstring(amb)
    info = root.find("INFORMACOES")
    if info is None:
        return {"modulos": [], "por_chave": {}, "resumo": {}, "areas_ordem": [], "room_labels": {}}

    raw_modules = []
    areas_pts = defaultdict(list)

    def walk(node, area=""):
        col = node.find("INFORMACOESCOLECAO")
        if col is None:
            return
        for item in col:
            if item.attrib.get("VISIBLE", "Y") == "N":
                continue
            own_area = get_xml_area(item)
            cur_area = own_area if (own_area and norm_text(own_area) != "sem area") else area
            itype = item.attrib.get("TYPE", "")
            layer = get_xml_layer(item)
            iid = item.attrib.get("ID", "")

            if itype in ("MODULO", "WARDROBE"):
                if norm_text(layer) in IGNORE_LAYERS or iid.lower().startswith(IGNORE_ID_PREFIXES):
                    continue
                px, py, pz = get_xml_pos(item)
                w, h, d = get_xml_dim(item)
                if max(w, h, d) <= 1.0:
                    continue
                area_clean = cur_area if (cur_area and norm_text(cur_area) != "sem area") else "Sem área"
                if area_clean != "Sem área":
                    areas_pts[area_clean].append((px, py))
                raw_modules.append({
                    "area_promob": area_clean,
                    "tipo": itype,
                    "layer": layer,
                    "id_modulo": iid,
                    "descricao": get_xml_desc(item),
                    "w": round(w, 1),
                    "h": round(h, 1),
                    "d": round(d, 1),
                    "x": round(px, 1),
                    "y": round(py, 1),
                    "z": round(pz, 1),
                    "acabamentos": get_xml_finishes(item),
                    "sub": extract_subdetails(item),
                })
            else:
                walk(item, cur_area)

    walk(info)

    # Atribui "Sem área" ao centróide mais próximo (genérico para qualquer projeto!)
    centroids = {}
    for a_name, pts in areas_pts.items():
        if pts:
            cx = sum(p[0] for p in pts) / len(pts)
            cy = sum(p[1] for p in pts) / len(pts)
            centroids[a_name] = (cx, cy)

    fallback_label = (default_ambiente or "").strip() or _clean_sav_stem_label(sav_path) or "Ambiente"
    room_labels: dict[str, str] = {}

    for m in raw_modules:
        if m["area_promob"] == "Sem área":
            if centroids:
                best_area, best_dist = "Sem área", 1e12
                for a_name, (cx, cy) in centroids.items():
                    dist = math.hypot(m["x"] - cx, m["y"] - cy)
                    if dist < best_dist:
                        best_dist = dist
                        best_area = a_name
                if best_dist <= 3500.0:
                    m["area_promob"] = best_area
                else:
                    m["area_promob"] = fallback_label
            else:
                m["area_promob"] = fallback_label

        key = canonical_room_key(m["area_promob"])
        m["room_key"] = key
        label = _format_room_label(key, m["area_promob"])
        m["ambiente"] = label
        if key not in room_labels:
            room_labels[key] = label
        # Para chapas/molduras horizontais rotacionadas (h=15/18, d=largura placa)
        dims_sorted = sorted([m["w"], m["h"], m["d"]])
        if m["h"] <= 45.0 and m["d"] >= 200.0 and m["w"] >= 1000.0 and (
            "mol_h" in m["id_modulo"].lower() or "mol_v" in m["id_modulo"].lower() or m["d"] >= 240.0
        ):
            m["painel_w"] = m["d"]
            m["painel_h"] = m["w"]
            m["painel_esp"] = m["h"]
            m["is_flat_panel"] = True
        elif dims_sorted[0] <= 45.0 and dims_sorted[1] >= 200.0 and dims_sorted[2] >= 1200.0:
            m["painel_w"] = m["w"] if m["d"] <= 45.0 else m["d"]
            m["painel_h"] = m["h"] if m["d"] <= 45.0 else m["w"]
            m["painel_esp"] = dims_sorted[0]
            m["is_flat_panel"] = True
        else:
            m["painel_w"] = m["w"]
            m["painel_h"] = m["h"]
            m["painel_esp"] = m["d"]
            m["is_flat_panel"] = False

        m["w_txt"] = fmt_medida(m["painel_w"] if m["is_flat_panel"] else m["w"])
        m["h_txt"] = fmt_medida(m["painel_h"] if m["is_flat_panel"] else m["h"])
        m["d_txt"] = fmt_medida(m["d"])

    por_chave = defaultdict(list)
    areas_ordem = []
    for m in raw_modules:
        k = m["room_key"]
        if k not in por_chave:
            areas_ordem.append(k)
        por_chave[k].append(m)

    resumo_por_chave = _computar_resumo_por_chave(por_chave)

    return {
        "modulos": raw_modules,
        "por_chave": dict(por_chave),
        "resumo": resumo_por_chave,
        "areas_ordem": areas_ordem,
        "room_labels": room_labels,
    }


def extrair_multiplos_sav(
    sav_entries: list[tuple[Path, str]],
    default_ambiente: str | None = None,
) -> tuple[dict, list[str]]:
    avisos: list[str] = []
    if not sav_entries:
        return {"modulos": [], "por_chave": {}, "resumo": {}, "areas_ordem": [], "room_labels": {}}, avisos

    all_modulos = []
    por_chave = defaultdict(list)
    areas_ordem = []
    room_labels: dict[str, str] = {}

    use_default = default_ambiente if len(sav_entries) == 1 else None
    for p, entry in sav_entries:
        try:
            info = extrair_promob_sav(p, entry, default_ambiente=use_default)
        except Exception as exc:
            avisos.append(f'Não foi possível ler "{p.name}": {exc}')
            continue
        if not info["modulos"]:
            avisos.append(f'"{p.name}" não contém módulos de marcenaria/MDF.')
            continue
        all_modulos.extend(info["modulos"])
        for k in info["areas_ordem"]:
            if k not in por_chave:
                areas_ordem.append(k)
            por_chave[k].extend(info["por_chave"][k])
        for k, lbl in info.get("room_labels", {}).items():
            if k not in room_labels or (lbl and room_labels[k].lower() == "ambiente"):
                room_labels[k] = lbl

    merged = {
        "modulos": all_modulos,
        "por_chave": dict(por_chave),
        "resumo": _computar_resumo_por_chave(por_chave),
        "areas_ordem": areas_ordem,
        "room_labels": room_labels,
    }
    return merged, avisos


# ---------------------------------------------------------------------------
# 3. PRINTS, DETECÇÃO DE CONTORNO E ARESTAS (OpenCV seguro no Windows)
# ---------------------------------------------------------------------------

def localizar_prints(pasta_cliente: Path, explicit_prints: str | None = None) -> tuple[Path, list[Path]]:
    if explicit_prints:
        p = Path(explicit_prints)
        imgs = [f for f in p.iterdir() if f.is_file() and f.suffix.lower() in (".png", ".jpg", ".jpeg")]
        imgs.sort(key=lambda f: natural_key(f.name))
        return p, imgs

    # Pontuar pastas contendo imagens
    pastas_imgs = []
    for root, dirs, files in os.walk(pasta_cliente):
        if "_editor_assets" in root:
            continue
        rel_depth = len(Path(root).relative_to(pasta_cliente).parts)
        if rel_depth > 3:
            dirs[:] = []
            continue
        imgs = [Path(root) / fn for fn in files if Path(fn).suffix.lower() in (".png", ".jpg", ".jpeg")]
        if len(imgs) < 2:
            continue
        rnorm = norm_text(str(Path(root)))
        score = len(imgs)
        if "print" in rnorm:
            score += 200
        m_num = re.search(r"(\d+)\s*(?:apresenta|spresenta)", rnorm)
        if m_num:
            score += int(m_num.group(1)) * 50
        pastas_imgs.append((score, Path(root), imgs))

    if not pastas_imgs:
        return pasta_cliente, []

    pastas_imgs.sort(key=lambda t: t[0], reverse=True)
    _, best_dir, imgs = pastas_imgs[0]
    imgs.sort(key=lambda f: natural_key(f.name))
    return best_dir, imgs


def imread_unicode(path: Path):
    if not _HAS_CV2:
        return None
    data = np.fromfile(str(path), dtype=np.uint8)
    if data.size == 0:
        return None
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


def detectar_contorno_e_arestas(img_path: Path) -> dict:
    """
    Detecta o bounding box real (bx0, by0, bx1, by1) do desenho/planta na imagem
    (excluindo margens brancas) e extrai picos reais de arestas verticais e horizontais.
    Retorna tudo normalizado em [0..1], além das dimensões originais.
    """
    if not _HAS_CV2:
        try:
            with Image.open(str(img_path)) as im:
                w, h = im.size
                gray = im.convert("L")
                scale = min(1.0, 320.0 / max(1, max(w, h)))
                sw, sh = max(16, int(w * scale)), max(16, int(h * scale))
                small = gray.resize((sw, sh))
                mask = small.point(lambda p: 255 if p < 245 else 0)
                bb = mask.getbbox()
                if bb:
                    bx0 = max(0.03, min(0.45, bb[0] / sw))
                    by0 = max(0.03, min(0.45, bb[1] / sh))
                    bx1 = min(0.97, max(bx0 + 0.18, bb[2] / sw))
                    by1 = min(0.95, max(by0 + 0.18, bb[3] / sh))
                else:
                    bx0, by0, bx1, by1 = 0.08, 0.08, 0.92, 0.88
                return {
                    "w": w,
                    "h": h,
                    "bbox": (round(bx0, 4), round(by0, 4), round(bx1, 4), round(by1, 4)),
                    "v_edges": [round(bx0, 4), round((bx0 + bx1) / 2, 4), round(bx1, 4)],
                    "h_edges": [round(by0, 4), round((by0 + by1) / 2, 4), round(by1, 4)],
                }
        except Exception:
            return {
                "w": 1920, "h": 1080,
                "bbox": (0.12, 0.12, 0.88, 0.84),
                "v_edges": [0.12, 0.50, 0.88],
                "h_edges": [0.12, 0.50, 0.84],
            }

    img = imread_unicode(img_path)
    if img is None:
        return {
            "w": 1920, "h": 1080,
            "bbox": (0.12, 0.12, 0.88, 0.84),
            "v_edges": [0.12, 0.50, 0.88],
            "h_edges": [0.12, 0.50, 0.84],
        }

    h, w = img.shape[:2]
    # Redimensionar temporariamente para análise super rápida e estável
    scale = min(1.0, 1200.0 / max(w, h))
    sw, sh = max(64, int(w * scale)), max(64, int(h * scale))
    small = cv2.resize(img, (sw, sh), interpolation=cv2.INTER_AREA) if scale < 1.0 else img
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

    # Máscara do conteúdo não-branco
    fg = (gray < 245).astype(np.uint8) * 255
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9))
    closed = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, kernel)

    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_area = sw * sh * 0.01
    valid_boxes = []
    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area >= min_area:
            x, y, cw, ch = cv2.boundingRect(cnt)
            valid_boxes.append((x, y, x + cw, y + ch))

    if valid_boxes:
        bx0 = min(b[0] for b in valid_boxes) / sw
        by0 = min(b[1] for b in valid_boxes) / sh
        bx1 = max(b[2] for b in valid_boxes) / sw
        by1 = max(b[3] for b in valid_boxes) / sh
    else:
        bx0, by0, bx1, by1 = 0.08, 0.08, 0.92, 0.88

    # Evitar colar na borda extrema caso a cena ocupe 100% da imagem
    bx0 = max(0.03, min(0.45, bx0))
    by0 = max(0.03, min(0.45, by0))
    bx1 = min(0.97, max(bx0 + 0.18, bx1))
    by1 = min(0.95, max(by0 + 0.18, by1))

    # Picos de arestas dentro do bounding box usando Sobel
    x0_px, y0_px = int(bx0 * sw), int(by0 * sh)
    x1_px, y1_px = int(bx1 * sw), int(by1 * sh)
    roi = gray[y0_px:y1_px, x0_px:x1_px]
    v_edges = [bx0, bx1]
    h_edges = [by0, by1]

    if roi.size > 0:
        sx = np.abs(cv2.Sobel(roi, cv2.CV_32F, 1, 0, ksize=3)).mean(axis=0)
        sy = np.abs(cv2.Sobel(roi, cv2.CV_32F, 0, 1, ksize=3)).mean(axis=1)

        def pick_peaks(profile, start_norm, span_norm, total_len):
            if total_len < 10:
                return []
            thr = float(np.percentile(profile, 78))
            peaks = []
            min_gap = max(12, int(total_len * 0.09))
            idxs = np.argsort(profile)[::-1]
            for idx in idxs:
                if profile[idx] < thr:
                    break
                if all(abs(idx - p) >= min_gap for p in peaks):
                    peaks.append(int(idx))
                if len(peaks) >= 6:
                    break
            peaks.sort()
            return [start_norm + (p / total_len) * span_norm for p in peaks]

        v_peaks = pick_peaks(sx, bx0, bx1 - bx0, roi.shape[1])
        h_peaks = pick_peaks(sy, by0, by1 - by0, roi.shape[0])
        v_edges = sorted({round(bx0, 4), round(bx1, 4), *(round(p, 4) for p in v_peaks)})
        h_edges = sorted({round(by0, 4), round(by1, 4), *(round(p, 4) for p in h_peaks)})

    return {
        "w": w,
        "h": h,
        "bbox": (round(bx0, 4), round(by0, 4), round(bx1, 4), round(by1, 4)),
        "v_edges": v_edges,
        "h_edges": h_edges,
    }


def compute_fit_rect(orig_w: int, orig_h: int) -> dict:
    px, py, pw, ph = PRINT_ZONE
    scale = min(pw / max(1, orig_w), ph / max(1, orig_h))
    fw = round(orig_w * scale, 2)
    fh = round(orig_h * scale, 2)
    fx = round(px + (pw - fw) / 2.0, 2)
    fy = round(py + (ph - fh) / 2.0, 2)
    return {"x": fx, "y": fy, "w": fw, "h": fh}


def norm_to_mm(nx: float, ny: float, fit: dict) -> tuple[float, float]:
    return (
        round(fit["x"] + nx * fit["w"], 2),
        round(fit["y"] + ny * fit["h"], 2),
    )


# ---------------------------------------------------------------------------
# 4. CLASSIFICAÇÃO DE PRINTS & GERAÇÃO INTELIGENTE DE COTAS E PRANCHAS
# ---------------------------------------------------------------------------

def infer_print_room(
    filename: str,
    fallback_keys: list[str],
    room_labels: dict[str, str] | None = None,
    ambiente_override: str | None = None,
) -> tuple[str, bool, str]:
    """
    Retorna (room_key, is_floor_plan, tipo_vista).
    """
    low = norm_text(filename)
    is_first_plan = bool(re.search(r"(?:^|[\s\-_])00(?:\.|$)", low))
    is_room_plan = bool(re.search(r"\(0\)", low) or any(t in low for t in ("planta", "baixa", "topo", "layout")))

    if is_first_plan and "sala" in low:
        return "planta_geral", True, "planta_geral"

    clean_stem = _clean_print_stem(filename)
    if ambiente_override:
        key = _match_key_in_candidates(ambiente_override, fallback_keys, room_labels) or canonical_room_key(ambiente_override)
    else:
        matched = _match_key_in_candidates(clean_stem, fallback_keys, room_labels)
        if matched:
            key = matched
        else:
            key = canonical_room_key(clean_stem)
        if (key == "ambiente" or _is_generic_print_name(filename)) and fallback_keys:
            key = fallback_keys[0]

    if is_room_plan:
        return key, True, "planta_ambiente"

    # Vistas internas / fechadas / perspectivas
    if any(t in low for t in ("intern", "abert", "gaveta")):
        return key, False, "vista_interna"
    if re.search(r"\(1\)|-01\.", low):
        return key, False, "perspectiva"
    return key, False, "vista_fechada"


def _print_matches_allowed_rooms(
    filename: str,
    allowed_keys: set[str],
    all_keys: list[str],
    room_labels: dict[str, str] | None = None,
) -> tuple[bool, bool]:
    """Retorna (matched_allowed, matched_other_known_room)."""
    if _is_generic_print_name(filename):
        return True, False
    rk, _, tv = infer_print_room(filename, [], room_labels=room_labels, ambiente_override=None)
    if tv == "planta_geral":
        return "planta_geral" in allowed_keys, "planta_geral" not in allowed_keys
    clean_stem = _clean_print_stem(filename)
    matched_allowed = _match_key_in_candidates(clean_stem, list(allowed_keys), room_labels)
    if matched_allowed:
        return True, False
    if rk in allowed_keys:
        return True, False
    # Verifica se parece com outro ambiente conhecido (ex.: "Lavanderia-01.png" quando filtro é "Cozinha")
    known_other = [k for k, _ in CANONICAL_ALIASES] + [k for k in all_keys if k not in allowed_keys]
    if _match_key_in_candidates(clean_stem, known_other, room_labels):
        return False, True
    if rk != "ambiente" and any(k == rk for k, _ in CANONICAL_ALIASES):
        return False, True
    return False, False


def est_label_box(x1: float, y1: float, x2: float, y2: float, texto: str, font_mm: float = 3.5) -> tuple[float, float, float, float]:
    lw = max(7.5, len(texto) * (font_mm * 0.62) + 2.2)
    lh = font_mm + 1.4
    cx = 0.5 * (x1 + x2)
    cy = 0.5 * (y1 + y2)
    length = math.hypot(x2 - x1, y2 - y1)
    dx, dy = x2 - x1, y2 - y1
    horiz = abs(dx) >= abs(dy)
    if length < lw + 3.0 and length > 0.1:
        nx, ny = -dy / length, dx / length
        cx += nx * 3.4
        cy += ny * 3.4
    if not horiz:
        lw, lh = lh, lw
    return (cx - lw / 2, cy - lh / 2, cx + lw / 2, cy + lh / 2)


def rects_overlap(r1, r2, pad: float = 1.4) -> bool:
    return not (
        r1[2] + pad <= r2[0]
        or r1[0] - pad >= r2[2]
        or r1[3] + pad <= r2[1]
        or r1[1] - pad >= r2[3]
    )


def place_cota_smart(
    cotas_out: list,
    occupied: list,
    uid: str,
    x1: float,
    y1: float,
    x2: float,
    y2: float,
    texto: str,
    horizontal: bool = True,
):
    texto = fmt_medida_str(texto)
    # Garantir limites seguros dentro da área de desenho
    min_x, max_x = 7.0, 290.0
    min_y, max_y = 4.2, 171.2

    offsets = [0.0, -5.8, 5.8, -11.5, 11.5, -17.2, 17.2, -23.0, 23.0]
    chosen = (x1, y1, x2, y2)
    for off in offsets:
        if horizontal:
            ny1 = max(min_y, min(max_y, y1 + off))
            ny2 = ny1
            nx1 = max(min_x, min(max_x - 3.5, x1))
            nx2 = max(nx1 + 3.0, min(max_x, x2))
        else:
            nx1 = max(min_x, min(max_x, x1 + off))
            nx2 = nx1
            ny1 = max(min_y, min(max_y - 3.5, y1))
            ny2 = max(ny1 + 3.0, min(max_y, y2))

        r = est_label_box(nx1, ny1, nx2, ny2, texto)
        if not any(rects_overlap(r, occ) for occ in occupied):
            chosen = (nx1, ny1, nx2, ny2)
            occupied.append(r)
            break
    else:
        occupied.append(est_label_box(*chosen, texto))

    cotas_out.append({
        "id": uid,
        "x1": round(chosen[0], 2),
        "y1": round(chosen[1], 2),
        "x2": round(chosen[2], 2),
        "y2": round(chosen[3], 2),
        "texto": texto,
        "fontSize": 3.5,
        "cor": "#E53935",
        "tickSize": 1.3,
    })


def place_callout_smart(
    chamadas_out: list,
    occupied: list,
    uid: str,
    bx: float,
    by: float,
    tx: float,
    ty: float,
    texto: str,
):
    font_mm = 3.1
    lines = re.findall(r".{1,24}(?:\s+|$)", texto.strip())
    lines = [ln.strip() for ln in lines if ln.strip()] or [texto]
    bw = round(min(54.0, max(24.0, max(len(l) for l in lines) * 2.0 + 4.5)), 2)
    bh = round(max(7.2, len(lines) * 4.0 + 2.6), 2)

    shifts = [(0, 0), (0, -9), (0, 9), (26, 0), (-26, 0), (0, -18), (0, 18)]
    cx, cy = bx, by
    for sx, sy in shifts:
        cand_x = max(7.0, min(290.0 - bw, bx + sx - bw / 2))
        cand_y = max(4.0, min(172.0 - bh, by + sy - bh / 2))
        rect = (cand_x, cand_y, cand_x + bw, cand_y + bh)
        if not any(rects_overlap(rect, occ, pad=1.8) for occ in occupied):
            cx, cy = cand_x, cand_y
            occupied.append(rect)
            break
    else:
        cx = max(7.0, min(290.0 - bw, bx - bw / 2))
        cy = max(4.0, min(172.0 - bh, by - bh / 2))
        occupied.append((cx, cy, cx + bw, cy + bh))

    chamadas_out.append({
        "id": uid,
        "boxX": round(cx, 2),
        "boxY": round(cy, 2),
        "boxW": bw,
        "boxH": bh,
        "targetX": round(max(7.0, min(290.0, tx)), 2),
        "targetY": round(max(4.0, min(171.5, ty)), 2),
        "texto": texto,
        "fontSize": font_mm,
        "cor": "#E53935",
    })


def build_cotas_from_geom(
    room_key: str,
    tipo_vista: str,
    resumo_sav: dict,
    geom: dict,
    fit: dict,
    obs_text: str,
    prancha_idx: int,
    id_prefix: str = "",
) -> tuple[list, list]:
    """
    Gera cotas e chamadas ancoradas nas arestas detectadas da imagem (`geom`)
    com valores reais extraídos do `.sav` e sem sobreposição.
    """
    bx0, by0, bx1, by1 = geom["bbox"]
    left_mm, top_mm = norm_to_mm(bx0, by0, fit)
    right_mm, bot_mm = norm_to_mm(bx1, by1, fit)
    cx_mm = 0.5 * (left_mm + right_mm)
    cy_mm = 0.5 * (top_mm + bot_mm)

    cotas_out = []
    chamadas_out = []
    occupied = []

    res = resumo_sav.get("resumo", {})
    r_info = res.get(room_key, {})
    tag = f"p{id_prefix}_{prancha_idx}" if id_prefix else f"p{prancha_idx}"

    # --- CASO 1: PLANTA BAIXA GERAL ou PLANTA BAIXA POR AMBIENTE ---
    # Regra estrita: cotas limpas (SOMENTE números, sem a palavra "Profundidade")
    if tipo_vista in ("planta_geral", "planta_ambiente"):
        if tipo_vista == "planta_geral":
            # Cotas horizontais de blocos principais ao longo da aresta superior do desenho
            blocos = []
            for k in resumo_sav.get("areas_ordem", []):
                ri = res.get(k, {})
                w_val = ri.get("total_largura", "")
                if w_val and w_val != "0":
                    blocos.append((k, w_val))
            blocos = blocos[:4] if blocos else [("geral", "5620")]
            n_b = len(blocos)
            span_w = max(40.0, right_mm - left_mm)
            slot = (span_w - 6.0 * (n_b - 1)) / max(1, n_b)
            y_bar = max(7.0, top_mm - 5.5)
            for idx, (_, val_str) in enumerate(blocos):
                sx1 = left_mm + idx * (slot + 6.0)
                sx2 = sx1 + max(18.0, slot)
                place_cota_smart(
                    cotas_out, occupied,
                    f"{tag}_cota_{len(cotas_out)+1}",
                    sx1, y_bar, sx2, y_bar, val_str, horizontal=True
                )

            # Cotas limpas inferiores das profundidades dos blocos (só número!)
            profs = []
            for k in resumo_sav.get("areas_ordem", []):
                p = res.get(k, {}).get("profundidade_principal", "")
                if p and p not in profs and 300 <= float(p.replace(",", ".")) <= 750:
                    profs.append(p)
            profs = profs[:3]
            if profs:
                y_bot = min(166.0, bot_mm + 6.5)
                step = span_w / (len(profs) + 1)
                for idx, pval in enumerate(profs):
                    px_c = left_mm + step * (idx + 1)
                    place_cota_smart(
                        cotas_out, occupied,
                        f"{tag}_cota_{len(cotas_out)+1}",
                        px_c - 10.0, y_bot, px_c + 10.0, y_bot, pval, horizontal=True
                    )
            return cotas_out, chamadas_out

        # Planta baixa de ambiente individual: APENAS cotas limpas nas arestas da planta
        mods = r_info.get("modulos", [])
        larguras = []
        profs = []
        seen_w = set()
        for m in sorted(mods, key=lambda it: it["w"], reverse=True):
            if m["w"] >= 350 and m["w_txt"] not in seen_w:
                seen_w.add(m["w_txt"])
                larguras.append(m["w_txt"])
            if 280 <= m["d"] <= 750 and m["d_txt"] not in profs:
                profs.append(m["d_txt"])

        larguras = larguras[:3] or ([r_info.get("total_largura")] if r_info.get("total_largura") else ["1200"])
        profs = profs[:2]

        v_edges_mm = [fit["x"] + ve * fit["w"] for ve in geom["v_edges"]]
        y_top = max(7.0, top_mm - 5.5)
        if len(v_edges_mm) >= len(larguras) + 1:
            for idx, val_str in enumerate(larguras):
                place_cota_smart(
                    cotas_out, occupied,
                    f"{tag}_cota_{len(cotas_out)+1}",
                    v_edges_mm[idx], y_top, v_edges_mm[idx + 1], y_top,
                    val_str, horizontal=True,
                )
        else:
            slot = max(25.0, (right_mm - left_mm) / max(1, len(larguras)))
            for idx, val_str in enumerate(larguras):
                sx1 = left_mm + idx * slot
                place_cota_smart(
                    cotas_out, occupied,
                    f"{tag}_cota_{len(cotas_out)+1}",
                    sx1, y_top, sx1 + slot - 3.0, y_top,
                    val_str, horizontal=True,
                )

        # Profundidades como cotas verticais limpas (só o número!) próximas à lateral do móvel
        x_side = min(286.0, right_mm + 5.5) if right_mm < 275.0 else max(8.5, left_mm - 5.5)
        for idx, pval in enumerate(profs):
            sy1 = top_mm + 8.0 + idx * 32.0
            sy2 = min(bot_mm - 4.0, sy1 + 22.0)
            if sy2 <= sy1 + 6.0:
                sy2 = sy1 + 16.0
            place_cota_smart(
                cotas_out, occupied,
                f"{tag}_cota_{len(cotas_out)+1}",
                x_side, sy1, x_side, sy2, pval, horizontal=False
            )
        return cotas_out, chamadas_out

    # --- CASO 2: VISTA DE PAINEL (SEPARADA AUTOMATICAMENTE) ---
    if tipo_vista == "vista_painel":
        paineis = sorted(r_info.get("paineis", []), key=lambda m: (m["x"], m["y"]))
        placas = [p for p in paineis if p.get("painel_w", p["w"]) >= 200][:5]
        v_edges_mm = [fit["x"] + ve * fit["w"] for ve in geom["v_edges"]]
        y_top = max(7.0, top_mm - 5.5)

        if placas:
            n_p = len(placas)
            span_w = max(40.0, right_mm - left_mm)
            for idx, p in enumerate(placas):
                if len(v_edges_mm) > idx + 1:
                    sx1, sx2 = v_edges_mm[idx], v_edges_mm[idx + 1]
                else:
                    slot = span_w / n_p
                    sx1 = left_mm + idx * slot
                    sx2 = sx1 + slot - 2.0
                place_cota_smart(
                    cotas_out, occupied,
                    f"{tag}_cota_{len(cotas_out)+1}",
                    sx1, y_top, sx2, y_top, p["w_txt"], horizontal=True
                )

        # Altura total do painel na borda direita
        h_max = max((p.get("painel_h", p["h"]) for p in paineis), default=2700.0)
        x_side = min(286.0, right_mm + 5.5)
        place_cota_smart(
            cotas_out, occupied,
            f"{tag}_cota_{len(cotas_out)+1}",
            x_side, top_mm, x_side, bot_mm, fmt_medida(h_max), horizontal=False
        )

        # Chamada técnica de friso / ripado
        tiras = r_info.get("tiras_friso", [])
        n_frisos = len(tiras)
        if "ripad" in norm_text(obs_text):
            txt_friso = "Detalhe ripado 30mm / friso 15mm"
        elif n_frisos >= 2:
            txt_friso = f"Friso encaixe ({n_frisos}x, 15mm)"
        else:
            txt_friso = "Painel sistema encaixe friso 15mm"
        place_callout_smart(
            chamadas_out, occupied,
            f"{tag}_cham_{len(chamadas_out)+1}",
            cx_mm, max(16.0, top_mm + 16.0), cx_mm, top_mm + 26.0, txt_friso
        )
        return cotas_out, chamadas_out

    # --- CASO 3: VISTAS DE MÓVEL / INTERNA / FECHADA / PERSPECTIVA ---
    mods = r_info.get("moveis", []) or r_info.get("modulos", [])
    larg_mods = []
    seen_vals = set()
    for m in sorted(mods, key=lambda it: (it["x"], it["y"])):
        if m["w"] >= 220 and m["w_txt"] not in seen_vals:
            seen_vals.add(m["w_txt"])
            larg_mods.append(m)
        if len(larg_mods) >= 4:
            break

    v_edges_mm = [fit["x"] + ve * fit["w"] for ve in geom["v_edges"]]
    y_bot = min(166.0, bot_mm + 6.0)
    y_top = max(7.0, top_mm - 5.5)

    # Distribuir medidas horizontais pelas arestas detectadas
    for idx, m in enumerate(larg_mods):
        y_target = y_top if idx % 2 == 0 else y_bot
        if len(v_edges_mm) > idx + 1:
            sx1, sx2 = v_edges_mm[idx], v_edges_mm[idx + 1]
        else:
            slot = max(25.0, (right_mm - left_mm) / max(1, len(larg_mods)))
            sx1 = left_mm + idx * slot
            sx2 = sx1 + slot - 2.0
        place_cota_smart(
            cotas_out, occupied,
            f"{tag}_cota_{len(cotas_out)+1}",
            sx1, y_target, sx2, y_target, m["w_txt"], horizontal=True
        )

    # Alturas principais (altura máxima + módulo suspenso/inferior + rodapé)
    alt_vals = []
    for m in sorted(mods, key=lambda it: it["h"], reverse=True):
        if m["h"] >= 250 and m["h_txt"] not in alt_vals:
            alt_vals.append(m["h_txt"])
        if len(alt_vals) >= 2:
            break
    if not alt_vals:
        alt_vals = [r_info.get("total_altura") or "2700"]

    x_right = min(286.0, right_mm + 5.5)
    x_left = max(8.5, left_mm - 5.5)
    place_cota_smart(
        cotas_out, occupied,
        f"{tag}_cota_{len(cotas_out)+1}",
        x_right, top_mm, x_right, bot_mm, alt_vals[0], horizontal=False
    )
    if len(alt_vals) > 1:
        place_cota_smart(
            cotas_out, occupied,
            f"{tag}_cota_{len(cotas_out)+1}",
            x_left, top_mm + (bot_mm - top_mm) * 0.25, x_left, bot_mm - 8.0, alt_vals[1], horizontal=False
        )

    # Espessura (15 / 18 / 30) ou rodapé quando presente no módulo/contrato
    if 30 in r_info.get("espessuras", []) or "30mm" in norm_text(obs_text):
        place_cota_smart(
            cotas_out, occupied,
            f"{tag}_cota_{len(cotas_out)+1}",
            x_left, top_mm + 12.0, x_left, top_mm + 16.0, "30", horizontal=False
        )
    elif r_info.get("rodapes"):
        rod = str(r_info["rodapes"][0])
        place_cota_smart(
            cotas_out, occupied,
            f"{tag}_cota_{len(cotas_out)+1}",
            x_right - 12.0, max(top_mm + 10.0, bot_mm - 12.0), x_right - 12.0, bot_mm, rod, horizontal=False
        )

    # Chamadas técnicas baseadas no contrato + .sav
    prof = r_info.get("profundidade_principal", "")
    obs_low = norm_text(obs_text)
    if prof:
        place_callout_smart(
            chamadas_out, occupied,
            f"{tag}_cham_{len(chamadas_out)+1}",
            left_mm + 25.0, min(164.0, bot_mm + 8.0), cx_mm - 12.0, cy_mm + 12.0,
            f"Profundidade {prof}"
        )
    if "led" in obs_low:
        place_callout_smart(
            chamadas_out, occupied,
            f"{tag}_cham_{len(chamadas_out)+1}",
            right_mm - 26.0, max(14.0, top_mm + 10.0), cx_mm + 15.0, top_mm + 24.0,
            "LED 3000K (prever fonte)"
        )
    if "30mm" in obs_low or "engross" in obs_low:
        place_callout_smart(
            chamadas_out, occupied,
            f"{tag}_cham_{len(chamadas_out)+1}",
            left_mm + 26.0, max(16.0, top_mm + 14.0), cx_mm - 18.0, top_mm + 28.0,
            "Prateleira engrossada 30mm"
        )

    return cotas_out, chamadas_out


# ---------------------------------------------------------------------------
# 5. MONTAGEM DO projeto.json
# ---------------------------------------------------------------------------

def _resolve_obs_text(room_key: str, ambiente_label: str, tipo_vista: str, contrato_info: dict) -> str:
    if tipo_vista == "planta_geral":
        return contrato_info["condicoes_gerais"]
    amb_obs = contrato_info.get("ambientes_obs") or {}
    if room_key in amb_obs:
        obs_text = amb_obs[room_key]
    else:
        matched_key = _match_key_in_candidates(ambiente_label, list(amb_obs.keys()))
        obs_text = amb_obs.get(
            matched_key,
            f"OBS: {ambiente_label} 100% MDF — conforme especificações do contrato.",
        )
    if not obs_text.upper().startswith("OBS:"):
        obs_text = "OBS: " + obs_text
    return obs_text


def gerar_projeto(
    pasta_cliente: Path,
    sav_arg: str | list[str] | None = None,
    contrato_arg: str | None = None,
    prints_arg: str | None = None,
    logo_arg: str | None = None,
    saida_arg: str | None = None,
    orcamento_itens: list[dict] | None = None,
    cliente_override: str | None = None,
    salvar_em_disco: bool = True,
    retornar_projeto: bool = False,
    ambiente_filtro: str | None = None,
    apenas_prints_dos_ambientes: bool = False,
):
    pasta_cliente = pasta_cliente.resolve()
    contrato_path = localizar_contrato(pasta_cliente, contrato_arg)
    contrato_info = extrair_contrato(contrato_path, pasta_cliente)

    if cliente_override and str(cliente_override).strip():
        contrato_info["cliente"] = str(cliente_override).strip()
        if not contrato_path:
            contrato_info["condicoes_gerais"] = f"OBS: Projeto 100% MDF — {contrato_info['cliente']}."

    if orcamento_itens:
        for item in orcamento_itens:
            raw_env = str(item.get("ambiente") or item.get("titulo") or "").strip()
            desc = re.sub(r"\s+", " ", str(item.get("descricao") or "")).strip()
            if not raw_env or not desc:
                continue
            key = canonical_room_key(raw_env)
            low_d = desc.lower()
            if low_d.startswith("obs:"):
                obs_entry = desc
            elif "100% mdf" in low_d:
                obs_entry = f"OBS: {desc}"
            else:
                obs_entry = f"OBS: {raw_env} 100% MDF: {desc}"
            if key in contrato_info["ambientes_obs"]:
                if obs_entry not in contrato_info["ambientes_obs"][key]:
                    contrato_info["ambientes_obs"][key] = f"{contrato_info['ambientes_obs'][key]} | {obs_entry}"
            else:
                contrato_info["ambientes_obs"][key] = obs_entry

    # Resolver 1 ou vários arquivos .sav/.promob
    sav_avisos: list[str] = []
    sav_entries: list[tuple[Path, str]] = []
    if isinstance(sav_arg, (list, tuple)):
        sav_list_clean = [str(x).strip() for x in sav_arg if str(x or "").strip()]
        if not sav_list_clean:
            p0, e0 = localizar_sav(pasta_cliente, None)
            if p0 and e0:
                sav_entries.append((p0, e0))
        else:
            seen_savs = set()
            erros_sav = []
            for sp in sav_list_clean:
                try:
                    p_res, e_res = localizar_sav(pasta_cliente, sp)
                    if p_res and e_res:
                        k_res = str(p_res).lower()
                        if k_res not in seen_savs:
                            seen_savs.add(k_res)
                            sav_entries.append((p_res, e_res))
                except Exception as exc:
                    erros_sav.append(f'"{Path(sp).name}": {exc}')
            if not sav_entries and erros_sav:
                raise ValueError("Nenhum arquivo do Promob pôde ser lido. " + " | ".join(erros_sav))
            sav_avisos.extend(erros_sav)
    else:
        sav_path_single, sav_entry_single = localizar_sav(pasta_cliente, sav_arg)
        if sav_path_single and sav_entry_single:
            sav_entries.append((sav_path_single, sav_entry_single))

    ambiente_filtro_clean = str(ambiente_filtro or "").strip() or None
    sav_info, extracao_avisos = extrair_multiplos_sav(sav_entries, default_ambiente=ambiente_filtro_clean)
    sav_avisos.extend(extracao_avisos)

    room_labels: dict[str, str] = dict(sav_info.get("room_labels") or {})
    areas_ordem: list[str] = list(sav_info.get("areas_ordem") or [])

    # Filtro opcional de ambiente / prints
    allowed_keys: set[str] | None = None
    filtro_key: str | None = None
    if ambiente_filtro_clean:
        filtro_key = (
            _match_key_in_candidates(ambiente_filtro_clean, areas_ordem, room_labels)
            or canonical_room_key(ambiente_filtro_clean)
        )
        room_labels[filtro_key] = _format_room_label(filtro_key, ambiente_filtro_clean)
        allowed_keys = {filtro_key}
    elif apenas_prints_dos_ambientes and areas_ordem:
        allowed_keys = set(areas_ordem)

    prints_dir, print_files = localizar_prints(pasta_cliente, prints_arg)
    if allowed_keys is not None and print_files:
        filtrados = []
        matched_other_count = 0
        for img_path in print_files:
            m_ok, m_other = _print_matches_allowed_rooms(img_path.name, allowed_keys, areas_ordem, room_labels)
            if m_ok:
                filtrados.append(img_path)
            elif m_other:
                matched_other_count += 1
        # Se o usuário enviou prints com nomes livres apenas para um único ambiente (nenhum parecia ser de outro cômodo)
        if not filtrados and filtro_key and matched_other_count == 0:
            print_files = list(print_files)
        else:
            if not filtrados and print_files:
                sav_avisos.append("Nenhum print da pasta correspondeu aos nomes do(s) ambiente(s) selecionado(s); gerando prancha(s) em branco com as medidas.")
            print_files = filtrados

    fallback_keys = [filtro_key] if filtro_key else areas_ordem

    # Logo (opcional, neutra se não fornecida)
    logo_src = ""
    if logo_arg and Path(logo_arg).exists():
        lp = Path(logo_arg)
        try:
            rel_logo = os.path.relpath(lp, pasta_cliente)
            if not rel_logo.startswith(".."):
                logo_src = rel_logo.replace("\\", "/")
            else:
                raw_b64 = base64.b64encode(lp.read_bytes()).decode("ascii")
                ext = lp.suffix.lower().lstrip(".") or "png"
                logo_src = f"data:image/{ext};base64,{raw_b64}"
        except ValueError:
            raw_b64 = base64.b64encode(lp.read_bytes()).decode("ascii")
            logo_src = f"data:image/png;base64,{raw_b64}"

    batch_tag = uuid.uuid4().hex[:6]
    pranchas = []
    split_done_rooms = set()

    if print_files:
        for img_path in print_files:
            room_key, is_floor, tipo_vista = infer_print_room(
                img_path.name,
                fallback_keys,
                room_labels=room_labels,
                ambiente_override=ambiente_filtro_clean,
            )
            ambiente_label = room_labels.get(room_key) or _format_room_label(room_key, room_key)
            obs_text = _resolve_obs_text(room_key, ambiente_label, tipo_vista, contrato_info)

            geom = detectar_contorno_e_arestas(img_path)
            fit = compute_fit_rect(geom["w"], geom["h"])

            try:
                rel_src = os.path.relpath(img_path, pasta_cliente).replace("\\", "/")
            except ValueError:
                rel_src = str(img_path)

            r_res = sav_info.get("resumo", {}).get(room_key, {})

            # Separação automática de prancha cheia (painel de fundo + móvel complexo)
            should_split = (
                not is_floor
                and tipo_vista in ("vista_fechada", "perspectiva")
                and room_key not in split_done_rooms
                and r_res.get("tem_painel_complexo", False)
                and r_res.get("tem_movel_complexo", False)
                and (len(r_res.get("paineis", [])) + len(r_res.get("moveis", [])) > 8)
            )

            if should_split:
                split_done_rooms.add(room_key)
                for suffix, sub_tipo in [("Painel", "vista_painel"), ("Móvel / Nichos", "vista_movel")]:
                    p_num = len(pranchas) + 1
                    cotas, chamadas = build_cotas_from_geom(
                        room_key, sub_tipo, sav_info, geom, fit, obs_text, p_num, id_prefix=batch_tag
                    )
                    pranchas.append({
                        "id": f"prancha_{batch_tag}_{p_num:03d}",
                        "titulo": f"{ambiente_label} — {suffix}",
                        "ambiente": ambiente_label,
                        "areaPromob": room_key,
                        "tipoVista": sub_tipo,
                        "selecionada": True,
                        "fundo": {
                            "src": rel_src,
                            "nome": img_path.name,
                            "origW": geom["w"],
                            "origH": geom["h"],
                            "fit": fit,
                        },
                        "carimbo": {
                            "cliente": contrato_info["cliente"],
                            "ambiente": f"{ambiente_label} ({suffix})",
                            "obs": obs_text,
                        },
                        "overlays": [],
                        "cotas": cotas,
                        "chamadas": chamadas,
                    })
            else:
                p_num = len(pranchas) + 1
                cotas, chamadas = build_cotas_from_geom(
                    room_key, tipo_vista, sav_info, geom, fit, obs_text, p_num, id_prefix=batch_tag
                )
                sub_titulo = (
                    "Planta Baixa" if tipo_vista == "planta_ambiente"
                    else ("Planta Geral" if tipo_vista == "planta_geral" else "Detalhamento")
                )
                pranchas.append({
                    "id": f"prancha_{batch_tag}_{p_num:03d}",
                    "titulo": f"{ambiente_label} — {sub_titulo}" if tipo_vista != "planta_geral" else "Planta Geral",
                    "ambiente": ambiente_label,
                    "areaPromob": room_key,
                    "tipoVista": tipo_vista,
                    "selecionada": True,
                    "fundo": {
                        "src": rel_src,
                        "nome": img_path.name,
                        "origW": geom["w"],
                        "origH": geom["h"],
                        "fit": fit,
                    },
                    "carimbo": {
                        "cliente": contrato_info["cliente"],
                        "ambiente": ambiente_label,
                        "obs": obs_text,
                    },
                    "overlays": [],
                    "cotas": cotas,
                    "chamadas": chamadas,
                })
    else:
        # Sem prints: gerar 1 prancha em branco por ambiente contendo as medidas reais extraídas do .sav/.promob
        rooms_to_emit = [filtro_key] if filtro_key else areas_ordem
        rooms_with_data = [rk for rk in rooms_to_emit if sav_info.get("resumo", {}).get(rk, {}).get("modulos")]
        if not rooms_with_data:
            if retornar_projeto:
                raise ValueError(
                    "Nenhum print (.png/.jpg) nem módulo de marcenaria/MDF encontrado para o(s) ambiente(s) informado(s)."
                )
        default_fit = {
            "x": PRINT_ZONE[0],
            "y": PRINT_ZONE[1],
            "w": PRINT_ZONE[2],
            "h": PRINT_ZONE[3],
        }
        default_geom = {
            "w": 1920,
            "h": 1080,
            "bbox": (0.12, 0.12, 0.88, 0.84),
            "v_edges": [0.12, 0.50, 0.88],
            "h_edges": [0.12, 0.50, 0.84],
        }
        for room_key in rooms_with_data:
            ambiente_label = room_labels.get(room_key) or _format_room_label(room_key, room_key)
            obs_text = _resolve_obs_text(room_key, ambiente_label, "vista_fechada", contrato_info)
            p_num = len(pranchas) + 1
            cotas, chamadas = build_cotas_from_geom(
                room_key, "vista_fechada", sav_info, default_geom, default_fit, obs_text, p_num, id_prefix=batch_tag
            )
            pranchas.append({
                "id": f"prancha_{batch_tag}_{p_num:03d}",
                "titulo": f"{ambiente_label} — Detalhamento",
                "ambiente": ambiente_label,
                "areaPromob": room_key,
                "tipoVista": "vista_fechada",
                "selecionada": True,
                "fundo": {
                    "src": "",
                    "nome": "",
                    "origW": 0,
                    "origH": 0,
                    "fit": dict(default_fit),
                },
                "carimbo": {
                    "cliente": contrato_info["cliente"],
                    "ambiente": ambiente_label,
                    "obs": obs_text,
                },
                "overlays": [],
                "cotas": cotas,
                "chamadas": chamadas,
            })

    savs_usados = [str(p) for p, _ in sav_entries]
    projeto = {
        "schemaVersion": "1.0",
        "app": "Editor de Detalhamento",
        "pastaProjeto": str(pasta_cliente),
        "cliente": contrato_info["cliente"],
        "logo": {
            "src": logo_src,
            "bgColor": "#545454",
        },
        "fontes": {
            "sav": savs_usados[0] if savs_usados else "",
            "savs": savs_usados,
            "contrato": str(contrato_path) if contrato_path else "",
            "pastaPrints": str(prints_dir),
        },
        "pranchas": pranchas,
    }

    saida_path = Path(saida_arg) if saida_arg else (pasta_cliente / "projeto.json")
    if salvar_em_disco:
        saida_path.write_text(json.dumps(projeto, ensure_ascii=False, indent=2), encoding="utf-8")

    resumo = {
        "pranchasGeradas": len(pranchas),
        "savUsado": savs_usados[0] if savs_usados else "",
        "savsUsados": savs_usados,
        "pastaPrints": str(prints_dir),
        "totalImagens": len(print_files),
        "areasSav": areas_ordem,
        "splitRooms": sorted(split_done_rooms),
        "ambienteFiltro": ambiente_filtro_clean or "",
        "avisos": sav_avisos,
    }

    if not retornar_projeto:
        print(f"Cliente (Contrato): {projeto['cliente']}")
        print(f"Contrato usado:     {contrato_path}")
        print(f"SAV Promob usado:   {savs_usados}")
        print(f"Pasta de prints:    {prints_dir} ({len(print_files)} imagens)")
        print(f"Pranchas geradas:   {len(pranchas)} (separadas por painel+movel: {sorted(split_done_rooms)})")
        if sav_avisos:
            print(f"Avisos:             {sav_avisos}")
        print(f"Projeto salvo em:   {saida_path}")
        return saida_path
    return projeto, resumo


def main():
    parser = argparse.ArgumentParser(description="Gera projeto.json para o Editor de Detalhamento")
    parser.add_argument("pasta_cliente", help="Pasta raiz do projeto do cliente")
    parser.add_argument("--sav", help="Caminho explícito do .sav/.promob", default=None)
    parser.add_argument("--contrato", help="Caminho explícito do Contrato (.pdf/.docx)", default=None)
    parser.add_argument("--prints", help="Pasta explícita com os prints (.png/.jpg)", default=None)
    parser.add_argument("--logo", help="Arquivo PNG da logo do carimbo", default=None)
    parser.add_argument("--saida", help="Caminho do projeto.json de saída", default=None)
    parser.add_argument("--abrir", action="store_true", help="Abre no Editor de Detalhamento após gerar")
    args = parser.parse_args()

    saida = gerar_projeto(
        Path(args.pasta_cliente),
        sav_arg=args.sav,
        contrato_arg=args.contrato,
        prints_arg=args.prints,
        logo_arg=args.logo,
        saida_arg=args.saida,
    )

    if args.abrir:
        srv = Path(__file__).parent / "servidor_editor.py"
        if srv.exists():
            subprocess.Popen([sys.executable, str(srv), "--projeto", str(saida), "--open"])


if __name__ == "__main__":
    main()
