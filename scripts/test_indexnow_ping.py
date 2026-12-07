"""Unit tests for scripts/indexnow_ping.py."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from indexnow_ping import (
    MAX_URLS_PER_BATCH,
    chunk_urls,
    diff_urls,
    fetch_sitemap_urls,
    parse_sitemap_xml,
    run_ping,
    validate_key,
    write_key_file,
)

VALID_KEY = "a1b2c3d4e5f60718293a4b5c6d7e8f90"

SAMPLE_SITEMAP = b"""<?xml version='1.0' encoding='utf-8'?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://alexeygrigorev.com/</loc>
    <lastmod>2026-12-03</lastmod>
  </url>
  <url>
    <loc>https://alexeygrigorev.com/courses.html</loc>
    <lastmod>2026-12-02</lastmod>
  </url>
  <url>
    <loc>https://other.example.com/ignored.html</loc>
    <lastmod>2026-12-03</lastmod>
  </url>
</urlset>
"""


def test_validate_key_accepts_official_format():
    assert validate_key(f"  {VALID_KEY}\n") == VALID_KEY
    assert validate_key("abcd-1234-EFGH") == "abcd-1234-EFGH"


@pytest.mark.parametrize("bad_key", ["", "short", "../escape1234", "has space 12345", "a" * 129])
def test_validate_key_rejects_invalid(bad_key):
    with pytest.raises(ValueError):
        validate_key(bad_key)


def test_write_key_file(tmp_path: Path):
    out = write_key_file(tmp_path, VALID_KEY)
    assert out == tmp_path / f"{VALID_KEY}.txt"
    assert out.read_text(encoding="utf-8") == VALID_KEY


def test_parse_and_filter_sitemap():
    urls = fetch_sitemap_urls(
        "https://alexeygrigorev.com/sitemap.xml",
        host="alexeygrigorev.com",
        fetcher=lambda url: (200, SAMPLE_SITEMAP),
    )
    assert urls == {
        "https://alexeygrigorev.com/": "2026-12-03",
        "https://alexeygrigorev.com/courses.html": "2026-12-02",
    }


def test_parse_sitemapindex_recursively():
    index_xml = b"""<?xml version='1.0' encoding='utf-8'?>
    <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sitemap><loc>https://alexeygrigorev.com/sitemap-1.xml</loc></sitemap>
    </sitemapindex>
    """
    responses = {
        "https://alexeygrigorev.com/sitemap.xml": (200, index_xml),
        "https://alexeygrigorev.com/sitemap-1.xml": (200, SAMPLE_SITEMAP),
    }
    urls = fetch_sitemap_urls(
        "https://alexeygrigorev.com/sitemap.xml",
        host="alexeygrigorev.com",
        fetcher=lambda url: responses[url],
    )
    assert len(urls) == 2


def test_diff_urls_detects_new_and_updated():
    previous = {
        "https://alexeygrigorev.com/": "2026-12-03",
        "https://alexeygrigorev.com/courses.html": "2026-12-01",
    }
    current = {
        "https://alexeygrigorev.com/": "2026-12-03",
        "https://alexeygrigorev.com/courses.html": "2026-12-02",
        "https://alexeygrigorev.com/new.html": "2026-12-07",
    }
    assert diff_urls(previous, current) == [
        "https://alexeygrigorev.com/courses.html",
        "https://alexeygrigorev.com/new.html",
    ]


def test_chunk_urls_respects_max_10k():
    urls = [f"https://alexeygrigorev.com/p/{i}" for i in range(10_005)]
    batches = chunk_urls(urls, batch_size=20_000)
    assert len(batches) == 2
    assert len(batches[0]) == MAX_URLS_PER_BATCH
    assert len(batches[1]) == 5


def test_run_ping_first_run_and_idempotent_second_run(tmp_path: Path):
    state_file = tmp_path / "state.json"
    gh_out = tmp_path / "github_output.txt"
    posted: list[dict] = []

    def fake_fetch(url: str):
        if url == f"https://alexeygrigorev.com/{VALID_KEY}.txt":
            return 200, VALID_KEY.encode("utf-8")
        if url == "https://alexeygrigorev.com/sitemap.xml":
            return 200, SAMPLE_SITEMAP
        raise AssertionError(f"Unexpected GET {url}")

    def fake_post(endpoint: str, payload: dict):
        assert endpoint == "https://api.indexnow.org/indexnow"
        posted.append(payload)
        return 200, ""

    # First run: submits all URLs and saves state
    updated = run_ping(
        key=VALID_KEY,
        state_path=state_file,
        github_output=str(gh_out),
        fetcher=fake_fetch,
        poster=fake_post,
        sleeper=lambda _: None,
    )
    assert updated is True
    assert len(posted) == 1
    assert posted[0] == {
        "host": "alexeygrigorev.com",
        "key": VALID_KEY,
        "keyLocation": f"https://alexeygrigorev.com/{VALID_KEY}.txt",
        "urlList": [
            "https://alexeygrigorev.com/",
            "https://alexeygrigorev.com/courses.html",
        ],
    }
    saved = json.loads(state_file.read_text(encoding="utf-8"))
    assert saved["urls"] == {
        "https://alexeygrigorev.com/": "2026-12-03",
        "https://alexeygrigorev.com/courses.html": "2026-12-02",
    }

    # Second run with identical sitemap: idempotent, no POST
    updated_second = run_ping(
        key=VALID_KEY,
        state_path=state_file,
        github_output=str(gh_out),
        fetcher=fake_fetch,
        poster=fake_post,
        sleeper=lambda _: None,
    )
    assert updated_second is False
    assert len(posted) == 1


def test_run_ping_logs_failure_without_raising_or_advancing_state(tmp_path: Path):
    state_file = tmp_path / "state.json"

    def fake_fetch(url: str):
        if url.endswith(f"/{VALID_KEY}.txt"):
            return 200, VALID_KEY.encode("utf-8")
        return 200, SAMPLE_SITEMAP

    def failing_post(endpoint: str, payload: dict):
        return 503, "Service Unavailable"

    updated = run_ping(
        key=VALID_KEY,
        state_path=state_file,
        fetcher=fake_fetch,
        poster=failing_post,
        sleeper=lambda _: None,
    )
    assert updated is False
    assert not state_file.exists()


def test_run_ping_accepts_202_status(tmp_path: Path):
    state_file = tmp_path / "state.json"

    def fake_fetch(url: str):
        if url.endswith(f"/{VALID_KEY}.txt"):
            return 200, VALID_KEY.encode("utf-8")
        return 200, SAMPLE_SITEMAP

    updated = run_ping(
        key=VALID_KEY,
        state_path=state_file,
        fetcher=fake_fetch,
        poster=lambda endpoint, payload: (202, "Accepted"),
        sleeper=lambda _: None,
    )
    assert updated is True
    assert state_file.is_file()
