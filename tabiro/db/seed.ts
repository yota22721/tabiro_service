// =============================
// ✦ db/seed.ts（JSON/NDJSON → SQL生成 → wrangler d1 で適用可能）
// =============================
/*
使い方（npm / npx 例）
-------------------------------------------------------------------
# 1) SQL だけ生成
npx tsx db/seed.ts --in ../crawler/seed/articles.json --out db/seed_import.sql

# 2) 直接ローカルD1へ適用（staging 環境の tabiro_1_dev に）
npx tsx db/seed.ts --in ../crawler/seed/articles.json --apply --db-name tabiro_1_dev --env staging --local

# 3) production 環境の tabiro_1 に（ローカル適用）
npx tsx db/seed.ts --in ../crawler/seed/articles.json --apply --db-name tabiro_1 --env production --local

# 4) NDJSON 入力も可
npx tsx db/seed.ts --in ../crawler/seed/articles.ndjson --apply --db-name tabiro_1_dev --env staging --local
-------------------------------------------------------------------
メモ:
- 実行ディレクトリは wrangler.jsonc がある Next.js プロジェクト直下を想定
- --db-name は wrangler.jsonc の "database_name" に一致（例: tabiro_1_dev / tabiro_1）
- --env は wrangler.jsonc の env 名（production / staging 等）
- --local を付けるとローカルD1（SQLite）に適用
*/

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { v5 as uuidv5 } from 'uuid';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

// 決定的UUID用のネームスペース（URL名前空間）
const NS_URL = uuidv5.URL;

// 文字列→SQL文字列リテラル用のエスケープ
function sqlLit(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  const s = String(v).replaceAll("'", "''");
  return `'${s}'`;
}

