#!/usr/bin/env python3
"""
Motor automático centrado en Scopus como fuente maestra de publicaciones y citas.
Usa la API de Scopus (vía SCOPUS_API_KEY en GitHub Secrets) para obtener el listado
oficial y el conteo real de citas (citedby-count). Opcionalmente enriquece solo la
lista completa de coautores y palabras clave vía OpenAlex (por DOI) sin alterar citas
ni agregar documentos fuera de Scopus.
"""

import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
import requests

ORCID_ID = os.getenv("ORCID_ID", "0000-0001-9754-1177").strip()
SCOPUS_API_KEY = os.getenv("SCOPUS_API_KEY", "").strip()
SCOPUS_INSTTOKEN = os.getenv("SCOPUS_INSTTOKEN", "").strip()
SCOPUS_AUTHOR_ID = os.getenv("SCOPUS_AUTHOR_ID", "").strip()

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
OUTPUT_PATH = DATA_DIR / "publicaciones_auto.json"
QUARTILES_PATH = DATA_DIR / "cuartiles_revistas.json"

HEADERS_BASE = {
    "Accept": "application/json",
    "User-Agent": "AcademicPortfolioBot/2.0 (https://github.com)"
}

SUBTYPE_MAP = {
    "Article": "Artículo",
    "Review": "Artículo",
    "Book Chapter": "Capítulo de libro",
    "Book": "Libro",
    "Conference Paper": "Ponencia",
    "Editorial": "Editorial",
    "Note": "Nota",
    "Letter": "Carta",
}


def clean_self_name(name: str) -> str:
    if not name:
        return name
    return re.sub(r"Mart[íi]n", "Martin", name, flags=re.IGNORECASE)


def classify_lines(title: str, keywords: list[str]) -> list[str]:
    blob = f"{title} {' '.join(keywords)}".lower()
    lines = []
    if re.search(r"(deport|sport|fútbol|futbol|football|lesion|injur|atlet|olymp|mundial|world cup|roja|pdec|coquimbo|serena|soccer)", blob):
        lines.append("PDEC")
    if re.search(r"(cienc|scien|divulg|salud|health|medic|clim|astronom|explora|chilesaurus|desinform|disinform|covid|vacun|lenguaje claro)", blob):
        lines.append("Comunicación Científica")
    if re.search(r"(tiktok|instagram|red|social media|digital|streaming|videojueg|game|inteligencia artificial|runway|televisi|plataform|audience|audiencia)", blob):
        lines.append("Ecosistemas Digitales")
    return lines or ["Comunicación Científica"]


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
        if n_low in v_low or v_low in n_low:
            return meta
    return {}


def enrich_metadata_from_openalex(doi: str) -> tuple[list[str], list[str]]:
    """Obtiene solo coautores y palabras clave por DOI sin tocar citas ni agregar papers."""
    if not doi:
        return [], []
    clean_doi = doi.replace("https://doi.org/", "").replace("http://doi.org/", "").strip()
    url = f"https://api.openalex.org/works/https://doi.org/{clean_doi}"
    try:
        r = requests.get(url, headers=HEADERS_BASE, timeout=15)
        if r.status_code != 200:
            return [], []
        w = r.json()
        authors = [
            clean_self_name(a.get("author", {}).get("display_name", ""))
            for a in (w.get("authorships") or [])
            if a.get("author", {}).get("display_name")
        ]
        raw_topics = w.get("topics") or w.get("concepts") or []
        keywords = [t.get("display_name") for t in raw_topics[:6] if t.get("display_name")]
        return authors, keywords
    except Exception:
        return [], []


