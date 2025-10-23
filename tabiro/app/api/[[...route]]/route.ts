// app/api/[[...route]]/route.ts
import { Hono } from 'hono'
import { handle } from 'hono/vercel'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { drizzle } from 'drizzle-orm/d1'
import { and, eq, sql, desc, SQL } from 'drizzle-orm'
import { z } from 'zod'

import {
  articles,
  sources,
  articleContents,
} from '@/db/schema'

export const dynamic = 'force-dynamic'

type Env = { DB: D1Database }
const app = new Hono<{ Bindings: Env }>().basePath('/api')

// ---------- DB helpers ----------
function getDb() {
  const { env } = getCloudflareContext<Env>()
  const d1 = env.DB
  const db = drizzle(d1)
  return { db, d1 }
}

// ---------- Zod: 型/バリデーション ----------
const PaginateQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(20),
})
const ArticlesQuery = PaginateQuery.extend({
  q: z.string().trim().min(1).optional(),          // FTS5(title+summary)
  is_visible: z.coerce.boolean().optional(),
  tag: z.string().trim().min(1).optional(),        // slug
  tag_id: z.string().trim().min(1).optional(),     // text ID
  country_code: z.string().trim().min(2).max(3).optional(),
  region: z.string().trim().optional(),
  city: z.string().trim().optional(),
  sort: z.enum(['new', 'popular']).default('new'),
  window_days: z.coerce.number().int().min(1).max(90).default(7),
})
const ClickBody = z.object({
  article_id: z.string().min(1),
  at: z.coerce.date().optional(),
})

function parseQuery<T extends z.ZodTypeAny>(schema: T, url: string) {
  const parsed = schema.safeParse(Object.fromEntries(new URL(url).searchParams))
  if (!parsed.success) return { ok: false as const, error: parsed.error.flatten() }
  return { ok: true as const, data: parsed.data as z.infer<T> }
}

// ---------- Routes ----------
app.get('/health', (c) => c.json({ ok: true, time: new Date().toISOString() }))

