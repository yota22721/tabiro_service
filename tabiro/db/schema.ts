// schema.ts
import { sql } from 'drizzle-orm';
import {
  sqliteTable, text, integer, real,
  primaryKey, index, uniqueIndex
} from 'drizzle-orm/sqlite-core';
import { relations } from 'drizzle-orm';

// D1で安全なUTC現在時刻デフォルト（"YYYY-MM-DD HH:MM:SS" 形式）
const nowUtc = sql`CURRENT_TIMESTAMP`;

/* ========== sources（出典＝ブログ本体） ========== */
export const sources = sqliteTable(
  'sources',
  {
    id:        text('id').primaryKey(),             // UUID文字列推奨
    name:      text('name').notNull(),
    homeUrl:   text('home_url').notNull(),          // UNIQUE
    feedUrl:   text('feed_url'),
    language:  text('language'),
    countryCode: text('country_code'),
    isActive:  integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default(nowUtc),
    updatedAt: text('updated_at').notNull().default(nowUtc),
  },
  (table) => ({
    uqHomeUrl: uniqueIndex('uq_sources_home_url').on(table.homeUrl),
    idxActive: index('idx_sources_active').on(table.isActive),
  }),
);

export const sourcesRelations = relations(sources, ({ many }) => ({
  articles: many(articles),
}));

/* ========== articles（記事） ========== */
export const articles = sqliteTable(
  'articles',
  {
    id:           text('id').primaryKey(),
    sourceId:     text('source_id').notNull().references(() => sources.id, { onDelete: 'cascade' }),
    title:        text('title').notNull(),
    url:          text('url').notNull(),            // UNIQUE
    summary:      text('summary'),
    coverImageUrl: text('cover_image_url'),
    authorName:   text('author_name'),
    lang:         text('lang'),
    wordCount:    integer('word_count'),
    countryCode:  text('country_code'),
    region:       text('region'),
    city:         text('city'),
    isVisible:    integer('is_visible', { mode: 'boolean' }).notNull().default(true),
    qualityScore: real('quality_score'),
    publishedAt:  text('published_at'),             // ISO8601(UTC)文字列想定
    createdAt:    text('created_at').notNull().default(nowUtc),
    updatedAt:    text('updated_at').notNull().default(nowUtc),
  },
  (table) => ({
    uqArticleUrl: uniqueIndex('uq_articles_url').on(table.url),
    idxSource:    index('idx_articles_source').on(table.sourceId),
    idxVisible:   index('idx_articles_visible').on(table.isVisible),
    idxGeo:       index('idx_articles_geo').on(table.countryCode, table.region, table.city),
    idxPubAt:     index('idx_articles_published_at').on(table.publishedAt),
  }),
);

export const articleContents = sqliteTable(
  'article_contents',
  {
    // 記事1:1（記事が消えたら内容も消す）
    articleId: text('article_id')
      .primaryKey()
      .references(() => articles.id, { onDelete: 'cascade' }),

    bodyText:    text('body_text'),
    bodyHtml:    text('body_html'),
    contentHash: text('content_hash'),

    createdAt: text('created_at').notNull().default(nowUtc),
    updatedAt: text('updated_at').notNull().default(nowUtc),
  },
);

export const articleContentsRelations = relations(articleContents, ({ one }) => ({
  article: one(articles, {
    fields: [articleContents.articleId],
    references: [articles.id],
  }),
}));

export const articlesRelations = relations(articles, ({ one, many }) => ({
  source: one(sources, {
    fields: [articles.sourceId],
    references: [sources.id],
  }),
  articleTags: many(articleTags),
}));

/* ========== tags（スタイル/テーマ等のタグ） ========== */
export const TAG_CATEGORIES = ['style', 'theme', 'mood', 'audience', 'season'] as const;
export type TagCategory = typeof TAG_CATEGORIES[number];

export const tags = sqliteTable(
  'tags',
  {
    id:       text('id').primaryKey(),
    slug:     text('slug').notNull(),                 // UNIQUE（URLセーフ）
    label:    text('label').notNull(),
    category: text('category', { enum: TAG_CATEGORIES }).notNull(),
    createdAt: text('created_at').notNull().default(nowUtc),
  },
  (table) => ({
    uqTagSlug: uniqueIndex('uq_tags_slug').on(table.slug),
    idxTagCat: index('idx_tags_category').on(table.category),
  }),
);

export const tagsRelations = relations(tags, ({ many }) => ({
  articleTags: many(articleTags),
}));

/* ========== article_tags（記事×タグの中間） ========== */
export const articleTags = sqliteTable(
  'article_tags',
  {
    articleId: text('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    addedAt: text('added_at').notNull().default(nowUtc),
  },
  (table) => ({
    pk: primaryKey({ name: 'pk_article_tags', columns: [table.articleId, table.tagId] }),
    idxTagId: index('idx_article_tags_tag').on(table.tagId),
  }),
);

export const articleTagsRelations = relations(articleTags, ({ one }) => ({
  article: one(articles, { fields: [articleTags.articleId], references: [articles.id] }),
  tag:     one(tags,     { fields: [articleTags.tagId],     references: [tags.id] }),
}));

/* ========== clicks_agg（クリック集計：時間バケット） ========== */
// 生ログはR2/Analytics Engineへ。ここは集計のみ（1時間バケット等）
export const clicksAgg = sqliteTable(
  'clicks_agg',
  {
    articleId:   text('article_id').notNull().references(() => articles.id, { onDelete: 'cascade' }),
    bucketStart: text('bucket_start').notNull(), // 例: '2025-09-20T21:00:00Z'
    clicks:      integer('clicks').notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({ name: 'pk_clicks_agg', columns: [table.articleId, table.bucketStart] }),
    idxBucket: index('idx_clicks_agg_bucket').on(table.bucketStart),
  }),
);

/* ========== 型エイリアス ========== */
export type InsertSource       = typeof sources.$inferInsert;
export type SelectSource       = typeof sources.$inferSelect;
export type InsertArticle      = typeof articles.$inferInsert;
export type SelectArticle      = typeof articles.$inferSelect;
export type InsertTag          = typeof tags.$inferInsert;
export type SelectTag          = typeof tags.$inferSelect;
export type InsertArticleTag   = typeof articleTags.$inferInsert;
export type SelectArticleTag   = typeof articleTags.$inferSelect;
export type InsertClicksAgg    = typeof clicksAgg.$inferInsert;
export type SelectClicksAgg    = typeof clicksAgg.$inferSelect;
