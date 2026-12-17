#!/usr/bin/env python3
"""
Motor de actualización automática de publicaciones y métricas bibliométricas.
Consulta:
  1) OpenAlex API (abierta, usando ORCID 0000-0001-9754-1177)
  2) ORCID Public API v3.0 (para complementar trabajos sin DOI indexado aún en OpenAlex)
  3) Scopus Search API (opcional, si defines SCOPUS_API_KEY en GitHub Secrets)

Genera: data/publicaciones_auto.json
"""

import json
import os
import re
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
import requests

ORCID_ID = os.getenv("ORCID_ID", "0000-0001-9754-1177")
SCOPUS_API_KEY = os.getenv("SCOPUS_API_KEY", "").strip()

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
OUTPUT_PATH = DATA_DIR / "publicaciones_auto.json"
QUARTILES_PATH = DATA_DIR / "cuartiles_revistas.json"

HEADERS_JSON = {
    "Accept": "application/json",
    "User-Agent": "AcademicPortfolioBot/1.0 (https://github.com; mailto:jimartinn@uandes.cl)"
}

TYPE_MAP = {
    "article": "Artículo",
    "journal-article": "Artículo",
    "book-chapter": "Capítulo de libro",
    "book": "Libro",
    "preprint": "Preprint",
    "report": "Informe",
    "conference-paper": "Ponencia",
}


def normalize_title(text: str) -> str:
    text = unicodedata.normalize("NFD", text or "").encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]", "", text.lower())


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


def fetch_openalex(quartiles: dict) -> tuple[dict, list[dict]]:
    author_url = f"https://api.openalex.org/authors/https://orcid.org/{ORCID_ID}"
    r_author = requests.get(author_url, headers=HEADERS_JSON, timeout=25)
    r_author.raise_for_status()
    author = r_author.json()

    works_url = (
        f"https://api.openalex.org/works?"
        f"filter=author.orcid:https://orcid.org/{ORCID_ID}&per-page=100&sort=publication_year:desc"
    )
    r_works = requests.get(works_url, headers=HEADERS_JSON, timeout=30)
    r_works.raise_for_status()
    results = r_works.json().get("results", [])

    pubs = []
    for w in results:
        title = w.get("display_name") or w.get("title") or "Sin título"
        loc = w.get("primary_location") or {}
        source = loc.get("source") or {}
        venue = source.get("display_name") or "Publicación académica"
        doi = w.get("doi") or loc.get("landing_page_url") or ""
        authors = [
            a.get("author", {}).get("display_name")
            for a in (w.get("authorships") or [])
            if a.get("author", {}).get("display_name")
        ]
        raw_topics = w.get("topics") or w.get("concepts") or []
        keywords = [t.get("display_name") for t in raw_topics[:6] if t.get("display_name")]
        pub_type = TYPE_MAP.get(w.get("type", ""), "Artículo")
        q_info = lookup_quartile(venue, quartiles)

        pubs.append({
            "title": title,
            "year": w.get("publication_year"),
            "venue": venue,
            "authors": authors or ["Juan Ignacio Martín Neira"],
            "citations": int(w.get("cited_by_count") or 0),
            "type": pub_type,
            "indexation": q_info.get("indexation") or (pub_type if pub_type != "Artículo" else "Indexado (OpenAlex)"),
            "quartile": q_info.get("quartile", ""),
            "url": doi,
            "keywords": keywords,
            "lines": classify_lines(title, keywords),
            "source": "OpenAlex"
        })

    summary = {
        "works_count": int(author.get("works_count") or len(pubs)),
        "cited_by_count": int(author.get("cited_by_count") or sum(p["citations"] for p in pubs)),
        "h_index": author.get("summary_stats", {}).get("h_index"),
        "i10_index": author.get("summary_stats", {}).get("i10_index"),
    }
    return summary, pubs


def fetch_orcid_works(quartiles: dict) -> list[dict]:
    url = f"https://pub.orcid.org/v3.0/{ORCID_ID}/works"
    r = requests.get(url, headers=HEADERS_JSON, timeout=25)
    if r.status_code != 200:
        return []
    groups = r.json().get("group", [])
    pubs = []
    for g in groups:
        summaries = g.get("work-summary") or []
        if not summaries:
            continue
        s = summaries[0]
        title = (s.get("title") or {}).get("title", {}).get("value")
        if not title:
            continue
        year_val = (s.get("publication-date") or {}).get("year", {}).get("value")
        year = int(year_val) if year_val and str(year_val).isdigit() else None
        venue = (s.get("journal-title") or {}).get("value") or "Registro ORCID"
        ext_ids = (s.get("external-ids") or {}).get("external-id") or []
        doi_url = ""
        for eid in ext_ids:
            if eid.get("external-id-type") == "doi" and eid.get("external-id-value"):
                val = eid["external-id-value"].strip()
                doi_url = val if val.startswith("http") else f"https://doi.org/{val}"
                break
        if not doi_url:
            doi_url = (s.get("url") or {}).get("value") or ""

        pub_type = TYPE_MAP.get(s.get("type", ""), "Artículo")
        q_info = lookup_quartile(venue, quartiles)
        pubs.append({
            "title": title,
            "year": year,
            "venue": venue,
            "authors": ["Juan Ignacio Martín Neira"],
            "citations": 0,
            "type": pub_type,
            "indexation": q_info.get("indexation") or "ORCID",
            "quartile": q_info.get("quartile", ""),
            "url": doi_url,
            "keywords": [],
            "lines": classify_lines(title, []),
            "source": "ORCID"
        })
    return pubs