// GET /api/articles
app.get('/articles', async (c) => {
  const p = parseQuery(ArticlesQuery, c.req.url)
  if (!p.ok) return c.json({ error: p.error }, 400)
  const {
    page, per_page, q, is_visible, tag, tag_id,
    country_code, region, city, sort, window_days,
  } = p.data
  const offset = (page - 1) * per_page

  const { db, d1 } = getDb()

  // --- FTS / popular / tag フィルタあり → 生SQL ---
  if (q || sort === 'popular' || tag || tag_id) {
    const conds: string[] = []
    const bind: (string | number)[] = []

    if (typeof is_visible === 'boolean') { conds.push('a.is_visible = ?'); bind.push(is_visible ? 1 : 0) }
    if (country_code) { conds.push('a.country_code = ?'); bind.push(country_code) }
    if (region)       { conds.push('a.region = ?');       bind.push(region) }
    if (city)         { conds.push('a.city = ?');         bind.push(city) }

    let tagJoin = ''
    if (tag || tag_id) {
      tagJoin = `JOIN article_tags at ON at.article_id = a.id
                 JOIN tags t ON t.id = at.tag_id`
      if (tag_id) { conds.push('t.id = ?'); bind.push(tag_id) }
      if (tag)    { conds.push('t.slug = ?'); bind.push(tag) }
    }

    const ftsJoin = q ? `JOIN articles_fts fts ON fts.rowid = a.rowid AND articles_fts MATCH ?` : ''
    const ftsBind: string[] = q ? [q] : []

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
    const orderBy =
      sort === 'popular'
        ? `COALESCE(clicks_sum.clicks, 0) DESC, a.published_at DESC, a.id DESC`
        : `a.published_at DESC, a.id DESC`

    const popularJoin =
      sort === 'popular'
        ? `
          LEFT JOIN (
            SELECT article_id, SUM(clicks) AS clicks
              FROM clicks_agg
             WHERE bucket_start >= datetime('now', ?)
             GROUP BY article_id
          ) AS clicks_sum ON clicks_sum.article_id = a.id
        `
        : ''
    const popularBind: string[] = sort === 'popular' ? [`-${window_days} days`] : []

    const totalRow = await d1.prepare(
      `
      SELECT COUNT(*) AS cnt
        FROM articles a
        ${tagJoin}
        ${ftsJoin}
        ${where}
      `
    ).bind(...ftsBind, ...bind).first<{ cnt: number }>()
    const total = Number(totalRow?.cnt ?? 0)

    type ArticleListRow = {
      id: string; source_id: string; source_name: string;
      title: string; url: string; summary: string | null; cover_image_url: string | null;
      country_code: string | null; region: string | null; city: string | null;
      lang: string | null; word_count: number | null; quality_score: number | null;
      published_at: string | null; is_visible: number;
    }

    const rs = await d1.prepare(
      `
      SELECT
        a.id, a.source_id, s.name AS source_name,
        a.title, a.url, a.summary, a.cover_image_url,
        a.country_code, a.region, a.city,
        a.lang, a.word_count, a.quality_score,
        a.published_at, a.is_visible
      FROM articles a
      JOIN sources s ON s.id = a.source_id
      ${tagJoin}
      ${popularJoin}
      ${ftsJoin}
      ${where}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
      `
    ).bind(...popularBind, ...ftsBind, ...bind, per_page, offset).all<ArticleListRow>()

    return c.json({
      items: rs.results ?? [],
      page, per_page,
      total,
      total_pages: Math.max(1, Math.ceil(total / per_page)),
    })
  }

  // --- Drizzle ビルダ（schema.ts の camelCase に合わせる） ---
  const condParts: (SQL | undefined)[] = [
    typeof is_visible === 'boolean' ? eq(articles.isVisible, is_visible) : undefined,
    country_code ? eq(articles.countryCode, country_code) : undefined,
    region ? eq(articles.region, region) : undefined,
    city ? eq(articles.city, city) : undefined,
  ]
  const filters = condParts.filter((v): v is SQL => v !== undefined)

  const totalRow2 = filters.length
    ? await db.select({ cnt: sql<number>`count(*)` }).from(articles).where(and(...filters)).get()
    : await db.select({ cnt: sql<number>`count(*)` }).from(articles).get()

  const total = Number(totalRow2?.cnt ?? 0)

  // ★ rows 本体（constで固定し、whereは分岐で付ける）
  const rowsBase = db
    .select({
      id: articles.id,
      source_id: articles.sourceId,
      source_name: sources.name,
      title: articles.title,
      url: articles.url,
      summary: articles.summary,
      cover_image_url: articles.coverImageUrl,
      country_code: articles.countryCode,
      region: articles.region,
      city: articles.city,
      lang: articles.lang,
      word_count: articles.wordCount,
      quality_score: articles.qualityScore,
      published_at: articles.publishedAt,
      is_visible: articles.isVisible,
    })
    .from(articles)
    .innerJoin(sources, eq(articles.sourceId, sources.id))

  // where は分岐で注入（rowsBaseはconstのまま）
  const rowsBuilder = filters.length ? rowsBase.where(and(...filters)) : rowsBase

  const rows = await rowsBuilder
    .orderBy(desc(articles.publishedAt), desc(articles.id))
    .limit(per_page)
    .offset(offset)
    .all()

  return c.json({
    items: rows,
    page, per_page,
    total,
    total_pages: Math.max(1, Math.ceil(total / per_page)),
  })
})

// GET /api/articles/:id
app.get('/articles/:id', async (c) => {
  const id = c.req.param('id')
  if (!id) return c.json({ error: 'invalid id' }, 400)

  const { db, d1 } = getDb()

  const article = await db
    .select({
      id: articles.id,
      source_id: articles.sourceId,               // ← camelCase
      source_name: sources.name,
      title: articles.title,
      url: articles.url,
      summary: articles.summary,
      cover_image_url: articles.coverImageUrl,
      author_name: articles.authorName,           // ← authorName
      lang: articles.lang,
      word_count: articles.wordCount,
      country_code: articles.countryCode,
      region: articles.region,
      city: articles.city,
      quality_score: articles.qualityScore,
      published_at: articles.publishedAt,
      created_at: articles.createdAt,
      updated_at: articles.updatedAt,
      is_visible: articles.isVisible,
    })
    .from(articles)
    .innerJoin(sources, eq(articles.sourceId, sources.id))
    .where(eq(articles.id, id))
    .get()

  if (!article) return c.json({ error: 'not found' }, 404)

  const content = await db
    .select({
      body_text: articleContents.bodyText,        // ← bodyText
      body_html: articleContents.bodyHtml,        // ← bodyHtml
      content_hash: articleContents.contentHash,  // ← contentHash
      created_at: articleContents.createdAt,
      updated_at: articleContents.updatedAt,
    })
    .from(articleContents)
    .where(eq(articleContents.articleId, id))     // ← articleId
    .get()

  type TagRow = { id: string; slug: string; label: string; category: string }
  const tagRows = await d1.prepare(
    `
    SELECT t.id, t.slug, t.label, t.category
      FROM article_tags at
      JOIN tags t ON t.id = at.tag_id
     WHERE at.article_id = ?
     ORDER BY t.category, t.slug
    `
  ).bind(id).all<TagRow>()

  return c.json({
    article,
    content: content ?? null,
    tags: tagRows.results ?? [],
  })
})

