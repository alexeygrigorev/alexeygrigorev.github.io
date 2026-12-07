"""IndexNow key-file generator and post-deploy sitemap ping for alexeygrigorev.com."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Callable
from urllib.parse import urlsplit

DEFAULT_HOST = "alexeygrigorev.com"
DEFAULT_SITEMAP_URL = f"https://{DEFAULT_HOST}/sitemap.xml"
DEFAULT_ENDPOINT = "https://api.indexnow.org/indexnow"
DEFAULT_STATE_FILE = ".indexnow-state.json"
MAX_URLS_PER_BATCH = 10_000
KEY_PATTERN = re.compile(r"^[A-Za-z0-9-]{8,128}$")
USER_AGENT = "alexeygrigorev.com-indexnow/1.0"


def validate_key(key: str) -> str:
    """Validate an IndexNow key per https://www.indexnow.org/documentation."""
    cleaned = key.strip()
    if not KEY_PATTERN.match(cleaned):
        raise ValueError(
            "Invalid INDEXNOW_KEY: must be 8-128 characters matching [A-Za-z0-9-]"
        )
    return cleaned


def write_key_file(dest_dir: Path, key: str) -> Path:
    """Write the official IndexNow key file at <dest_dir>/<key>.txt."""
    cleaned = validate_key(key)
    dest_dir.mkdir(parents=True, exist_ok=True)
    key_path = dest_dir / f"{cleaned}.txt"
    key_path.write_text(cleaned, encoding="utf-8")
    return key_path


def _local_name(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1]
    return tag


def parse_sitemap_xml(xml_bytes: bytes) -> tuple[dict[str, str], list[str]]:
    """Parse sitemap XML.

    Returns (urls_to_lastmod, child_sitemap_urls).
    """
    root = ET.fromstring(xml_bytes)
    root_name = _local_name(root.tag)
    urls: dict[str, str] = {}
    child_sitemaps: list[str] = []

    if root_name == "sitemapindex":
        for child in root:
            if _local_name(child.tag) != "sitemap":
                continue
            loc = _find_child_text(child, "loc")
            if loc:
                child_sitemaps.append(loc)
    elif root_name == "urlset":
        for child in root:
            if _local_name(child.tag) != "url":
                continue
            loc = _find_child_text(child, "loc")
            if not loc:
                continue
            lastmod = _find_child_text(child, "lastmod") or ""
            urls[loc] = lastmod
    else:
        raise ValueError(f"Unsupported sitemap root element: {root.tag}")

    return urls, child_sitemaps


def _find_child_text(element: ET.Element, local_name: str) -> str | None:
    for child in element:
        if _local_name(child.tag) == local_name and child.text:
            return child.text.strip()
    return None


def http_get(url: str, timeout: float = 30.0) -> tuple[int, bytes]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT}, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read()


def http_post_json(
    url: str, payload: dict, timeout: float = 30.0
) -> tuple[int, str]:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": USER_AGENT,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        return exc.code, err_body


def fetch_sitemap_urls(
    sitemap_url: str,
    host: str,
    fetcher: Callable[[str], tuple[int, bytes]] = http_get,
) -> dict[str, str]:
    """Fetch sitemap (and any nested sitemapindex entries) and filter to host."""
    visited: set[str] = set()
    queue: list[str] = [sitemap_url]
    collected: dict[str, str] = {}
    expected_host = host.lower()

    while queue:
        current = queue.pop(0)
        if current in visited:
            continue
        visited.add(current)
        status, xml_bytes = fetcher(current)
        if status != 200:
            raise RuntimeError(f"Failed to fetch sitemap {current}: HTTP {status}")
        urls, child_sitemaps = parse_sitemap_xml(xml_bytes)
        for loc, lastmod in urls.items():
            if (urlsplit(loc).hostname or "").lower() == expected_host:
                collected[loc] = lastmod
        for child_url in child_sitemaps:
            if child_url not in visited:
                queue.append(child_url)

    return collected