function toHomeUrlFromDomain(domain: string): string {
  if (/^https?:\/\//i.test(domain)) return domain;
  return `https://${domain}`;
}

function slugifyTag(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replaceAll(/[\s\u3000]+/g, '-')
    .replaceAll(/[^a-z0-9\-]/g, '-')
    .replaceAll(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function isLikelyNdjson(p: string): boolean {
  return p.endsWith('.ndjson');
}

// 入力の読み取り（JSON配列 or NDJSON）
async function readRecords(inputPath: string): Promise<any[]> {
  const abs = path.isAbsolute(inputPath) ? inputPath : path.resolve(__dirname, '..', inputPath);
  if (!fs.existsSync(abs)) throw new Error(`Input not found: ${abs}`);

  if (isLikelyNdjson(abs)) {
    const fileStream = fs.createReadStream(abs, 'utf-8');
    const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });
    const arr: any[] = [];
    for await (const line of rl) {
      const s = line.trim();
      if (!s) continue;
      arr.push(JSON.parse(s));
    }
    return arr;
  } else {
    const raw = fs.readFileSync(abs, 'utf-8');
    const j = JSON.parse(raw);
    if (Array.isArray(j)) return j;
    throw new Error('JSON must be an array when not using NDJSON');
  }
}

// レコード→SQL生成（Drizzle スキーマに合わせた INSERT）
function buildSql(records: any[]): string {
  const lines: string[] = [];
  //lines.push('BEGIN;');

  for (const rec of records) {
    const src  = rec.source || {};
    const art  = rec.article || {};
    const tags = Array.isArray(rec.tags) ? rec.tags : [];

    const domain = String(src.domain || '').trim();
    const homeUrl = toHomeUrlFromDomain(domain);
    const sourceId = uuidv5(homeUrl, NS_URL);

    const url = String(art.canonical_url || art.url || '').trim();
    const articleId = uuidv5(url, NS_URL);

    const title = art.title ?? '(no title)';
    const summary = art.excerpt ?? null;
    const cover = art.cover_image_url ?? null;
    const author = art.author_name ?? null;
    const lang = src.lang || art.lang || null;
    const publishedAt = art.published_at ?? null; // ISO8601
    const bodyText = art.body_text ?? null;
    const bodyHtml = art.body_html ?? null;
    const contentHash = art.content_hash ?? null;
    const wordCount = typeof bodyText === 'string' ? [...bodyText].length : null; // 文字数（日本語もOK）

    // sources（home_url UNIQUE）
    lines.push(
      `INSERT OR IGNORE INTO sources(id,name,home_url,feed_url,language,country_code,is_active) VALUES (` +
      `${sqlLit(sourceId)}, ${sqlLit(domain || homeUrl)}, ${sqlLit(homeUrl)}, NULL, ${sqlLit(lang)}, NULL, 1);`
    );

    // articles（url UNIQUE, 決定的ID）
    lines.push(
      `INSERT INTO articles(` +
      `id, source_id, title, url, summary, cover_image_url, author_name, lang, word_count, country_code, region, city, is_visible, quality_score, published_at` +
      `) VALUES (` +
      `${sqlLit(articleId)}, ${sqlLit(sourceId)}, ${sqlLit(title)}, ${sqlLit(url)}, ${sqlLit(summary)}, ${sqlLit(cover)}, ${sqlLit(author)}, ${sqlLit(lang)}, ${wordCount ?? 'NULL'}, NULL, NULL, NULL, 1, NULL, ${sqlLit(publishedAt)}` +
      `) ` +
      `ON CONFLICT(url) DO UPDATE SET ` +
      `title=excluded.title, summary=excluded.summary, cover_image_url=excluded.cover_image_url, author_name=excluded.author_name, lang=excluded.lang, word_count=excluded.word_count, published_at=excluded.published_at;`
    );

    // article_contents（1:1、存在すれば上書き）
    lines.push(
      `INSERT INTO article_contents(article_id, body_text, body_html, content_hash)` +
      ` VALUES (${sqlLit(articleId)}, ${sqlLit(bodyText)}, ${sqlLit(bodyHtml)}, ${sqlLit(contentHash)}) ` +
      `ON CONFLICT(article_id) DO UPDATE SET body_text=excluded.body_text, body_html=excluded.body_html, content_hash=excluded.content_hash, updated_at=(strftime('%Y-%m-%dT%H:%M:%fZ','now'));`
    );

    // tags / article_tags（暫定カテゴリ 'theme'）
    for (const t of tags) {
      const label = String(t).trim();
      if (!label) continue;
      const slug = slugifyTag(label);
      if (!slug) continue;
      const tagId = uuidv5(`tag:${slug}`, NS_URL);

      lines.push(
        `INSERT OR IGNORE INTO tags(id, slug, label, category) VALUES (` +
        `${sqlLit(tagId)}, ${sqlLit(slug)}, ${sqlLit(label)}, 'theme');`
      );
      lines.push(
        `INSERT OR IGNORE INTO article_tags(article_id, tag_id) VALUES (` +
        `${sqlLit(articleId)}, ${sqlLit(tagId)});`
      );
    }
  }

  //lines.push('COMMIT;');
  return lines.join('\n');
}

async function main() {
  // 引数処理
  const args = process.argv.slice(2);
  const getArg = (k: string, def?: string) => {
    const i = args.indexOf(k);
    if (i >= 0 && i + 1 < args.length) return args[i + 1];
    return def;
  };
  const hasFlag = (k: string) => args.includes(k);

  const input   = getArg('--in', '../crawler/seed/articles.json');
  const out     = getArg('--out');
  const apply   = hasFlag('--apply');

  // ★ 追加: wrangler 実行向けフラグ
  const dbName  = getArg('--db-name');             // 例: tabiro_1_dev / tabiro_1
  const envName = getArg('--env');                 // 例: staging / production
  const local   = hasFlag('--local');              // 付ければ --local を wrangler に渡す
  const remote  = hasFlag('--remote'); 
  const wrgBin  = getArg('--wrangler', 'wrangler');

  const records = await readRecords(input!);
  const sql = buildSql(records);

  // 出力先の決定
  const outPath = out ?? 'db/seed_import.sql';
  const outAbs = path.isAbsolute(outPath) ? outPath : path.resolve(__dirname, outPath);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, sql, 'utf-8');
  console.log('✔ wrote SQL:', outAbs);

  if (apply) {
    if (!dbName) {
      console.error('✖ --db-name が必要です（wrangler.jsonc の database_name と一致させてください）');
      process.exit(2);
    }
    if (local && remote) {
       console.error('✖ --local と --remote は同時に指定できません');
       process.exit(2);
     }

    // wrangler d1 execute <dbName> [--local] [--env <envName>] --file <outAbs>
    const argsExec = ['d1', 'execute', dbName];
    if (local) argsExec.push('--local');
    else if (remote) argsExec.push('--remote');
    if (envName) argsExec.push('--env', envName);
    argsExec.push('--file', outAbs);

    console.log('▶ running:', wrgBin, argsExec.join(' '));
    const r = spawnSync(wrgBin, argsExec, { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
    console.log('✔ applied to D1');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
