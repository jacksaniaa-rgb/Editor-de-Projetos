#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
orcamento_ia.py — Geração semiautomática de descrições de Orçamento para marcenaria:
1) Offline por modelos padrão do estúdio (aprendidos de orçamentos reais)
2) Multimodal com Gemini Vision analisando as fotos de cada ambiente da Apresentação
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from PIL import Image

FALLBACK_DESC = "Armários: corpo 15mm padrão branco, portas e tamponamento 18mm padrão [cor]."

ESTILO_EXEMPLOS = """
Exemplos reais do padrão de escrita da projetista (siga exatamente este vocabulário e concisão):
- Sala: "Painel com sistema de encaixe com detalhe frisado padrão [cor painel]. Home: corpo 15mm padrão branco, portas 18mm, tamponamento 15mm e nicho padrão [cor]. Nicho alto com prateleiras engrossadas 30mm padrão [cor]."
- Buffet / Cristaleira: "Cristaleira: corpo 15mm padrão [cor], portas em vidro incolor com LED nas laterais e tamponamento 18mm padrão [cor]. Armários: corpo 15mm padrão branco, portas 18mm e tamponamento 18mm padrão [cor]."
- Cozinha: "Armários: corpo 15mm padrão branco, portas 18mm com puxador cava e tamponamento 18mm padrão [cor]."
- Área Gourmet: "Armário: corpo 15mm padrão branco, portas e tamponamentos 18mm padrão [cor]."
- Lavanderia: "Armários: corpo 15mm padrão branco, portas 18mm e tamponamento 18mm padrão [cor]."
- Lavabo: "Armário: corpo 15mm padrão branco, portas 18mm, tamponamento 15mm e prateleira 30mm padrão [cor]."
- Suíte Casal: "Painel de parede com sistema de encaixe com detalhe frisado padrão [cor]. 2 mesas de cabeceira suspensas: corpo 15mm padrão branco, portas 18mm e tamponamento 18mm padrão [cor]. Painel de TV e home suspenso: corpo 15mm padrão branco, portas e tamponamento 18mm padrão [cor]."
- Suíte / Quarto: "Roupeiro com portas de giro: corpo 15mm padrão branco, portas e tamponamento 18mm padrão [cor]. Painel de cama com sistema de encaixe padrão [cor]. Painel de TV com sistema de encaixe padrão [cor]."
- WC Casal: "Armário inferior: corpo 15mm padrão branco, portas e tamponamento 18mm padrão [cor]. Armário superior: corpo 15mm padrão branco, portas em espelho e tamponamento 18mm com perfil de LED frontal padrão [cor]."
""".strip()