def load_state(state_path: Path) -> dict[str, str]:
    """Load previous {url: lastmod} mapping from state file."""
    if not state_path.is_file():
        return {}
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"IndexNow: warning: could not read state file ({exc}); starting fresh")
        return {}
    urls = data.get("urls") if isinstance(data, dict) else None
    if not isinstance(urls, dict):
        return {}
    return {str(k): str(v) for k, v in urls.items()}


def save_state(state_path: Path, urls: dict[str, str]) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"urls": dict(sorted(urls.items()))}
    state_path.write_text(
        json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )


def diff_urls(previous: dict[str, str], current: dict[str, str]) -> list[str]:
    """Return sorted list of new or updated URLs."""
    changed = [
        url
        for url, lastmod in current.items()
        if url not in previous or previous[url] != lastmod
    ]
    return sorted(changed)


def chunk_urls(urls: list[str], batch_size: int = MAX_URLS_PER_BATCH) -> list[list[str]]:
    effective = max(1, min(batch_size, MAX_URLS_PER_BATCH))
    return [urls[i : i + effective] for i in range(0, len(urls), effective)]


def verify_key_file_live(
    key_location: str,
    key: str,
    retries: int = 5,
    delay: float = 5.0,
    fetcher: Callable[[str], tuple[int, bytes]] = http_get,
    sleeper: Callable[[float], None] = time.sleep,
) -> bool:
    """Confirm the public key file returns HTTP 200 with the expected key."""
    attempts = max(1, retries)
    for attempt in range(1, attempts + 1):
        try:
            status, body = fetcher(key_location)
            if status == 200 and body.decode("utf-8", errors="replace").strip() == key:
                print(f"IndexNow: verified key file live (HTTP 200) on attempt {attempt}")
                return True
            print(
                f"IndexNow: key file check attempt {attempt}/{attempts} returned HTTP {status} "
                f"(body match={body.decode('utf-8', errors='replace').strip() == key})"
            )
        except Exception as exc:
            print(f"IndexNow: key file check attempt {attempt}/{attempts} failed: {exc}")
        if attempt < attempts:
            sleeper(delay)
    return False


def _write_github_output(output_path: str | None, key: str, value: str) -> None:
    if not output_path:
        return
    with open(output_path, "a", encoding="utf-8") as fh:
        fh.write(f"{key}={value}\n")