def fetch_scopus(quartiles: dict) -> list[dict]:
    if not SCOPUS_API_KEY:
        return []
    url = "https://api.elsevier.com/content/search/scopus"
    params = {"query": f"ORCID({ORCID_ID})", "count": 100}
    headers = {**HEADERS_JSON, "X-ELS-APIKey": SCOPUS_API_KEY}
    r = requests.get(url, params=params, headers=headers, timeout=25)
    if r.status_code != 200:
        print(f"[Scopus] Aviso HTTP {r.status_code}: omitiendo capa Scopus.")
        return []

    entries = r.json().get("search-results", {}).get("entry", [])
    pubs = []
    for e in entries:
        title = e.get("dc:title")
        if not title:
            continue
        cover_date = e.get("prism:coverDate") or ""
        year = int(cover_date[:4]) if cover_date[:4].isdigit() else None
        venue = e.get("prism:publicationName") or "Scopus"
        doi = e.get("prism:doi")
        doi_url = f"https://doi.org/{doi}" if doi else ""
        cites = int(e.get("citedby-count") or 0)
        q_info = lookup_quartile(venue, quartiles)
        pubs.append({
            "title": title,
            "year": year,
            "venue": venue,
            "authors": [e.get("dc:creator") or "Juan Ignacio Martín Neira"],
            "citations": cites,
            "type": "Artículo",
            "indexation": q_info.get("indexation") or "Scopus",
            "quartile": q_info.get("quartile", ""),
            "url": doi_url,
            "keywords": [],
            "lines": classify_lines(title, []),
            "source": "Scopus"
        })
    return pubs


def merge_records(*lists: list[dict]) -> list[dict]:
    merged: dict[str, dict] = {}
    for pub_list in lists:
        for p in pub_list:
            key = p["url"].lower().strip() if p.get("url") and "doi.org" in p["url"].lower() else normalize_title(p["title"])
            if not key:
                continue
            if key not in merged:
                merged[key] = p
            else:
                cur = merged[key]
                cur["citations"] = max(int(cur.get("citations") or 0), int(p.get("citations") or 0))
                if not cur.get("url") and p.get("url"):
                    cur["url"] = p["url"]
                if p.get("source") == "Scopus":
                    if "Scopus" not in (cur.get("indexation") or ""):
                        cur["indexation"] = "Scopus"
                if len(p.get("authors") or []) > len(cur.get("authors") or []):
                    cur["authors"] = p["authors"]
                if not cur.get("keywords") and p.get("keywords"):
                    cur["keywords"] = p["keywords"]

    return sorted(merged.values(), key=lambda x: (x.get("year") or 0, x.get("citations") or 0), reverse=True)


def main() -> None:
    quartiles = load_quartiles()
    sources_used = []

    try:
        summary, openalex_pubs = fetch_openalex(quartiles)
        sources_used.append("OpenAlex")
    except Exception as exc:
        print(f"[OpenAlex] Error: {exc}")
        summary, openalex_pubs = {}, []

    try:
        orcid_pubs = fetch_orcid_works(quartiles)
        if orcid_pubs:
            sources_used.append("ORCID")
    except Exception as exc:
        print(f"[ORCID] Error: {exc}")
        orcid_pubs = []

    try:
        scopus_pubs = fetch_scopus(quartiles)
        if scopus_pubs:
            sources_used.append("Scopus")
    except Exception as exc:
        print(f"[Scopus] Error: {exc}")
        scopus_pubs = []

    pubs = merge_records(openalex_pubs, scopus_pubs, orcid_pubs)

    payload = {
        "needs_initial_sync": False,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "source_label": f"Auto-actualizado · {' + '.join(sources_used) if sources_used else 'Local'}",
        "orcid": ORCID_ID,
        "author_summary": {
            "works_count": max(len(pubs), int(summary.get("works_count") or 0)),
            "cited_by_count": max(sum(p["citations"] for p in pubs), int(summary.get("cited_by_count") or 0)),
            "h_index": summary.get("h_index"),
            "i10_index": summary.get("i10_index"),
        },
        "publications": pubs,
    }

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"OK: {len(pubs)} publicaciones guardadas en {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
