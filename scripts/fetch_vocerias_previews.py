#!/usr/bin/env python3
"""
Extrae automáticamente la imagen de portada (og:image / twitter:image / JSON-LD)
de las notas externas listadas en data/vocerias.xlsx y genera:
  - data/vocerias_previews.json
  - assets/prensa/auto/<hash>.<ext>

Ignora filas que ya tienen foto manual (Archivo_Foto) o cuyo enlace corresponde
a plataformas que ya se incrustan directo (Instagram, TikTok, YouTube, Spotify,
Genially, Google Slides/Drive) o archivos PDF.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import os
import re
import sys
import time
import unicodedata
from pathlib import Path
from urllib.parse import urljoin, urlparse

import openpyxl
import requests
from bs4 import BeautifulSoup

EXCEL_PATH = Path("data/vocerias.xlsx")
OUTPUT_JSON = Path("data/vocerias_previews.json")
IMAGES_DIR = Path("assets/prensa/auto")

MAX_HTML_BYTES = 2 * 1024 * 1024
MAX_IMG_BYTES = 5 * 1024 * 1024
MIN_IMG_BYTES = 2048
REQUEST_TIMEOUT = (10, 20)

HEADERS_HTML = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "es-CL,es;q=0.9,en;q=0.8",
    "Cache-Control": "no-cache",
}

CONTENT_TYPE_EXT = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/pjpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}

EMBED_HOST_PATTERNS = re.compile(
    r"(^|\.)(instagram\.com|tiktok\.com|youtube\.com|youtu\.be|"
    r"open\.spotify\.com|spotify\.com|genial\.ly|genially\.com)$",
    re.I,
)


def normalize_plain(value: str) -> str:
    text = unicodedata.normalize("NFD", str(value or "").lower())
    return "".join(ch for ch in text if unicodedata.category(ch) != "Mn")


def normalize_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", normalize_plain(value))


def is_safe_public_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https"):
        return False
    host = (parsed.hostname or "").lower().strip()
    if not host or host in ("localhost", "127.0.0.1", "0.0.0.0", "::1"):
        return False
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_reserved or ip.is_link_local:
            return False
    except ValueError:
        pass
    return True


def normalize_url(raw: str) -> str:
    url = str(raw or "").strip()
    if not url:
        return ""
    if not re.match(r"^https?://", url, re.I) and re.match(r"^www\.", url, re.I):
        url = f"https://{url}"
    return url


def should_skip_url(url: str) -> bool:
    if not url or not is_safe_public_url(url):
        return True
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    path = (parsed.path or "").lower()

    if EMBED_HOST_PATTERNS.search(host):
        return True
    if host == "docs.google.com" and "/presentation" in path:
        return True
    if host == "drive.google.com" and "/file/" in path:
        return True
    if path.endswith(".pdf"):
        return True
    return False


def pick_column(headers_map: dict[str, int], candidates: list[str]) -> int | None:
    for name in candidates:
        if name in headers_map:
            return headers_map[name]
    return None


def read_external_urls_from_excel(excel_path: Path) -> list[str]:
    if not excel_path.exists():
        print(f"No se encontró {excel_path}. Saliendo sin cambios.")
        return []

    wb = openpyxl.load_workbook(excel_path, data_only=True)
    sheet_name = next(
        (n for n in wb.sheetnames if "vocer" in normalize_plain(n)),
        wb.sheetnames[0],
    )
    ws = wb[sheet_name]

    headers_map: dict[str, int] = {}
    for col in range(1, ws.max_column + 1):
        raw_h = ws.cell(1, col).value
        if raw_h is not None:
            headers_map[normalize_key(str(raw_h))] = col

    foto_col = pick_column(
        headers_map, ["archivofoto", "foto", "imagen", "archivo", "recorte", "img"]
    )
    url_col = pick_column(
        headers_map, ["enlacevideoonota", "enlace", "videourl", "url", "link", "video"]
    )

    if url_col is None:
        print("No se encontró la columna Enlace_Video_o_Nota en la hoja.")
        return []

    urls: list[str] = []
    seen: set[str] = set()

    for row in range(2, ws.max_row + 1):
        foto_val = str(ws.cell(row, foto_col).value or "").strip() if foto_col else ""
        if foto_val:
            # La fila ya tiene imagen manual en assets/prensa/
            continue

        cell = ws.cell(row, url_col)
        raw_url = str(cell.value or "").strip()
        if not raw_url and cell.hyperlink and cell.hyperlink.target:
            raw_url = str(cell.hyperlink.target).strip()
        elif (
            raw_url
            and not re.match(r"^(https?://|www\.)", raw_url, re.I)
            and cell.hyperlink
            and cell.hyperlink.target
        ):
            raw_url = str(cell.hyperlink.target).strip()

        url = normalize_url(raw_url)
        if should_skip_url(url) or url in seen:
            continue

        seen.add(url)
        urls.append(url)

    return urls


def _extract_image_from_json_ld(data) -> str:
    if isinstance(data, list):
        for item in data:
            found = _extract_image_from_json_ld(item)
            if found:
                return found
        return ""
    if not isinstance(data, dict):
        return ""

    raw_img = data.get("image") or data.get("thumbnailUrl")
    if isinstance(raw_img, str) and raw_img.strip():
        return raw_img.strip()
    if isinstance(raw_img, dict):
        u = raw_img.get("url") or raw_img.get("contentUrl")
        if isinstance(u, str) and u.strip():
            return u.strip()
    if isinstance(raw_img, list):
        for entry in raw_img:
            if isinstance(entry, str) and entry.strip():
                return entry.strip()
            if isinstance(entry, dict):
                u = entry.get("url") or entry.get("contentUrl")
                if isinstance(u, str) and u.strip():
                    return u.strip()

    if "@graph" in data:
        return _extract_image_from_json_ld(data["@graph"])
    return ""


def _is_valid_preview_candidate(url: str) -> bool:
    if not url:
        return False
    low = url.lower()
    if low.startswith("data:") or not is_safe_public_url(url):
        return False
    path = urlparse(low).path
    if path.endswith((".svg", ".ico")):
        return False
    if any(tok in low for tok in ("/favicon", "1x1", "spacer.gif", "pixel.gif")):
        return False
    return True


def extract_metadata(html_bytes: bytes, page_url: str) -> dict[str, str]:
    soup = BeautifulSoup(html_bytes, "html.parser")

    def meta_content(*specs: tuple[str, str]) -> str:
        for attr_name, attr_val in specs:
            tag = soup.find("meta", attrs={attr_name: re.compile(f"^{re.escape(attr_val)}$", re.I)})
            if tag and tag.get("content"):
                val = str(tag["content"]).strip()
                if val:
                    return val
        return ""

    candidates: list[str] = []
    for attr_name, attr_val in [
        ("property", "og:image:secure_url"),
        ("property", "og:image"),
        ("name", "og:image"),
        ("name", "twitter:image:src"),
        ("name", "twitter:image"),
        ("property", "twitter:image"),
    ]:
        val = meta_content((attr_name, attr_val))
        if val:
            candidates.append(val)

    link_img = soup.find("link", rel=lambda v: v and "image_src" in [x.lower() for x in (v if isinstance(v, list) else [v])])
    if link_img and link_img.get("href"):
        candidates.append(str(link_img["href"]).strip())

    for script_tag in soup.find_all("script", attrs={"type": re.compile("ld\\+json", re.I)}):
        raw_json = script_tag.string or script_tag.get_text() or ""
        if not raw_json.strip():
            continue
        try:
            ld = json.loads(raw_json)
            found = _extract_image_from_json_ld(ld)
            if found:
                candidates.append(found)
        except json.JSONDecodeError:
            continue

    chosen_img = ""
    for cand in candidates:
        resolved = urljoin(page_url, cand)
        if _is_valid_preview_candidate(resolved):
            chosen_img = resolved
            break

    title = meta_content(
        ("property", "og:title"),
        ("name", "twitter:title"),
    )
    if not title and soup.title and soup.title.string:
        title = soup.title.string.strip()

    description = meta_content(
        ("property", "og:description"),
        ("name", "twitter:description"),
        ("name", "description"),
    )
    site_name = meta_content(("property", "og:site_name"))

    return {
        "remote_image": chosen_img,
        "title": title[:220],
        "description": description[:360],
        "site_name": site_name[:80],
    }


def detect_image_ext(content_type: str, img_url: str, data: bytes) -> str:
    ct = (content_type or "").split(";")[0].strip().lower()
    if ct in CONTENT_TYPE_EXT:
        return CONTENT_TYPE_EXT[ct]

    # Magic bytes check fallback
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return ".webp"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return ".gif"

    path = urlparse(img_url).path.lower()
    for ext in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        if path.endswith(ext):
            return ".jpg" if ext == ".jpeg" else ext
    return ""


def download_image(
    session: requests.Session, img_url: str, referer: str, key_hash: str
) -> str:
    headers = {
        **HEADERS_HTML,
        "Accept": "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5",
        "Referer": referer,
    }
    resp = session.get(img_url, headers=headers, timeout=REQUEST_TIMEOUT, stream=True)
    try:
        resp.raise_for_status()
        ct = resp.headers.get("Content-Type", "")
        if ct and "image/" not in ct.lower():
            return ""
        if "svg" in ct.lower():
            return ""

        chunks: list[bytes] = []
        total = 0
        for chunk in resp.iter_content(chunk_size=16384):
            total += len(chunk)
            if total > MAX_IMG_BYTES:
                return ""
            chunks.append(chunk)
        data = b"".join(chunks)
    finally:
        resp.close()

    if len(data) < MIN_IMG_BYTES:
        return ""

    ext = detect_image_ext(ct, img_url, data)
    if not ext:
        return ""

    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    # Remove any older extension variant for the same hash
    for old_file in IMAGES_DIR.glob(f"{key_hash}.*"):
        if old_file.suffix.lower() != ext:
            old_file.unlink(missing_ok=True)

    out_file = IMAGES_DIR / f"{key_hash}{ext}"
    out_file.write_bytes(data)
    return out_file.as_posix()


def load_cache() -> dict[str, dict]:
    if not OUTPUT_JSON.exists():
        return {}
    try:
        data = json.loads(OUTPUT_JSON.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (json.JSONDecodeError, OSError):
        return {}


def main() -> int:
    force_refresh = os.getenv("FORCE_REFRESH", "").strip().lower() in ("1", "true", "yes", "si")
    urls = read_external_urls_from_excel(EXCEL_PATH)
    cache = load_cache()
    result: dict[str, dict] = {}
    session = requests.Session()

    print(f"URLs externas detectadas en {EXCEL_PATH}: {len(urls)}")
    if force_refresh:
        print("Modo actualización forzada activado.")

    stats = {"cached": 0, "downloaded": 0, "remote_only": 0, "failed": 0}
    active_files: set[str] = set()

    for idx, url in enumerate(urls, start=1):
        key_hash = hashlib.sha1(url.encode("utf-8")).hexdigest()[:12]
        cached_entry = cache.get(url)
        cached_local = (cached_entry or {}).get("image", "")

        if not force_refresh and cached_local and Path(cached_local).exists():
            result[url] = cached_entry
            active_files.add(Path(cached_local).as_posix())
            stats["cached"] += 1
            print(f"[{idx}/{len(urls)}] Caché OK: {url}")
            continue

        if idx > 1:
            time.sleep(0.8)

        try:
            resp = session.get(url, headers=HEADERS_HTML, timeout=REQUEST_TIMEOUT, stream=True)
            try:
                resp.raise_for_status()
                ct = resp.headers.get("Content-Type", "").lower()
                if ct and "html" not in ct and "xml" not in ct:
                    raise ValueError(f"Tipo no HTML: {ct}")

                chunks: list[bytes] = []
                total = 0
                for chunk in resp.iter_content(chunk_size=16384):
                    total += len(chunk)
                    if total > MAX_HTML_BYTES:
                        break
                    chunks.append(chunk)
                html_bytes = b"".join(chunks)
                final_url = resp.url or url
            finally:
                resp.close()

            meta = extract_metadata(html_bytes, final_url)
            remote_img = meta.get("remote_image", "")
            local_img = ""

            if remote_img:
                try:
                    local_img = download_image(session, remote_img, final_url, key_hash)
                except requests.RequestException as img_err:
                    print(f"  Aviso: no se pudo descargar la imagen ({img_err}); se guarda URL remota.")

            entry = {
                "image": local_img,
                "remote_image": remote_img,
                "title": meta.get("title", ""),
                "description": meta.get("description", ""),
                "site_name": meta.get("site_name", ""),
            }

            if local_img:
                result[url] = entry
                active_files.add(Path(local_img).as_posix())
                stats["downloaded"] += 1
                print(f"[{idx}/{len(urls)}] Portada descargada: {url} -> {local_img}")
            elif remote_img:
                result[url] = entry
                stats["remote_only"] += 1
                print(f"[{idx}/{len(urls)}] Solo URL remota guardada: {url}")
            elif cached_entry and (cached_entry.get("image") or cached_entry.get("remote_image")):
                # Keep previous working preview instead of blanking it out
                result[url] = cached_entry
                if cached_entry.get("image") and Path(cached_entry["image"]).exists():
                    active_files.add(Path(cached_entry["image"]).as_posix())
                stats["cached"] += 1
                print(f"[{idx}/{len(urls)}] Sin nueva meta; se conserva caché: {url}")
            else:
                stats["failed"] += 1
                print(f"[{idx}/{len(urls)}] Sin imagen og:image encontrada: {url}")

        except Exception as err:
            if cached_entry and (cached_entry.get("image") or cached_entry.get("remote_image")):
                result[url] = cached_entry
                if cached_entry.get("image") and Path(cached_entry["image"]).exists():
                    active_files.add(Path(cached_entry["image"]).as_posix())
                stats["cached"] += 1
                print(f"[{idx}/{len(urls)}] Error ({err}); se conserva caché: {url}")
            else:
                stats["failed"] += 1
                print(f"[{idx}/{len(urls)}] No accesible ({err}): {url}")

    # Clean orphaned auto-downloaded images no longer referenced in Excel
    if IMAGES_DIR.exists() and len(urls) > 0:
        for existing in IMAGES_DIR.iterdir():
            if existing.is_file() and existing.as_posix() not in active_files:
                existing.unlink(missing_ok=True)
                print(f"Limpiada imagen antigua sin uso: {existing.as_posix()}")

    OUTPUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_JSON.write_text(
        json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )

    print(
        f"Resumen -> caché: {stats['cached']}, descargadas: {stats['downloaded']}, "
        f"remotas: {stats['remote_only']}, sin portada: {stats['failed']}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