def run_ping(
    *,
    key: str,
    host: str = DEFAULT_HOST,
    sitemap_url: str = DEFAULT_SITEMAP_URL,
    endpoint: str = DEFAULT_ENDPOINT,
    state_path: Path = Path(DEFAULT_STATE_FILE),
    batch_size: int = MAX_URLS_PER_BATCH,
    verify_retries: int = 5,
    verify_delay: float = 5.0,
    github_output: str | None = None,
    fetcher: Callable[[str], tuple[int, bytes]] = http_get,
    poster: Callable[[str, dict], tuple[int, str]] = http_post_json,
    sleeper: Callable[[float], None] = time.sleep,
) -> bool:
    """Diff live sitemap against last ping and POST changed URLs to IndexNow.

    Logs failures without raising so post-deploy never breaks deployment.
    Returns True if state was updated, False otherwise.
    """
    try:
        cleaned_key = validate_key(key)
    except ValueError as exc:
        print(f"IndexNow: skipping ping: {exc}")
        _write_github_output(github_output, "state_updated", "false")
        return False

    key_location = f"https://{host}/{cleaned_key}.txt"

    if not verify_key_file_live(
        key_location,
        cleaned_key,
        retries=verify_retries,
        delay=verify_delay,
        fetcher=fetcher,
        sleeper=sleeper,
    ):
        print("IndexNow: key file not live yet; skipping ping (will retry on next deploy)")
        _write_github_output(github_output, "state_updated", "false")
        return False

    try:
        current_urls = fetch_sitemap_urls(sitemap_url, host=host, fetcher=fetcher)
    except Exception as exc:
        print(f"IndexNow: failed to fetch/parse sitemap {sitemap_url}: {exc}")
        _write_github_output(github_output, "state_updated", "false")
        return False

    if not current_urls:
        print(f"IndexNow: no URLs found for host {host} in {sitemap_url}; skipping ping")
        _write_github_output(github_output, "state_updated", "false")
        return False

    previous_urls = load_state(state_path)
    changed_urls = diff_urls(previous_urls, current_urls)

    if not changed_urls:
        print(
            f"IndexNow: no new or updated URLs since last ping "
            f"({len(current_urls)} URLs in sitemap)."
        )
        _write_github_output(github_output, "state_updated", "false")
        return False

    batches = chunk_urls(changed_urls, batch_size=batch_size)
    updated_state = dict(previous_urls)
    any_succeeded = False
    all_succeeded = True

    for idx, batch in enumerate(batches, start=1):
        payload = {
            "host": host,
            "key": cleaned_key,
            "keyLocation": key_location,
            "urlList": batch,
        }
        try:
            status, resp_body = poster(endpoint, payload)
        except Exception as exc:
            print(
                f"IndexNow: batch {idx}/{len(batches)} ({len(batch)} URLs) "
                f"network error: {exc}"
            )
            all_succeeded = False
            continue

        if status in (200, 202):
            print(
                f"IndexNow: batch {idx}/{len(batches)} submitted {len(batch)} URL(s) "
                f"-> HTTP {status}"
            )
            any_succeeded = True
            for url in batch:
                updated_state[url] = current_urls[url]
        else:
            snippet = resp_body.strip()[:200]
            print(
                f"IndexNow: batch {idx}/{len(batches)} ({len(batch)} URLs) "
                f"failed with HTTP {status}: {snippet}"
            )
            all_succeeded = False

    if all_succeeded:
        # Prune URLs removed from sitemap only when every batch succeeded.
        save_state(state_path, current_urls)
        _write_github_output(github_output, "state_updated", "true")
        return True

    if any_succeeded:
        save_state(state_path, updated_state)
        _write_github_output(github_output, "state_updated", "true")
        return True

    _write_github_output(github_output, "state_updated", "false")
    return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--write-key-file",
        type=Path,
        metavar="DEST_DIR",
        help="Write <INDEXNOW_KEY>.txt into DEST_DIR and exit",
    )
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--sitemap-url", default=DEFAULT_SITEMAP_URL)
    parser.add_argument("--endpoint", default=DEFAULT_ENDPOINT)
    parser.add_argument("--state-file", type=Path, default=Path(DEFAULT_STATE_FILE))
    parser.add_argument("--batch-size", type=int, default=MAX_URLS_PER_BATCH)
    parser.add_argument("--verify-retries", type=int, default=5)
    parser.add_argument("--verify-delay", type=float, default=5.0)
    args = parser.parse_args(argv)

    raw_key = os.environ.get("INDEXNOW_KEY", "").strip()

    if args.write_key_file is not None:
        if not raw_key:
            print("IndexNow: INDEXNOW_KEY not set; skipping key file generation")
            return 0
        write_key_file(args.write_key_file, raw_key)
        print(f"IndexNow: wrote key file to {args.write_key_file}")
        return 0

    if not raw_key:
        print("IndexNow: INDEXNOW_KEY not set; skipping post-deploy ping")
        _write_github_output(os.environ.get("GITHUB_OUTPUT"), "state_updated", "false")
        return 0

    run_ping(
        key=raw_key,
        host=args.host,
        sitemap_url=args.sitemap_url,
        endpoint=args.endpoint,
        state_path=args.state_file,
        batch_size=args.batch_size,
        verify_retries=args.verify_retries,
        verify_delay=args.verify_delay,
        github_output=os.environ.get("GITHUB_OUTPUT"),
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
