// app/components/ArticleCards.tsx
'use client'

export type Article = {
  id: string
  source_id: string
  source_name: string
  title: string
  url: string
  summary: string | null
  cover_image_url: string | null
  country_code: string | null
  region: string | null
  city: string | null
  lang: string | null
  word_count: number | null
  quality_score: number | null
  published_at: string | null
  is_visible: boolean | number
}

export default function ArticleCards({ items }: { items: Article[] }) {
  if (!items?.length) {
    return (
      <div className="card p-6 text-sm text-stone-600">
        まだ記事がありません。
      </div>
    )
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {items.map((a) => (
        <article key={a.id} className="card grid grid-cols-5 gap-3 overflow-hidden">
          <a href={a.url ?? '#'} target="_blank" rel="noreferrer" className="col-span-2 block">
              {a.cover_image_url ? (
                // シンプルな <img>（Next/Image未使用）
                <img
                  src={a.cover_image_url}
                  alt={a.title}
                  className="h-32 w-full object-cover"
                  loading="lazy"
                />
              ) : (
                <div className="h-32 w-full bg-stone-100" />
              )}
            </a>
          <div className="col-span-3 p-3">
            <a href={a.url ?? '#'} target="_blank" rel="noreferrer" className="block">
              <h3 className="h-heading mb-1">{a.title}</h3>
            </a>
            {a.summary && <p className="meta-excerpt">{a.summary}</p>}
            <div className="meta-row">
              <span>{a.region ?? a.country_code ?? '—'}</span>
              <span>・</span>
              <span>
                {a.published_at ? a.published_at.replaceAll('-', '/').slice(0, 10) : '—'}
              </span>
              <span>・</span>
              <span className="truncate">{a.source_name}</span>
            </div>
          </div>
        </article>
      ))}
    </div>
  )
}
