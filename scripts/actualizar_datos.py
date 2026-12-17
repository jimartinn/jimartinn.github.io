#!/usr/bin/env python3
"""
Motor automático conectado a Google Scholar (vía SerpApi Free Plan).
Obtiene publicaciones, citas reales por documento, citas totales, índice h,
índice i10 y coautores directamente desde tu perfil de Google Scholar.
"""

import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
import requests

SCHOLAR_AUTHOR_ID = os.getenv("SCHOLAR_AUTHOR_ID", "F5uwipkAAAAJ").strip()
SERPAPI_KEY = os.getenv("SERPAPI_KEY", "").strip()

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
OUTPUT_PATH = DATA_DIR / "publicaciones_auto.json"
QUARTILES_PATH = DATA_DIR / "cuartiles_revistas.json"


def clean_self_name(name: str) -> str:
    if not name:
        return name
    return name.replace("Martín", "Martin").replace("MARTÍN", "MARTIN")


def classify_lines(title: str, venue: str = "") -> list[str]:
    blob = f"{title} {venue}".lower()
    lines = []
    if re.search(r"(deport|sport|fútbol|futbol|football|lesion|injur|atlet|olymp|mundial|world cup|roja|pdec|coquimbo|serena|soccer)", blob):
        lines.append("PDEC")
    if re.search(r"(cienc|scien|divulg|salud|health|medic|clim|astronom|explora|chilesaurus|desinform|disinform|covid|vacun|lenguaje claro)", blob):
        lines.append("Comunicación Científica")
    if re.search(r"(tiktok|instagram|red|social media|digital|streaming|videojueg|game|inteligencia artificial|runway|televisi|plataform|audience|audiencia)", blob):
        lines.append("Ecosistemas Digitales")
    return lines or ["Comunicación Científica"]


def infer_type(venue: str, title: str) -> str:
    blob = f"{venue} {title}".lower()
    if any(k in blob for k in ["informe", "report", "nota técnica", "policy", "estrategia nacional"]):
        return "Informe"
    if any(k in blob for k in ["capítulo", "chapter", "en:", "handbook", "editorial", "springer", "routledge", "tirant", "libro"]):
        return "Capítulo de libro"
    if any(k in blob for k in ["congreso", "conference", "proceedings", "actas", "simposio"]):
        return "Ponencia"
    return "Artículo"


def load_quartiles() -> dict:
    if QUARTILES_PATH.exists():
        return json.loads(QUARTILES_PATH.read_text(encoding="utf-8"))
    return {}


def lookup_quartile(venue: str, quartiles: dict) -> dict:
    if not venue:
        return {}
    v_low = venue.lower().strip()
    for name, meta in quartiles.items():
        n_low = name.lower().strip()
        if n_low in v_low:
            return meta
    return {}


def parse_authors(authors_str: str) -> list[str]:
    if not authors_str:
        return ["Juan Ignacio Martin Neira"]
    parts = [clean_self_name(a.strip()) for a in authors_str.split(",")]
    clean = [a for a in parts if a and a != "..." and a != "…"]
    return clean or ["Juan Ignacio Martin Neira"]


def fetch_google_scholar(quartiles: dict) -> tuple[dict, list[dict]]:
    if not SERPAPI_KEY:
        print("ERROR: Falta el secreto SERPAPI_KEY en GitHub Settings -> Secrets -> Actions.")
        sys.exit(1)

    next_url = "https://serpapi.com/search.json"
    params = {
        "engine": "google_scholar_author",
        "author_id": SCHOLAR_AUTHOR_ID,
        "hl": "es",
        "num": "100",
        "sort": "pubdate",
        "api_key": SERPAPI_KEY,
    }

    pubs = []
    author_summary = {}
    first_page = True

    while next_url:
        req_params = params if first_page else {"api_key": SERPAPI_KEY}
        r = requests.get(next_url, params=req_params, timeout=30)
        if r.status_code != 200:
            print(f"ERROR SerpApi HTTP {r.status_code}: {r.text[:400]}")
            sys.exit(1)

        data = r.json()
        if data.get("error"):
            print(f"ERROR SerpApi: {data['error']}")
            sys.exit(1)

        if first_page:
            table = (data.get("cited_by") or {}).get("table") or []
            for row in table:
                if "citations" in row:
                    author_summary["cited_by_count"] = int(row["citations"].get("all") or 0)
                elif "h_index" in row:
                    author_summary["h_index"] = int(row["h_index"].get("all") or 0)
                elif "i10_index" in row:
                    author_summary["i10_index"] = int(row["i10_index"].get("all") or 0)

        for art in data.get("articles") or []:
            title = (art.get("title") or "").strip()
            if not title:
                continue

            year_raw = str(art.get("year") or "").strip()
            year = int(year_raw) if year_raw.isdigit() else None
            venue = (art.get("publication") or "Google Scholar").strip()
            cites_val = (art.get("cited_by") or {}).get("value")
            cites = int(cites_val) if str(cites_val).isdigit() else 0
            link = (art.get("link") or "").strip()
            authors = parse_authors(art.get("authors") or "")

            pub_type = infer_type(venue, title)
            q_info = lookup_quartile(venue, quartiles)

            pubs.append({
                "title": title,
                "year": year,
                "venue": venue,
                "authors": authors,
                "citations": cites,
                "type": pub_type,
                "indexation": q_info.get("indexation") or ("Google Scholar" if pub_type == "Artículo" else pub_type),
                "quartile": q_info.get("quartile", ""),
                "url": link,
                "keywords": [],
                "lines": classify_lines(title, venue),
                "source": "Google Scholar",
            })

        first_page = False
        next_url = (data.get("serpapi_pagination") or {}).get("next")

    pubs.sort(key=lambda x: (x.get("year") or 0, x.get("citations") or 0), reverse=True)
    author_summary["works_count"] = len(pubs)
    if "cited_by_count" not in author_summary:
        author_summary["cited_by_count"] = sum(p["citations"] for p in pubs)

    return author_summary, pubs


def main() -> None:
    quartiles = load_quartiles()
    summary, pubs = fetch_google_scholar(quartiles)

    if not pubs:
        print("AVISO: Google Scholar devolvió 0 publicaciones para este author_id.")
        sys.exit(1)

    payload = {
        "needs_initial_sync": False,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "source_label": "Auto-actualizado · Google Scholar",
        "scholar_author_id": SCHOLAR_AUTHOR_ID,
        "author_summary": summary,
        "publications": pubs,
    }

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"OK Google Scholar: {len(pubs)} publicaciones y {summary.get('cited_by_count', 0)} citas guardadas.")


if __name__ == "__main__":
    main()