def fetch_scopus_all(quartiles: dict) -> list[dict]:
    if not SCOPUS_API_KEY:
        print("ERROR: Falta el secreto SCOPUS_API_KEY en GitHub Settings -> Secrets -> Actions.")
        sys.exit(1)

    query = f"AU-ID({SCOPUS_AUTHOR_ID})" if SCOPUS_AUTHOR_ID else f"ORCID({ORCID_ID})"
    url = "https://api.elsevier.com/content/search/scopus"
    headers = {**HEADERS_BASE, "X-ELS-APIKey": SCOPUS_API_KEY}
    if SCOPUS_INSTTOKEN:
        headers["X-ELS-Insttoken"] = SCOPUS_INSTTOKEN

    pubs = []
    start = 0
    page_size = 25

    while True:
        params = {
            "query": query,
            "view": "STANDARD",
            "count": page_size,
            "start": start,
            "sort": "-coverDate",
        }
        r = requests.get(url, params=params, headers=headers, timeout=30)
        if r.status_code != 200:
            print(f"ERROR Scopus HTTP {r.status_code}: {r.text[:400]}")
            sys.exit(1)

        data = r.json().get("search-results", {})
        total_results = int(data.get("opensearch:totalResults") or 0)
        entries = data.get("entry") or []

        for e in entries:
            if e.get("error") or not e.get("dc:title"):
                continue

            title = e.get("dc:title").strip()
            cover_date = e.get("prism:coverDate") or ""
            year = int(cover_date[:4]) if cover_date[:4].isdigit() else None
            venue = (e.get("prism:publicationName") or "Scopus").strip()
            doi = (e.get("prism:doi") or "").strip()
            doi_url = f"https://doi.org/{doi}" if doi else ""
            if not doi_url:
                for lnk in (e.get("link") or []):
                    if lnk.get("@ref") == "scopus" and lnk.get("@href"):
                        doi_url = lnk["@href"]
                        break

            cites = int(e.get("citedby-count") or 0)
            subtype = e.get("subtypeDescription") or "Article"
            pub_type = SUBTYPE_MAP.get(subtype, "Artículo")
            q_info = lookup_quartile(venue, quartiles)

            first_author = clean_self_name(e.get("dc:creator") or "Juan Ignacio Martin Neira")
            enriched_authors, enriched_keywords = enrich_metadata_from_openalex(doi)
            authors = enriched_authors if enriched_authors else [first_author]

            pubs.append({
                "title": title,
                "year": year,
                "venue": venue,
                "authors": authors,
                "citations": cites,
                "type": pub_type,
                "indexation": q_info.get("indexation") or "Scopus",
                "quartile": q_info.get("quartile", ""),
                "url": doi_url,
                "keywords": enriched_keywords,
                "lines": classify_lines(title, enriched_keywords),
                "source": "Scopus",
            })

        start += page_size
        if start >= total_results or not entries:
            break

    return sorted(pubs, key=lambda x: (x.get("year") or 0, x.get("citations") or 0), reverse=True)


def compute_indices(pubs: list[dict]) -> tuple[int, int]:
    cites = sorted((int(p.get("citations") or 0) for p in pubs), reverse=True)
    h_index = sum(1 for i, c in enumerate(cites, start=1) if c >= i)
    i10_index = sum(1 for c in cites if c >= 10)
    return h_index, i10_index


def main() -> None:
    quartiles = load_quartiles()
    pubs = fetch_scopus_all(quartiles)

    if not pubs:
        print("AVISO: Scopus devolvió 0 documentos para esta consulta. Verifica que tu ORCID esté vinculado en Scopus.")
        sys.exit(1)

    h_index, i10_index = compute_indices(pubs)
    total_cites = sum(int(p.get("citations") or 0) for p in pubs)

    payload = {
        "needs_initial_sync": False,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "source_label": "Auto-actualizado · Scopus",
        "orcid": ORCID_ID,
        "author_summary": {
            "works_count": len(pubs),
            "cited_by_count": total_cites,
            "h_index": h_index,
            "i10_index": i10_index,
        },
        "publications": pubs,
    }

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"OK Scopus: {len(pubs)} publicaciones y {total_cites} citas guardadas en {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