def _norm(txt: str) -> str:
    nf = unicodedata.normalize("NFD", str(txt or ""))
    s = "".join(ch for ch in nf if unicodedata.category(ch) != "Mn").lower()
    s = re.sub(r"[_\-/\\]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _embelezar_ambiente(raw: str) -> str:
    s = re.sub(r"\s*\([^)]*\)\s*$", "", str(raw or "").strip()).strip()
    if not s:
        return ""
    words = []
    for w in s.lower().split():
        if w in ("wc", "tv", "led"):
            words.append(w.upper())
        elif w == "suite":
            words.append("Suíte")
        elif w == "circulacao":
            words.append("Circulação")
        elif w in ("de", "da", "do", "e"):
            words.append(w)
        else:
            words.append(w.capitalize())
    return " ".join(words)


def gerar_rascunho_offline_por_ambiente(nome_ambiente: str, config: dict[str, Any] | None = None) -> str:
    n = _norm(nome_ambiente)
    if not n:
        return FALLBACK_DESC
    modelos = ((config or {}).get("orcamentoPadrao") or {}).get("modelosAmbiente") or []
    melhor_score = 0
    melhor_txt = ""
    for mod in modelos:
        texto = str(mod.get("texto") or "").strip()
        if not texto:
            continue
        pals = [p.strip() for p in re.split(r"[,;\n]+", str(mod.get("palavrasChave") or "")) if p.strip()]
        if not pals and mod.get("titulo"):
            pals = [str(mod.get("titulo")).strip()]
        for pal in pals:
            pn = _norm(pal)
            if pn and pn in n and len(pn) > melhor_score:
                melhor_score = len(pn)
                melhor_txt = texto
    return melhor_txt or FALLBACK_DESC


def extrair_grupos_apresentacao(projeto: dict[str, Any]) -> list[dict[str, Any]]:
    ap = projeto.get("apresentacao") or {}
    paginas = ap.get("paginas") or []
    grupos: dict[str, dict[str, Any]] = {}
    ordem: list[str] = []

    for pag in paginas:
        modelo = str(pag.get("modelo") or "")
        if modelo in ("capa", "encerramento"):
            continue
        blocos = pag.get("blocos") or []
        faixa_txt = ""
        imgs: list[str] = []
        for bl in blocos:
            if bl.get("tipo") == "faixa_titulo" and str(bl.get("texto") or "").strip():
                faixa_txt = str(bl.get("texto")).strip()
            elif bl.get("tipo") == "imagem" and str(bl.get("src") or "").strip():
                imgs.append(str(bl.get("src")).strip())

        bonito = _embelezar_ambiente(faixa_txt or pag.get("titulo") or "")
        if not bonito or _norm(bonito) in ("apartamento", "novo ambiente"):
            continue

        key = _norm(bonito)
        if key not in grupos:
            grupos[key] = {"ambiente": bonito, "imagens": []}
            ordem.append(key)
        for src in imgs:
            if src not in grupos[key]["imagens"] and len(grupos[key]["imagens"]) < 3:
                grupos[key]["imagens"].append(src)

    return [grupos[k] for k in ordem]


def _preparar_imagem_b64(src: str, project_dir: str, app_dir: str, max_side: int = 1024) -> str | None:
    raw: bytes | None = None
    s = str(src or "").strip()
    if not s:
        return None
    try:
        import cloud_media as cm
        raw = cm.fetch_media_bytes(s, project_dir, app_dir)
    except Exception:
        raw = None
    if not raw:
        if s.startswith("data:") and "," in s:
            try:
                _, b64 = s.split(",", 1)
                raw = base64.b64decode(b64)
            except Exception:
                return None
        else:
            cands = [Path(s)] if os.path.isabs(s) else [
                Path(project_dir) / s,
                Path(app_dir) / s,
            ]
            for c in cands:
                try:
                    if c.is_file():
                        raw = c.read_bytes()
                        break
                except Exception:
                    continue
    if not raw:
        return None
    try:
        with Image.open(io.BytesIO(raw)) as im:
            im = im.convert("RGB")
            w, h = im.size
            if max(w, h) > max_side:
                sc = max_side / float(max(w, h))
                im = im.resize((max(1, int(w * sc)), max(1, int(h * sc))), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, format="JPEG", quality=82, optimize=True)
            return base64.b64encode(buf.getvalue()).decode("ascii")
    except Exception:
        return None


def _chamar_gemini_rest(api_key: str, modelo: str, parts: list[dict[str, Any]], response_json: bool = True, timeout: int = 90) -> str:
    mod_clean = (modelo or "gemini-2.5-flash").strip()
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{urllib.parse.quote(mod_clean)}:generateContent?key={urllib.parse.quote(api_key.strip())}"
    )
    gen_cfg: dict[str, Any] = {"temperature": 0.2}
    if response_json:
        gen_cfg["responseMimeType"] = "application/json"

    payload = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": gen_cfg,
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="ignore")
        except Exception:
            pass
        if exc.code in (400, 401, 403):
            raise ValueError(f"Chave da API Gemini recusada ou inválida (HTTP {exc.code}). Verifique em Configurações.")
        raise ValueError(f"Erro na API Gemini (HTTP {exc.code}): {err_body[:240]}")
    except urllib.error.URLError as exc:
        raise ValueError(f"Sem conexão com a API Gemini: {exc.reason}")

    cands = body.get("candidates") or []
    if not cands:
        raise ValueError("A IA não retornou resposta para as imagens enviadas.")
    p_out = ((cands[0].get("content") or {}).get("parts") or [])
    text = "".join(str(x.get("text") or "") for x in p_out).strip()
    if not text:
        raise ValueError("Resposta vazia recebida da IA.")
    return text


def testar_chave_gemini(api_key: str, modelo: str = "gemini-2.5-flash") -> dict[str, Any]:
    key = str(api_key or "").strip()
    if not key:
        return {"ok": False, "msg": "Cole a chave da API Gemini antes de testar."}
    try:
        txt = _chamar_gemini_rest(key, modelo, [{"text": "Responda apenas: OK"}], response_json=False, timeout=20)
        return {"ok": True, "msg": f"Conexão com Gemini ({modelo}) funcionando! Resposta: {txt[:40]}"}
    except Exception as exc:
        return {"ok": False, "msg": str(exc)}


