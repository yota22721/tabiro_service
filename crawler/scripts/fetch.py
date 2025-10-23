#!/usr/bin/env python3
import os, re, json, time, hashlib, pathlib, argparse, sys
from urllib.parse import urlparse, urlunparse

import httpx
from bs4 import BeautifulSoup
from dateutil import parser as dateparser
import yaml
from tqdm import tqdm

# 本文抽出
import trafilatura
import argparse

ROOT = pathlib.Path(__file__).resolve().parents[1]
URLS = ROOT / 'urls.txt'
CFG  = ROOT / 'config.yaml'
CACHE = ROOT / 'cache'
SEED  = ROOT / 'seed'
LOGS  = ROOT / 'logs'
OUT_NDJSON = SEED / 'articles.ndjson'

CACHE.mkdir(parents=True, exist_ok=True)
SEED.mkdir(parents=True, exist_ok=True)
LOGS.mkdir(parents=True, exist_ok=True)

# --- Utility ---

def sha1(s: str) -> str:
    return hashlib.sha1(s.encode('utf-8', errors='ignore')).hexdigest()

def sha256(s: str) -> str:
    return hashlib.sha256(s.encode('utf-8', errors='ignore')).hexdigest()

def normalize_url(u: str) -> str:
    p = urlparse(u)
    # 標準化: フラグメント除去、スキーム小文字、ホスト小文字
    p = p._replace(scheme=p.scheme.lower(), netloc=p.netloc.lower(), fragment='')
    # クエリの順序はそのまま（ブログはクエリ少ないことが多い）
    return urlunparse(p)

def read_config():
    if CFG.exists():
        return yaml.safe_load(CFG.read_text())
    return {
        'user_agent': 'TabiroBot/0.1',
        'timeout_sec': 20,
        'sleep_sec': 2,
        'max_retries': 3,
        'respect_robots': True,
        'accept_languages': 'ja, en;q=0.7',
    }

# --- robots.txt (簡易) ---
async def robots_disallow(client: httpx.AsyncClient, url: str, ua: str) -> bool:
    try:
        p = urlparse(url)
        robots_url = f"{p.scheme}://{p.netloc}/robots.txt"
        r = await client.get(robots_url, timeout=10)
        if r.status_code != 200:
            return False
        disallows = []
        curr_agent = None
        for line in r.text.splitlines():
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            if line.lower().startswith('user-agent:'):
                curr_agent = line.split(':',1)[1].strip()
            elif line.lower().startswith('disallow:') and (curr_agent == '*' or (ua and curr_agent and curr_agent.lower() in ua.lower())):
                path = line.split(':',1)[1].strip()
                if path:
                    disallows.append(path)
        path = urlparse(url).path
        return any(path.startswith(d) for d in disallows)
    except Exception:
        return False

# --- fetch ---
async def fetch_html(client: httpx.AsyncClient, url: str, sleep_sec: int, max_retries: int) -> str:
    key = sha1(url)
    cache_path = CACHE / f"{key}.html"
    if cache_path.exists():
        return cache_path.read_text(errors='ignore')

    last_exc = None
    for attempt in range(1, max_retries+1):
        try:
            res = await client.get(url, timeout=client.timeout)
            if res.status_code == 200 and res.text.strip():
                html = res.text
                cache_path.write_text(html)
                time.sleep(sleep_sec)
                return html
            else:
                last_exc = RuntimeError(f"HTTP {res.status_code}")
        except Exception as e:
            last_exc = e
        # backoff
        time.sleep(sleep_sec * attempt)
    raise last_exc

# --- parse helpers ---

def get_canonical(soup: BeautifulSoup, url: str) -> str:
    link = soup.find('link', rel=lambda v: v and 'canonical' in v)
    if link and link.get('href'):
        return normalize_url(link['href'])
    return normalize_url(url)

def extract_jsonld(soup: BeautifulSoup):
    out = {}
    for tag in soup.find_all('script', type=lambda v: v and 'ld+json' in v):
        try:
            data = json.loads(tag.string or '{}')
        except Exception:
            continue
        candidates = []
        if isinstance(data, dict):
            candidates = [data]
        elif isinstance(data, list):
            candidates = data
        for obj in candidates:
            t = obj.get('@type')
            if not t:
                continue
            types = t if isinstance(t, list) else [t]
            if any(tt in ['Article','BlogPosting'] for tt in types):
                out['title'] = out.get('title') or obj.get('headline') or obj.get('name')
                out['author'] = out.get('author') or (obj.get('author',{}) or {}).get('name') if isinstance(obj.get('author'), dict) else obj.get('author')
                out['published'] = out.get('published') or obj.get('datePublished')
                out['modified']  = out.get('modified')  or obj.get('dateModified')
                out['cover']     = out.get('cover')     or (obj.get('image',{}) if isinstance(obj.get('image'), dict) else obj.get('image'))
                out['keywords']  = out.get('keywords')  or obj.get('keywords')
    return out


def extract_og(soup: BeautifulSoup):
    meta = {}
    for m in soup.find_all('meta'):
        prop = m.get('property') or m.get('name')
        if not prop:
            continue
        prop = prop.lower()
        content = m.get('content')
        if not content:
            continue
        if prop in ['og:title','twitter:title']:
            meta.setdefault('title', content)
        elif prop in ['og:description','twitter:description','description']:
            meta.setdefault('description', content)
        elif prop in ['og:image','twitter:image']:
            meta.setdefault('image', content)
        elif prop in ['article:published_time']:
            meta.setdefault('published', content)
        elif prop in ['article:modified_time','og:updated_time']:
            meta.setdefault('modified', content)
    return meta