// GET /api/search?q=...&page=1&per_page=20 （FTS5）
app.get('/search', async (c) => {
  const p = parseQuery(PaginateQuery.extend({ q: z.string().trim().min(1) }), c.req.url)
  if (!p.ok) return c.json({ error: p.error }, 400)
  const { q, page, per_page } = p.data as { q: string; page: number; per_page: number }
  const offset = (page - 1) * per_page

  const { d1 } = getDb()

  const totalRow = await d1.prepare(
    `
    SELECT COUNT(*) AS cnt
      FROM articles a
      JOIN articles_fts fts ON fts.rowid = a.rowid AND articles_fts MATCH ?
     WHERE a.is_visible = 1
    `
  ).bind(q).first<{ cnt: number }>()
  const total = Number(totalRow?.cnt ?? 0)

  type SearchRow = {
    id: string; source_id: string;
    title: string; url: string; summary: string | null; cover_image_url: string | null;
    country_code: string | null; region: string | null; city: string | null;
    published_at: string | null; is_visible: number;
  }

  const rs = await d1.prepare(
    `
    SELECT a.id, a.source_id, a.title, a.url, a.summary, a.cover_image_url,
           a.country_code, a.region, a.city, a.published_at, a.is_visible
      FROM articles a
      JOIN articles_fts fts ON fts.rowid = a.rowid AND articles_fts MATCH ?
     WHERE a.is_visible = 1
     ORDER BY bm25(articles_fts) ASC, a.published_at DESC
     LIMIT ? OFFSET ?
    `
  ).bind(q, per_page, offset).all<SearchRow>()

  return c.json({
    items: rs.results ?? [],
    page, per_page,
    total,
    total_pages: Math.max(1, Math.ceil(total / per_page)),
  })
})

// GET /api/rankings/trending?window_days=7&limit=20
app.get('/rankings/trending', async (c) => {
  const u = new URL(c.req.url)
  const windowDays = Math.max(1, Number(u.searchParams.get('window_days') ?? 7))
  const limit = Math.min(100, Math.max(1, Number(u.searchParams.get('limit') ?? 20)))
  const { d1 } = getDb()

  type TrendRow = {
    id: string; source_id: string; title: string; url: string; summary: string | null;
    cover_image_url: string | null; country_code: string | null; region: string | null; city: string | null;
    published_at: string | null; is_visible: number; clicks: number | null;
  }

  const rs = await d1.prepare(
    `
    WITH recent AS (
      SELECT article_id, SUM(clicks) AS clicks
        FROM clicks_agg
       WHERE bucket_start >= datetime('now', ?)
       GROUP BY article_id
    )
    SELECT a.id, a.source_id, a.title, a.url, a.summary, a.cover_image_url,
           a.country_code, a.region, a.city, a.published_at, a.is_visible,
           COALESCE(r.clicks, 0) AS clicks
      FROM articles a
      LEFT JOIN recent r ON r.article_id = a.id
     WHERE a.is_visible = 1
     ORDER BY COALESCE(r.clicks, 0) DESC, a.published_at DESC
     LIMIT ?
    `
  ).bind(`-${windowDays} days`, limit).all<TrendRow>()

  return c.json({ items: rs.results ?? [], window_days: windowDays, limit })
})

// POST /api/clicks  （clicks_agg をUPSERT）
app.post('/clicks', async (c) => {
  const json: unknown = await c.req.json().catch(() => null)
  const parsed = ClickBody.safeParse(json)
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400)

  const { article_id, at } = parsed.data
  const d = at ?? new Date()
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const bucket = day.toISOString().slice(0, 19) + 'Z'

  const { d1 } = getDb()
  await d1.prepare(
    `
    INSERT INTO clicks_agg (article_id, bucket_start, clicks)
    VALUES (?, ?, 1)
    ON CONFLICT(article_id, bucket_start)
    DO UPDATE SET clicks = clicks + 1
    `
  ).bind(article_id, bucket).run()

  return c.json({ ok: true })
})

export const GET = handle(app)
export const POST = handle(app)
export const OPTIONS = handle(app)