def gerar_orcamento_ia(projeto: dict[str, Any], config: dict[str, Any], project_dir: str, app_dir: str) -> dict[str, Any]:
    ia_cfg = (config or {}).get("ia") or {}
    api_key = str(ia_cfg.get("apiKey") or "").strip()
    if not api_key:
        raise ValueError("NO_API_KEY")

    modelo = str(ia_cfg.get("modelo") or "gemini-2.5-flash").strip() or "gemini-2.5-flash"
    extras = str(ia_cfg.get("instrucoesExtras") or "").strip()

    grupos = extrair_grupos_apresentacao(projeto)
    if not grupos:
        raise ValueError("Adicione imagens de ambientes na aba Apresentação antes de gerar pela IA.")

    acab_list = ((config or {}).get("orcamentoPadrao") or {}).get("acabamentosFrequentes") or []
    acab_str = ", ".join(str(a) for a in acab_list[:20]) if acab_list else "Branco, Greige, Ipê Guarani, Carvalho Catedral, Lume"

    instrucoes = (
        "Você é uma projetista de marcenaria sob medida (100% MDF). "
        "Analise com atenção os renders de cada ambiente abaixo e gere a descrição técnica de orçamento "
        "NO MESMO ESTILO CONCISO E PADRONIZADO DOS EXEMPLOS.\n\n"
        f"{ESTILO_EXEMPLOS}\n\n"
        "REGRAS IMPORTANTES:\n"
        "1. Descreva APENAS os móveis planejados em MDF visíveis nas fotos de cada ambiente (não inclua pedras, eletrodomésticos, sofás, camas ou decoração solta, exceto espelhos em portas/iluminação LED/estruturas metálicas ou vidro integrados ao móvel).\n"
        "2. Use o formato típico: corpo 15mm padrão branco, portas 18mm, tamponamento 18mm (ou 15mm quando visivelmente fino), prateleiras/nichos engrossados 30mm quando aparentes, painel de parede com sistema de encaixe (e 'com detalhe frisado' se houver ripado/frisos visíveis), 'perfil de LED' / 'LED nas laterais' se houver iluminação visível, portas de vidro ou espelho quando presentes, puxador cava/gola/ponto/toque quando identificável.\n"
        "3. Nunca invente o nome comercial exato de uma chapa pela foto quando houver dúvida. Em vez disso, escreva entre colchetes para a projetista confirmar, por exemplo: padrão [amadeirado - confirmar cor] ou padrão [cinza/greige - confirmar cor]. Quando branco liso visível, pode usar padrão branco. Acabamentos mais usados pela loja: "
        f"{acab_str}.\n"
        "4. NÃO coloque 'R$' nem preço, e NÃO repita o prefixo '<Ambiente> 100% MDF:' dentro de 'descricao' (retorne só o texto após os dois-pontos).\n"
        "5. Retorne ESTRITAMENTE JSON válido no formato: {\"ambientes\": [{\"ambiente\": \"Nome\", \"descricao\": \"...\"}]}.\n"
    )
    if extras:
        instrucoes += f"\nObservações extras da projetista:\n{extras}\n"

    parts: list[dict[str, Any]] = [{"text": instrucoes}]
    total_fotos = 0
    max_fotos_total = 24

    for grp in grupos:
        amb_nome = grp["ambiente"]
        mod_off = gerar_rascunho_offline_por_ambiente(amb_nome, config)
        imgs_b64 = []
        for src in grp["imagens"]:
            if total_fotos >= max_fotos_total:
                break
            b64 = _preparar_imagem_b64(src, project_dir, app_dir)
            if b64:
                imgs_b64.append(b64)
                total_fotos += 1

        parts.append({"text": f"\n=== AMBIENTE: {amb_nome} (referência base do estúdio: {mod_off}) ==="})
        for b64 in imgs_b64:
            parts.append({"inline_data": {"mime_type": "image/jpeg", "data": b64}})

    if total_fotos == 0:
        raise ValueError("Nenhuma imagem válida dos slides pôde ser lida para análise da IA.")

    raw_resp = _chamar_gemini_rest(api_key, modelo, parts, response_json=True, timeout=110)
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_resp.strip(), flags=re.I | re.S)
    try:
        parsed = json.loads(cleaned)
    except Exception as exc:
        raise ValueError(f"A IA retornou JSON inválido: {exc}")

    ambs_out = parsed.get("ambientes") if isinstance(parsed, dict) else parsed
    if not isinstance(ambs_out, list):
        raise ValueError("Formato inesperado na resposta da IA.")

    itens = []
    for row in ambs_out:
        if not isinstance(row, dict):
            continue
        amb = str(row.get("ambiente") or "").strip()
        desc = re.sub(r"\s+", " ", str(row.get("descricao") or "")).strip()
        desc = re.sub(r"^[^:]{1,40}\s+100%\s*MDF\s*:\s*", "", desc, flags=re.I).strip()
        if amb and desc:
            itens.append({"ambiente": amb, "descricao": desc})

    return {
        "ok": True,
        "itens": itens,
        "modelo": modelo,
        "totalFotosAnalisadas": total_fotos,
    }
