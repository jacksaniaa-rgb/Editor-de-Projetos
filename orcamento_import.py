#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
orcamento_import.py — Importa orçamentos existentes (.xlsx, .docx ou .pdf)
para o formato interno da aba Orçamento do StudioPlano.
Usa apenas bibliotecas já instaladas no projeto (openpyxl, python-docx, pymupdf).
"""

from __future__ import annotations

import io
import re
from pathlib import Path
from typing import Any

import openpyxl
import pymupdf
from docx import Document

_RE_BRL = re.compile(r"(?:R\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{2})|\d+,\d{2})")
_RE_BRL_LOOSE = re.compile(r"R\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)", re.I)
_RE_DATA = re.compile(r"(\d{1,2}\s*/+\s*\d{1,2}\s*/+\s*\d{2,4})")
_RE_VALIDADE = re.compile(r"v[aá]lid[oa]\s+por\s+(\d{1,3})\s+dias?", re.I)
_RE_CLIENTE = re.compile(r"\bCLIENTES?\s*:\s*([^\n\r|;]+)", re.I)

_STOP_KEYWORDS = (
    "total",
    "subtotal",
    "valor final",
    "valor do produto",
    "condições gerais",
    "condicoes gerais",
    "condições de pagamento",
    "condicoes de pagamento",
    "prazo de entrega",
    "dados da conta",
    "assinatura",
)

_SKIP_HEADERS = (
    "ambiente",
    "ambientes",
    "descrição",
    "descricao",
    "item",
    "quant",
    "qtd",
    "valor",
    "total",
)


def _norm_ws(s: str) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip()


def _parse_valor_br(val: Any) -> float | None:
    if val is None:
        return None
    if isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        v = float(val)
        return round(v, 2) if v > 0 else None
    s = str(val).strip()
    if not s:
        return None
    # Ignora percentuais ou datas puras
    if "%" in s and "R$" not in s.upper():
        return None
    if re.fullmatch(r"\d{1,2}/\d{1,2}/\d{2,4}", s):
        return None
    # Remove R$ e espaços
    clean = re.sub(r"R\$\s*", "", s, flags=re.I).strip()
    if not clean:
        return None
    # Padrão brasileiro: 1.234,56 ou 1234,56
    if "," in clean and "." in clean:
        if clean.rfind(",") > clean.rfind("."):
            clean = clean.replace(".", "").replace(",", ".")
        else:
            clean = clean.replace(",", "")
    elif "," in clean:
        clean = clean.replace(",", ".")
    elif re.fullmatch(r"\d{1,3}(?:\.\d{3})+", clean):
        clean = clean.replace(".", "")
    # Se sobrar lixo não numérico, tenta extrair primeiro match monetário
    if not re.fullmatch(r"-?\d+(?:\.\d+)?", clean):
        m = _RE_BRL_LOOSE.search(s) or _RE_BRL.search(s)
        if not m:
            return None
        return _parse_valor_br(m.group(1))
    try:
        v = float(clean)
        if v <= 0 or v > 50_000_000:
            return None
        return round(v, 2)
    except ValueError:
        return None


def _is_stop_row(text: str) -> bool:
    low = _norm_ws(text).lower()
    if not low:
        return False
    if low in ("total", "total:", "sub-total", "subtotal", "obs", "obs:"):
        return True
    if low.startswith(("total ", "total:", "total geral", "valor final", "valor do produto", "condições gerais", "condicoes gerais")):
        return True
    if re.match(r"^obs\.?\s*:", low) and len(low) < 120:
        return True
    return False


def _is_header_row(cells_text: list[str]) -> bool:
    non_empty = [_norm_ws(c).lower().rstrip(":") for c in cells_text if _norm_ws(c)]
    if not non_empty:
        return False
    hits = sum(1 for c in non_empty if any(c == h or c.startswith(h) for h in _SKIP_HEADERS))
    return hits >= 2 and all(len(c) < 35 for c in non_empty)


def _split_ambiente_descricao(raw_text: str, fallback_idx: int = 1) -> tuple[str, str]:
    txt = _norm_ws(raw_text)
    if not txt:
        return (f"Ambiente {fallback_idx}", "")

    # Remove numeração inicial tipo "1 - " ou "01. "
    txt = re.sub(r"^\d{1,2}\s*[\-.)]\s*", "", txt).strip()

    # Padrão DF: "Sala 100% MDF: Painel ripado..." ou "WC Suíte Casal – Superior 100% MDF: ..."
    m = re.match(r"^([^:]{2,70}?)\s*(?:100%\s*MDF)?\s*:\s*(.*)$", txt, flags=re.I)
    if m:
        titulo = _norm_ws(re.sub(r"\b100%\s*MDF\b", "", m.group(1), flags=re.I)).strip(" -–:,;")
        desc = _norm_ws(m.group(2))
        if titulo and len(titulo) <= 65:
            return titulo, desc

    # Padrão "Sala 100% MDF - Painel..."
    m2 = re.match(r"^([^–\-]{2,50}?)\s+100%\s*MDF\s*[\-–]\s*(.+)$", txt, flags=re.I)
    if m2:
        return _norm_ws(m2.group(1)), _norm_ws(m2.group(2))

    # Sem ":" — usa frase inicial curta se for um título, senão nome genérico
    if len(txt) <= 45:
        return txt.strip(" -–:,;"), ""
    return f"Item {fallback_idx}", txt


def _normalizar_data(raw_date: str) -> str:
    s = re.sub(r"\s+", "", str(raw_date or ""))
    s = re.sub(r"/+", "/", s)
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{2,4})$", s)
    if not m:
        return ""
    d, mo, y = m.group(1).zfill(2), m.group(2).zfill(2), m.group(3)
    if len(y) == 2:
        y = "20" + y
    try:
        if 1 <= int(mo) <= 12 and 1 <= int(d) <= 31:
            return f"{d}/{mo}/{y}"
    except ValueError:
        pass
    return ""


def _extrair_metadados(full_text: str) -> tuple[str, str, int | None]:
    cliente = ""
    data_str = ""
    validade: int | None = None

    m_cli = _RE_CLIENTE.search(full_text)
    if m_cli:
        cli_cand = _norm_ws(m_cli.group(1))
        cli_cand = re.sub(r"\s*(?:CPF|CNPJ|ENDERE[ÇC]O|DATA)\b.*$", "", cli_cand, flags=re.I).strip(" -–:,;")
        if 2 <= len(cli_cand) <= 80:
            cliente = cli_cand

    for md in _RE_DATA.finditer(full_text):
        norm = _normalizar_data(md.group(1))
        if norm:
            data_str = norm
            break

    m_val = _RE_VALIDADE.search(full_text)
    if m_val:
        try:
            v = int(m_val.group(1))
            if 1 <= v <= 365:
                validade = v
        except ValueError:
            pass

    return cliente, data_str, validade


_NOISE_KEYWORDS = (
    "cnpj",
    "cpf",
    "cliente:",
    "rua ",
    "av.",
    "avenida ",
    "bairro",
    "telefone",
    "rondonópolis",
    "rondonopolis",
    "mato grosso",
    "dário fernandes",
    "dario fernandes",
    "móveis planejados",
    "moveis planejados",
    "válido por",
    "valido por",
    "orçamento válido",
    "orcamento valido",
    "dados da conta",
    "agência",
    "agencia",
    "pix",
    "e-mail",
    "email:",
    "cep:",
)


def _is_metadata_or_noise_line(text: str) -> bool:
    low = _norm_ws(text).lower()
    if not low:
        return True
    if any(k in low for k in _NOISE_KEYWORDS):
        return True
    if re.fullmatch(r"[\d\s./\-:]+", low):
        return True
    if re.fullmatch(r"\d{1,2}/\d{1,2}/\d{2,4}", low):
        return True
    if re.fullmatch(r"[\(\)\d\s\-+]{8,}", low):
        return True
    if low in ("banco", "data", "data:", "obs", "obs:", "observações", "observacoes", "assinatura"):
        return True
    if re.match(r"^(?:data|cliente|cpf|cnpj|rg|endereço|endereco|cidade|uf|cep|e-?mail|telefone|celular|validade|prazo|banco|agência|agencia|conta|pix|vendedor|pedido)\s*:", low):
        return True
    return False


def _is_blank_or_zero_price(val: Any) -> bool:
    if val is None:
        return True
    if isinstance(val, bool):
        return True
    if isinstance(val, (int, float)):
        return float(val) == 0.0
    s = _norm_ws(str(val)).lower()
    if not s:
        return True
    if s in ("-", "–", "—", "a cotar", "a definir", "sem valor", "pendente", "sob consulta", "r$", "r$ -", "r$ –"):
        return True
    s_num = re.sub(r"r\$\s*", "", s, flags=re.I).strip()
    if s_num in ("0", "0,0", "0,00", "0.0", "0.00"):
        return True
    return False


def _make_item(titulo: str, descricao: str, valor: float = 0.0, quantidade: int = 1) -> dict[str, Any]:
    val_num = round(max(0.0, float(valor or 0.0)), 2)
    return {
        "ambiente": titulo,
        "titulo": titulo,
        "descricao": descricao,
        "valor": val_num,
        "quantidade": max(1, int(quantidade or 1)),
        "aCotar": val_num <= 0,
    }


def _dedup_and_clean_itens(raw_itens: list[dict[str, Any]], allow_zero: bool = False) -> list[dict[str, Any]]:
    cleaned: list[dict[str, Any]] = []
    for it in raw_itens:
        val = it.get("valor")
        if allow_zero:
            val_f = 0.0 if val is None else float(val)
            if val_f < 0:
                continue
        else:
            if val is None or val <= 0:
                continue
            val_f = float(val)
        tit = _norm_ws(it.get("titulo") or it.get("ambiente") or "")
        desc = _norm_ws(it.get("descricao") or "")
        # Ignora linhas residuais de totais/rodapés/parcelas
        check = f"{tit} {desc}".strip()
        check_low = check.lower()
        if allow_zero and len(tit) + len(desc) < 4:
            continue
        if any(check_low.startswith(k) for k in _STOP_KEYWORDS):
            continue
        if tit.lower() in ("entrada", "entrega", "parcela", "sinal", "desconto", "ambientes", "ambiente", "total", "descrição", "descricao"):
            continue
        if allow_zero and _is_metadata_or_noise_line(tit) and (not desc or _is_metadata_or_noise_line(desc)):
            continue
        if allow_zero and _is_metadata_or_noise_line(check) and val_f <= 0:
            continue
        cleaned.append(_make_item(tit or f"Ambiente {len(cleaned) + 1}", desc, val_f, int(it.get("quantidade") or 1)))
    return cleaned


def _importar_xlsx(raw_bytes: bytes) -> dict[str, Any]:
    wb = openpyxl.load_workbook(io.BytesIO(raw_bytes), data_only=True)
    ws = wb.active
    avisos: list[str] = []
    all_lines: list[str] = []
    itens: list[dict[str, Any]] = []
    obs_itens: list[str] = []

    rows_data: list[list[Any]] = []
    for row in ws.iter_rows(values_only=True):
        vals = list(row)
        rows_data.append(vals)
        line_txt = " | ".join(_norm_ws(str(c)) for c in vals if c is not None and _norm_ws(str(c)))
        if line_txt:
            all_lines.append(line_txt)

    cliente, data_str, validade = _extrair_metadados("\n".join(all_lines[:20]) + "\n" + "\n".join(all_lines[-20:]))
    # Fallback para data de célula datetime do Excel
    if not data_str:
        for vals in rows_data[:12]:
            for c in vals:
                if hasattr(c, "strftime"):
                    data_str = c.strftime("%d/%m/%Y")
                    break
            if data_str:
                break

    in_obs = False
    passed_header = False

    for vals in rows_data:
        texts = [_norm_ws(str(c)) if c is not None and not hasattr(c, "strftime") else "" for c in vals]
        non_empty_texts = [t for t in texts if t]
        row_joined = " ".join(non_empty_texts)
        low_joined = row_joined.lower()

        if not row_joined:
            continue

        if _is_header_row(texts):
            passed_header = True
            continue

        if _is_stop_row(row_joined) or (non_empty_texts and _is_stop_row(non_empty_texts[0])):
            if "obs" in low_joined:
                in_obs = True
            elif passed_header or itens:
                in_obs = True
            continue

        if in_obs:
            # Coleta bullets de OBS
            clean_obs = re.sub(r"^[\-\u2022•*]+\s*", "", row_joined).strip()
            if clean_obs and not _RE_VALIDADE.search(clean_obs) and len(clean_obs) >= 4:
                if "cnpj" not in clean_obs.lower() and "banco" not in clean_obs.lower():
                    obs_itens.append(clean_obs)
            continue

        # Ignora cabeçalho antes dos itens (CNPJ, endereço, CLIENTE:, etc.)
        if any(k in low_joined for k in ("cnpj", "cliente:", "rua ", "av.", "avenida", "bairro", "telefone", "dário fernandes", "dario fernandes")):
            continue

        # Procura valor monetário na linha (prioriza última célula numérica)
        val_found: float | None = None
        val_col = -1
        for ci in range(len(vals) - 1, -1, -1):
            cell = vals[ci]
            if cell is None or hasattr(cell, "strftime"):
                continue
            pv = _parse_valor_br(cell)
            if pv is not None:
                # Garante que não é apenas um número de item (1, 2, 3...) numa coluna inicial
                if ci == 0 and pv <= 50 and any(isinstance(x, str) and len(x.strip()) > 3 for x in vals[1:]):
                    continue
                val_found = pv
                val_col = ci
                break

        if val_found is None:
            if passed_header and not in_obs:
                desc_cands = [t for t in non_empty_texts if not _is_blank_or_zero_price(t)]
                desc_full_z = " ".join(desc_cands).strip()
                if (
                    desc_full_z
                    and not _is_metadata_or_noise_line(desc_full_z)
                    and not _is_stop_row(desc_full_z)
                    and (len(desc_full_z) >= 6 or "100% mdf" in desc_full_z.lower() or ":" in desc_full_z)
                ):
                    titulo, descricao = _split_ambiente_descricao(desc_full_z, len(itens) + 1)
                    itens.append(_make_item(titulo, descricao, 0.0, 1))
            continue

        # Junta o texto descritivo à esquerda da coluna de valor
        desc_parts = []
        qty = 1
        for ci in range(val_col):
            cell = vals[ci]
            if cell is None or hasattr(cell, "strftime"):
                continue
            if isinstance(cell, (int, float)) and 0 < cell < 100 and ci <= 1 and len(desc_parts) <= 1:
                if ci == 0 and not desc_parts:
                    continue  # número ITEM
                if float(cell).is_integer():
                    qty = int(cell)
                continue
            t = _norm_ws(str(cell))
            if t:
                desc_parts.append(t)

        desc_full = " ".join(desc_parts).strip()
        if not desc_full or len(desc_full) < 2:
            continue

        passed_header = True
        titulo, descricao = _split_ambiente_descricao(desc_full, len(itens) + 1)
        itens.append(_make_item(titulo, descricao, val_found, qty))

    itens = _dedup_and_clean_itens(itens, allow_zero=True)
    if not itens:
        avisos.append("Não foi possível identificar linhas de ambientes neste arquivo Excel.")
    return {
        "origem": "xlsx",
        "cliente": cliente,
        "data": data_str,
        "validadeDias": validade,
        "itens": itens,
        "obsItens": obs_itens[:15],
        "avisos": avisos,
    }


def _importar_docx(raw_bytes: bytes) -> dict[str, Any]:
    doc = Document(io.BytesIO(raw_bytes))
    avisos: list[str] = []
    itens: list[dict[str, Any]] = []
    obs_itens: list[str] = []

    para_texts = [_norm_ws(p.text) for p in doc.paragraphs if _norm_ws(p.text)]
    table_snippets: list[str] = []
    for tb in doc.tables:
        for row in tb.rows:
            line = " | ".join(_norm_ws(c.text) for c in row.cells if _norm_ws(c.text))
            if line:
                table_snippets.append(line)

    full_text = "\n".join(para_texts + table_snippets)
    cliente, data_str, validade = _extrair_metadados(full_text)

    # 1) Varre tabelas (modelo Orçamento: AMBIENTES | TOTAL ou Contrato: ITEM | QUANT. | DESCRIÇÃO | TOTAL)
    for tb in doc.tables:
        rows_txt = [[_norm_ws(c.text) for c in r.cells] for r in tb.rows]
        if not rows_txt:
            continue
        first_joined = " ".join(rows_txt[0]).lower()
        # Ignora tabela de pagamento ou dados bancários
        if any(k in first_joined for k in ("parc.", "vencimento", "cheque", "agência", "agencia", "banco", "pix")):
            continue
        if any(k in first_joined for k in ("cpf", "nascimento", "e-mail", "email", "cep")) and "total" not in first_joined:
            continue

        # Detecta se esta tabela tem valores monetários
        tb_itens: list[dict[str, Any]] = []
        for r_cells in rows_txt:
            # Remove células mescladas duplicadas adjacentes
            uniq: list[str] = []
            for c in r_cells:
                if not uniq or c != uniq[-1]:
                    uniq.append(c)
            non_empty = [c for c in uniq if c]
            if not non_empty:
                continue
            if _is_header_row(non_empty):
                continue
            joined_low = " ".join(non_empty).lower()
            if _is_stop_row(joined_low) or _is_stop_row(non_empty[0]):
                break
            if any(k in joined_low for k in ("cliente:", "cnpj", "cpf")):
                continue
            val_found = _parse_valor_br(non_empty[-1]) if len(non_empty) >= 2 else None
            if val_found is None:
                # Permite linha sem valor (ex.: R$ 0,00, "-", "A cotar", coluna vazia) se for descrição válida de ambiente
                tail_is_blank_price = len(non_empty) >= 2 and _is_blank_or_zero_price(non_empty[-1])
                left_cells = non_empty[:-1] if tail_is_blank_price else non_empty
                desc_z = " ".join(c for c in left_cells if not _is_blank_or_zero_price(c)).strip()
                if (
                    desc_z
                    and not _is_metadata_or_noise_line(desc_z)
                    and not _is_stop_row(desc_z)
                    and (
                        tail_is_blank_price
                        or "100% mdf" in desc_z.lower()
                        or ":" in desc_z
                    )
                    and len(desc_z) >= 6
                ):
                    titulo, descricao = _split_ambiente_descricao(desc_z, len(tb_itens) + 1)
                    tb_itens.append(_make_item(titulo, descricao, 0.0, 1))
                continue

            left_cells = non_empty[:-1]
            qty = 1
            desc_parts = []
            for ci, txt in enumerate(left_cells):
                if ci == 0 and re.fullmatch(r"\d{1,3}", txt):
                    continue
                if ci <= 1 and re.fullmatch(r"\d{1,2}", txt) and len(left_cells) >= 3:
                    qty = int(txt)
                    continue
                desc_parts.append(txt)
            desc_full = " ".join(desc_parts).strip()
            if not desc_full or len(desc_full) < 3:
                continue
            titulo, descricao = _split_ambiente_descricao(desc_full, len(tb_itens) + 1)
            tb_itens.append(_make_item(titulo, descricao, val_found, qty))

        if tb_itens:
            itens.extend(tb_itens)

    # 2) Fallback por parágrafos caso o Word não use tabelas
    if not itens:
        for p in para_texts:
            if _is_stop_row(p):
                break
            m = _RE_BRL_LOOSE.search(p)
            if m:
                val = _parse_valor_br(m.group(1))
                left = _norm_ws(p[: m.start()].strip(" -–:;|"))
                if len(left) >= 3 and not _is_metadata_or_noise_line(left) and not any(k in left.lower() for k in ("total", "desconto", "entrada", "valor final")):
                    titulo, descricao = _split_ambiente_descricao(left, len(itens) + 1)
                    itens.append(_make_item(titulo, descricao, val if val is not None else 0.0, 1))
                    continue
            # Fallback sem valor: parágrafo "<Ambiente> 100% MDF: <desc>" ou "<Ambiente>: <desc>"
            m_txt = re.match(r"^([^:\n]{2,55}?)(?:\s+100%\s*MDF)?\s*:\s*(.{4,})$", p, flags=re.I)
            if m_txt and not _is_metadata_or_noise_line(p):
                tit_cand = _norm_ws(re.sub(r"\b100%\s*MDF\b", "", m_txt.group(1), flags=re.I)).strip(" -–:,;")
                if tit_cand and not _is_metadata_or_noise_line(tit_cand):
                    itens.append(_make_item(tit_cand, _norm_ws(m_txt.group(2)), 0.0, 1))

    # Observações "Obs:" em parágrafos
    in_obs = False
    for p in para_texts:
        low = p.lower()
        if low.startswith("obs:") or low == "obs":
            in_obs = True
            continue
        if in_obs and (p.startswith("-") or p.startswith("•")):
            clean_obs = re.sub(r"^[\-\u2022•*]+\s*", "", p).strip()
            if clean_obs:
                obs_itens.append(clean_obs)

    itens = _dedup_and_clean_itens(itens, allow_zero=True)
    if not itens:
        avisos.append("Não foi possível identificar ambientes neste documento Word (.docx).")
    return {
        "origem": "docx",
        "cliente": cliente,
        "data": data_str,
        "validadeDias": validade,
        "itens": itens,
        "obsItens": obs_itens[:15],
        "avisos": avisos,
    }


_SUBITEM_COLON_PREFIXES = (
    "armario",
    "armarios",
    "armário",
    "armários",
    "àrmario",
    "àrmarios",
    "àrmário",
    "àrmários",
    "home",
    "painel",
    "páinel",
    "bancada",
    "ilha",
    "torre",
    "nicho",
    "prateleira",
    "prateleiras",
    "gaveta",
    "gavetas",
    "porta",
    "portas",
    "tamponamento",
    "obs",
)


def _extrair_itens_texto_com_valor(text: str) -> list[dict[str, Any]]:
    lines = [ln.strip() for ln in str(text or "").splitlines() if ln.strip()]
    found: list[dict[str, Any]] = []
    buf: list[str] = []
    started = False
    for ln in lines:
        low = ln.lower()
        if _is_header_row([ln]) or ("ambientes" in low and "total" in low):
            started = True
            buf = []
            continue
        if _is_stop_row(ln):
            if started and found:
                break
            buf = []
            continue
        if _is_metadata_or_noise_line(ln) and "r$" not in low:
            continue
        m = _RE_BRL_LOOSE.search(ln)
        if m:
            val = _parse_valor_br(m.group(1))
            is_zero = val is None and _is_blank_or_zero_price(m.group(0))
            left = _norm_ws(ln[: m.start()].strip(" -–:;|"))
            if val is not None or is_zero:
                full_desc = _norm_ws(" ".join(buf + ([left] if left else [])))
                buf = []
                if full_desc and len(full_desc) >= 3 and not _is_stop_row(full_desc) and not _is_metadata_or_noise_line(full_desc):
                    started = True
                    titulo, descricao = _split_ambiente_descricao(full_desc, len(found) + 1)
                    found.append(_make_item(titulo, descricao, float(val) if val is not None else 0.0, 1))
                    continue
        if started and len(ln) >= 3:
            buf.append(ln)
    return _dedup_and_clean_itens(found, allow_zero=True)


def _extrair_itens_texto_sem_valor(text: str, use_mdf_marker: bool = False) -> list[dict[str, Any]]:
    lines = [_norm_ws(ln) for ln in str(text or "").splitlines() if _norm_ws(ln)]
    found: list[dict[str, Any]] = []
    cur_tit = ""
    cur_buf: list[str] = []
    in_obs_block = False

    def _flush_blk():
        nonlocal cur_tit, cur_buf
        if cur_tit:
            desc_j = _norm_ws(" ".join(cur_buf))
            if not _is_metadata_or_noise_line(cur_tit) and (len(desc_j) >= 3 or len(cur_tit) >= 4):
                found.append(_make_item(cur_tit, desc_j, 0.0, 1))
        cur_tit = ""
        cur_buf = []

    re_mdf = re.compile(r"^(?:\d{1,2}\s*[\-.)]\s*)?([^:]{2,65}?)\s+100%\s*MDF\s*:\s*(.*)$", flags=re.I)
    re_gen = re.compile(r"^(?:\d{1,2}\s*[\-.)]\s*)?([^:]{2,55}?)\s*:\s*(.*)$", flags=re.I)

    for ln in lines:
        low = ln.lower()
        if low == "obs:" or low.startswith("obs:") or _is_stop_row(ln):
            _flush_blk()
            if "obs" in low:
                in_obs_block = True
            if in_obs_block or found:
                break
            continue
        if _is_header_row([ln]) or ("ambientes" in low and "total" in low):
            continue
        if _is_metadata_or_noise_line(ln) or _is_blank_or_zero_price(ln):
            continue
        if use_mdf_marker:
            m_head = re_mdf.match(ln)
            if m_head:
                tit_cand = _norm_ws(m_head.group(1)).strip(" -–:,;")
                rest = _norm_ws(m_head.group(2))
                if tit_cand and not _is_metadata_or_noise_line(tit_cand) and not re.fullmatch(r"[\d\s.,/]+", tit_cand):
                    _flush_blk()
                    cur_tit = tit_cand
                    if rest and not _is_blank_or_zero_price(rest):
                        cur_buf.append(rest)
                    continue
        else:
            m_head = re_gen.match(ln)
            if m_head:
                tit_cand = _norm_ws(re.sub(r"\b100%\s*MDF\b", "", m_head.group(1), flags=re.I)).strip(" -–:,;")
                tit_low = tit_cand.lower()
                rest = _norm_ws(m_head.group(2))
                is_sub = any(tit_low == p or tit_low.startswith(p + " ") for p in _SUBITEM_COLON_PREFIXES)
                if (
                    tit_cand
                    and not is_sub
                    and not _is_metadata_or_noise_line(tit_cand)
                    and not re.fullmatch(r"[\d\s.,/]+", tit_cand)
                ):
                    _flush_blk()
                    cur_tit = tit_cand
                    if rest and not _is_blank_or_zero_price(rest):
                        cur_buf.append(rest)
                    continue
        if cur_tit:
            cur_buf.append(ln)
    _flush_blk()
    return _dedup_and_clean_itens(found, allow_zero=True)


def _importar_pdf(raw_bytes: bytes) -> dict[str, Any]:
    doc = pymupdf.open(stream=raw_bytes, filetype="pdf")
    avisos: list[str] = []
    itens: list[dict[str, Any]] = []
    obs_itens: list[str] = []

    full_text_parts = [page.get_text("text") or "" for page in doc]
    full_text = "\n".join(full_text_parts)
    cliente, data_str, validade = _extrair_metadados(full_text)
    doc_uses_mdf_marker = bool(re.search(r"100%\s*MDF\s*:", full_text, flags=re.I))

    # 1) Extração resiliente página por página (find_tables + fallback textual se a página perder ambientes)
    stop_doc = False
    for page, page_text in zip(doc, full_text_parts):
        if stop_doc:
            break
        page_itens: list[dict[str, Any]] = []
        stop_this_page = False
        try:
            tabs = page.find_tables()
            if tabs and tabs.tables:
                for tab in tabs.tables:
                    rows = tab.extract() or []
                    if not rows:
                        continue
                    first_txt = " ".join(_norm_ws(str(c or "")) for c in rows[0]).lower()
                    if any(k in first_txt for k in ("parc.", "vencimento", "cheque", "pix")):
                        continue
                    for r in rows:
                        cells = [_norm_ws(str(c or "")) for c in r if c is not None and _norm_ws(str(c))]
                        if not cells:
                            continue
                        if _is_header_row(cells):
                            continue
                        joined_low = " ".join(cells).lower()
                        if _is_stop_row(joined_low) or _is_stop_row(cells[0]):
                            stop_this_page = True
                            break
                        if any(k in joined_low for k in ("cliente:", "cnpj", "cpf")) and "r$" not in joined_low:
                            continue
                        val_found = _parse_valor_br(cells[-1]) if len(cells) >= 2 else None
                        if val_found is None:
                            tail_is_blank = len(cells) >= 2 and _is_blank_or_zero_price(cells[-1])
                            left_c = cells[:-1] if tail_is_blank else cells
                            if len(left_c) >= 2 and re.fullmatch(r"\d{1,3}", left_c[0]):
                                left_c = left_c[1:]
                            desc_z = " ".join(c for c in left_c if not _is_blank_or_zero_price(c)).strip()
                            if not desc_z or _is_metadata_or_noise_line(desc_z) or _is_stop_row(desc_z):
                                continue
                            has_mdf = bool(re.search(r"100%\s*MDF\s*:", desc_z, flags=re.I))
                            looks_new_item = tail_is_blank or has_mdf or (not doc_uses_mdf_marker and ":" in desc_z)
                            if not looks_new_item and page_itens:
                                # Linha de continuação quebrada pelo find_tables (ex.: final de Espaço Itália)
                                prev_desc = page_itens[-1].get("descricao") or ""
                                page_itens[-1]["descricao"] = _norm_ws(f"{prev_desc} {desc_z}")
                                continue
                            if len(desc_z) >= 6 and looks_new_item:
                                titulo, descricao = _split_ambiente_descricao(desc_z, len(itens) + len(page_itens) + 1)
                                page_itens.append(_make_item(titulo, descricao, 0.0, 1))
                            continue
                        left_cells = cells[:-1]
                        qty = 1
                        desc_parts = []
                        for ci, txt in enumerate(left_cells):
                            if ci == 0 and re.fullmatch(r"\d{1,3}", txt):
                                continue
                            if ci <= 1 and re.fullmatch(r"\d{1,2}", txt) and len(left_cells) >= 3:
                                qty = int(txt)
                                continue
                            desc_parts.append(txt)
                        desc_full = " ".join(desc_parts).strip()
                        if len(desc_full) < 3:
                            continue
                        titulo, descricao = _split_ambiente_descricao(desc_full, len(itens) + len(page_itens) + 1)
                        page_itens.append(_make_item(titulo, descricao, val_found, qty))
                    if stop_this_page and (itens or page_itens):
                        break
        except Exception:
            pass

        page_itens = _dedup_and_clean_itens(page_itens, allow_zero=True)

        # Se find_tables() retornou 0 ou perdeu ambientes "100% MDF:" nesta página, faz fallback textual por página
        mdf_count = len(re.findall(r"100%\s*MDF\s*:", page_text, flags=re.I))
        has_priced = any(float(it.get("valor") or 0) > 0 for it in page_itens)
        if not page_itens or (doc_uses_mdf_marker and mdf_count > len(page_itens) and not has_priced):
            alt_itens: list[dict[str, Any]] = []
            if re.search(r"R\$\s*\d", page_text, flags=re.I):
                alt_itens = _extrair_itens_texto_com_valor(page_text)
            if not alt_itens and len(page_text.strip()) >= 25:
                alt_itens = _extrair_itens_texto_sem_valor(page_text, use_mdf_marker=doc_uses_mdf_marker)
            if len(alt_itens) > len(page_itens):
                page_itens = alt_itens

        itens.extend(page_itens)
        if stop_this_page and itens:
            stop_doc = True

    itens = _dedup_and_clean_itens(itens, allow_zero=True)

    # 2) Fallback global: extração por linhas de texto com R$ ... à direita (inclui R$ 0,00)
    if not itens:
        itens = _extrair_itens_texto_com_valor(full_text)

    # 3) Fallback global textual sem valores (memorial descritivo / rascunho em PDF com texto selecionável)
    if not itens and len(full_text.strip()) >= 25:
        itens = _extrair_itens_texto_sem_valor(full_text, use_mdf_marker=doc_uses_mdf_marker)

    # Observações "Obs:" no final do PDF
    in_obs = False
    for ln in full_text.splitlines():
        s = _norm_ws(ln)
        if not s:
            continue
        low = s.lower()
        if low == "obs:" or low.startswith("obs:"):
            in_obs = True
            continue
        if in_obs and (s.startswith("-") or s.startswith("•")):
            clean_obs = re.sub(r"^[\-\u2022•*]+\s*", "", s).strip()
            if clean_obs:
                obs_itens.append(clean_obs)

    if not itens:
        if len(full_text.strip()) < 25:
            avisos.append("Este PDF parece ser apenas foto/imagem escaneada (sem texto selecionável). Se puder, envie o arquivo original em Excel (.xlsx) ou Word (.docx).")
        else:
            avisos.append("Não foi possível identificar a lista de ambientes neste PDF. Verifique o formato ou envie o arquivo original em Excel (.xlsx) ou Word (.docx).")

    return {
        "origem": "pdf",
        "cliente": cliente,
        "data": data_str,
        "validadeDias": validade,
        "itens": itens,
        "obsItens": obs_itens[:15],
        "avisos": avisos,
    }


def importar_orcamento_arquivo(raw_bytes: bytes, filename: str) -> dict[str, Any]:
    if not raw_bytes:
        raise ValueError("Arquivo vazio.")
    ext = Path(str(filename or "")).suffix.lower()
    if ext == ".xlsx":
        res = _importar_xlsx(raw_bytes)
    elif ext == ".docx":
        res = _importar_docx(raw_bytes)
    elif ext == ".pdf":
        res = _importar_pdf(raw_bytes)
    else:
        raise ValueError(f"Formato não suportado ({ext or 'sem extensão'}). Envie um arquivo .xlsx, .docx ou .pdf.")

    itens = res.get("itens") or []
    total = round(sum(float(it.get("valor") or 0) * int(it.get("quantidade") or 1) for it in itens), 2)
    return {
        "ok": True,
        "filename": Path(str(filename or "orcamento")).name,
        "origem": res["origem"],
        "cliente": res.get("cliente") or "",
        "data": res.get("data") or "",
        "validadeDias": res.get("validadeDias"),
        "itens": itens,
        "obsItens": res.get("obsItens") or [],
        "total": total,
        "avisos": res.get("avisos") or [],
    }