def parse_datetime(val: str):
    if not val:
        return None
    try:
        dt = dateparser.parse(val)
        if not dt:
            return None
        # ISO8601文字列
        return dt.isoformat()
    except Exception:
        return None


def build_excerpt(text: str, max_chars: int = 400) -> str:
    t = re.sub(r"\s+", " ", (text or '').strip())
    return t[:max_chars]


def normalize_text(t: str) -> str:
    # 句点・改行を整えつつ、日本語を壊さない最小正規化
    t = t.replace('\r', '\n')
    t = re.sub(r"\n{3,}", "\n\n", t)
    t = re.sub(r"[\t\x0b\x0c]+", " ", t)
    t = re.sub(r" \n", "\n", t)
    return t.strip()


def extract_images(soup: BeautifulSoup, og_image: str | None, limit: int = 3):
    urls = []
    if og_image:
        urls.append(og_image)
    for img in soup.find_all('img'):
        src = img.get('src') or img.get('data-src')
        if src and src not in urls:
            urls.append(src)
        if len(urls) >= limit:
            break
    return urls[:limit]

# --- trafilatura wrappers ---

def extract_with_trafilatura(html: str, url: str):
    # テキスト
    txt = trafilatura.extract(html, url=url, include_comments=False, include_tables=False, include_links=False)
    # HTML（簡易）
    html_clean = trafilatura.extract(html, url=url, output_format='xml', include_comments=False)
    return (txt or ''), (html_clean or '')

# --- main ---
# 先頭付近で追加
import argparse  # 将来オプション増やすなら。最小なら不要
import asyncio

async def main():
    cfg = read_config()
    headers = {
        'User-Agent': cfg.get('user_agent','TabiroBot/0.1'),
        'Accept-Language': cfg.get('accept_languages','ja, en;q=0.7'),
    }

    timeout = httpx.Timeout(cfg.get('timeout_sec',20))
    records = []  # ← 追加：ここに記事を貯める

    async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
        urls = [normalize_url(u.strip()) for u in URLS.read_text().splitlines() if u.strip()]
        for url in tqdm(urls, desc='fetching'):
            # robots 確認
            if cfg.get('respect_robots', True):
                if await robots_disallow(client, url, headers['User-Agent']):
                    print(f"[skip robots] {url}")
                    continue

            html = await fetch_html(client, url, cfg.get('sleep_sec',2), cfg.get('max_retries',3))

            soup = BeautifulSoup(html, 'lxml')
            canonical = get_canonical(soup, url)
            domain = urlparse(canonical).netloc

            meta_ld = extract_jsonld(soup)
            meta_og = extract_og(soup)

            title = meta_ld.get('title') or meta_og.get('title') or (soup.title.string.strip() if soup.title and soup.title.string else None)
            published = parse_datetime(meta_ld.get('published') or meta_og.get('published'))
            modified  = parse_datetime(meta_ld.get('modified') or meta_og.get('modified'))

            txt, html_clean = extract_with_trafilatura(html, canonical)
            txt = normalize_text(txt)
            excerpt = build_excerpt(txt)

            cover = None
            ldimg = meta_ld.get('cover')
            if isinstance(ldimg, str):
                cover = ldimg
            elif isinstance(ldimg, dict):
                cover = ldimg.get('url')
            elif isinstance(ldimg, list) and ldimg:
                cover = ldimg[0] if isinstance(ldimg[0], str) else (ldimg[0].get('url') if isinstance(ldimg[0], dict) else None)
            cover = cover or meta_og.get('image')

            images = extract_images(soup, cover, limit=3)
            tags = []
            kw = meta_ld.get('keywords')
            if isinstance(kw, str):
                tags = [t.strip() for t in kw.split(',') if t.strip()]
            elif isinstance(kw, list):
                tags = [str(t).strip() for t in kw if str(t).strip()]
            for a in soup.select('a[rel~=\"tag\"]'):
                t = a.get_text(strip=True)
                if t and t not in tags:
                    tags.append(t)

            content_hash = 'sha256:' + sha256(txt or (html_clean or ''))

            record = {
                'source': {
                    'domain': domain,
                    'name'  : domain,
                    'lang'  : 'ja',
                    'rss_url': None,
                },
                'article': {
                    'title': title or '(no title)',
                    'canonical_url': canonical,
                    'excerpt': excerpt,
                    'body_text': txt,
                    'body_html': html_clean,
                    'cover_image_url': cover,
                    'author_name': meta_ld.get('author'),
                    'published_at': published,
                    'updated_at': modified,
                    'content_hash': content_hash,
                },
                'images': [
                    {'image_url': u, 'alt': None, 'position': i}
                    for i, u in enumerate(images)
                ],
                'tags': tags,
            }

            # ここで書かずに貯める
            records.append(record)

    # ループが終わってから JSON（配列）で一発保存
    out_json = SEED / 'articles.json'  # 好きなパスに
    out_json.parent.mkdir(parents=True, exist_ok=True)
    with out_json.open('w', encoding='utf-8') as f:
        json.dump(records, f, ensure_ascii=False, indent=2)
    print('wrote', out_json)


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        sys.exit(130)

