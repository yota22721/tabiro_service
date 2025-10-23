// app/page.tsx
'use client'

import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import ArticleCards, { type Article } from './components/ArticleCards'

type ApiListResponse<T> = {
  items: T[]
  page: number
  per_page: number
  total: number
  total_pages: number
}

export default function Page() {
  const sp = useSearchParams()

  // URLクエリ読み取り
  const page = Math.max(1, Number(sp.get('page') ?? 1))
  const perPage = Math.min(48, Math.max(1, Number(sp.get('per_page') ?? 12)))
  const region = sp.get('region') ?? ''
  const country_code = sp.get('country_code') ?? ''
  const city = sp.get('city') ?? ''

  // 画面状態
  const [items, setItems] = useState<Article[]>([])
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // APIクエリ
  const apiQuery = useMemo(() => {
    const q = new URLSearchParams()
    q.set('page', String(page))
    q.set('per_page', String(perPage))
    q.set('is_visible', 'true')
    if (region) q.set('region', region)
    if (country_code) q.set('country_code', country_code)
    if (city) q.set('city', city)
    return q.toString()
  }, [page, perPage, region, country_code, city])

  // データ取得（CSR）
  useEffect(() => {
    const controller = new AbortController()
    ;(async () => {
      setLoading(true)
      setError(null)
      try {
        const res = await fetch(`/api/articles?${apiQuery}`, {
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!res.ok) throw new Error(`Failed: ${res.status}`)
        const json = (await res.json()) as ApiListResponse<Article>
        setItems(json.items)
        setTotal(json.total)
        setTotalPages(json.total_pages)
      } catch (e: any) {
        if (e.name !== 'AbortError') setError(e.message ?? 'Error')
      } finally {
        setLoading(false)
      }
    })()
    return () => controller.abort()
  }, [apiQuery])

  // ページング用リンク生成
  const baseQuery: Record<string, string> = {}
  if (perPage) baseQuery.per_page = String(perPage)
  if (region) baseQuery.region = region
  if (country_code) baseQuery.country_code = country_code
  if (city) baseQuery.city = city

  const prevQuery = { ...baseQuery, page: String(Math.max(1, page - 1)) }
  const nextQuery = { ...baseQuery, page: String(Math.min(totalPages, page + 1)) }
  const toHref = (q: Record<string, string>) => `/?${new URLSearchParams(q).toString()}`

  return (
    <div className="min-h-screen">
      {/* Header */}
      <header className="site-header">
        <div className="container flex items-center justify-between py-3">
          <Link href="/" className="brand">Tabiro</Link>
          <nav className="main-nav">
            <Link className="nav-link" href="/news">ニュース</Link>
            <Link className="nav-link" href="/series">連載</Link>
            <Link className="nav-link" href="/guides">ガイド</Link>
            <Link className="nav-link" href="/reviews">レビュー</Link>
          </nav>
        </div>
      </header>

      {/* Sub header（検索 + ドロップダウン2つ + ボタン） */}
      <div className="subheader">
        <div className="container grid grid-cols-1 md:grid-cols-4 gap-3">
          <input
            type="search"
            placeholder="例：バンコク 格安 屋台 / 台湾 秘境"
            className="input"
            aria-label="サイト内検索"
          />
          <select className="select" defaultValue={region} aria-label="地域フィルタ">
            <option value="">地域：すべて</option>
            <option value="asia">アジア</option>
            <option value="europe">ヨーロッパ</option>
            <option value="north-america">北米</option>
            <option value="latin-america">中南米</option>
            <option value="middle-east-africa">中東・アフリカ</option>
          </select>
          <select className="select" aria-label="予算フィルタ" defaultValue="">
            <option value="">予算：指定なし</option>
            <option value="~30000">〜¥30,000</option>
            <option value="~60000">〜¥60,000</option>
            <option value="~100000">〜¥100,000</option>
          </select>
          <button className="btn">検索</button>
        </div>
      </div>

      {/* Content：左レール / 中央カード / 右レール */}
      <main className="container grid grid-cols-1 lg:grid-cols-12 gap-6 py-6">
        {/* Left rail */}
        <aside className="hidden lg:block lg:col-span-2">
          <div className="sticky top-20 space-y-2 text-sm">
            <button type="button" className="pill-link">最新</button>
            <button type="button" className="pill-link">格安テク</button>
            <button type="button" className="pill-link">ローカル飯</button>
            <button type="button" className="pill-link">ユニーク体験</button>
            <button type="button" className="pill-link">交通攻略</button>
          </div>
        </aside>

        {/* Main feed */}
        <section className="lg:col-span-7 space-y-6">
          {loading && <div className="meta-small">Loading...</div>}
          {error && <div className="meta-small text-red-600">Error: {error}</div>}
          {!loading && !error && <ArticleCards items={items} />}

          {/* Pagination */}
          <div className="flex justify-center items-center gap-2 pt-2">
            {page > 1 ? (
              <Link className="btn" href={toHref(prevQuery)}>前へ</Link>
            ) : (
              <span className="btn pointer-events-none opacity-50" aria-disabled="true">前へ</span>
            )}
            <span className="meta-small">ページ {page} / {totalPages}</span>
            {page < totalPages ? (
              <Link className="btn" href={toHref(nextQuery)}>次へ</Link>
            ) : (
              <span className="btn pointer-events-none opacity-50" aria-disabled="true">次へ</span>
            )}
          </div>
          <div className="meta-small text-center">全 {total} 件</div>
        </section>

        {/* Right rail */}
        <aside className="lg:col-span-3 space-y-4">
          <section className="card p-4">
            <h3 className="h-heading mb-2">クイックフィルタ</h3>
            <div className="flex flex-wrap gap-2 text-xs">
              {['格安旅','LCC','ホステル','市場','ローカル線','ストリートフード','無料スポット'].map((t) => (
                <button key={t} className="tag" type="button">#{t}</button>
              ))}
            </div>
          </section>

          <section className="card p-4">
            <h3 className="h-heading mb-2">地域別</h3>
            <ul className="text-sm space-y-1">
              <li><Link className="link" href={{ pathname: '/', query: { region: 'asia' } }}>アジア</Link></li>
              <li><Link className="link" href={{ pathname: '/', query: { region: 'europe' } }}>ヨーロッパ</Link></li>
              <li><Link className="link" href={{ pathname: '/', query: { region: 'north-america' } }}>北米</Link></li>
              <li><Link className="link" href={{ pathname: '/', query: { region: 'latin-america' } }}>中南米</Link></li>
              <li><Link className="link" href={{ pathname: '/', query: { region: 'middle-east-africa' } }}>中東・アフリカ</Link></li>
            </ul>
          </section>

          <section className="card p-4">
            <h3 className="h-heading mb-2">実用リンク</h3>
            <ul className="text-sm space-y-1">
              <li>
                <a className="link" href="https://www.google.com/travel/flights" target="_blank" rel="noreferrer">
                  航空券の最安週の見つけ方
                </a>
              </li>
              <li>
                <a className="link" href="https://www.hostelworld.com/" target="_blank" rel="noreferrer">
                  ホステル選びのチェックリスト
                </a>
              </li>
              <li>
                <a className="link" href="https://www.youtube.com/results?search_query=street+food+hygiene" target="_blank" rel="noreferrer">
                  屋台での支払い＆衛生のコツ
                </a>
              </li>
            </ul>
          </section>
        </aside>
      </main>

      {/* Footer */}
      <footer className="site-footer">
        <div className="container py-8 text-sm text-stone-700">
          <p>© 2025 Tabiro</p>
        </div>
      </footer>
    </div>
  )
}
