抽出ロジックの要点（実装メモ）

HTMLキャッシュ: cache/{sha1(url)}.html に保存（再実行が安定）。

エンコーディング: chardet or charset_normalizer で推定→UTF-8化。

本文の見出し・箇条書きは body_html に残す（見やすさ目的）。

改行整形: 連続改行は最大2連まで、前後空白はトリム。

テーブル・地図・埋め込みは当面除去（シード段階はテキスト優先）。

危険要素除去: <script>, <style>, トラッキング系属性。

D1投入（方針）

一旦ローカルでSQL発行（sqlite3/better-sqlite3/Drizzle）→最終的にCF D1へHTTPで同期。

or 直接D1 HTTP（Drizzleの driver: "d1-http" を使う）

sources upsert（domainユニーク想定）

articles insert（canonical_urlユニークで衝突回避）

article_images / article_tags 複合ユニークを用意して多重挿入防止

品質チェックリスト（シード版）

 robots.txt・規約OK（スクレイピング/引用範囲）

 タイトル/URL/本文/画像/日付が埋まっているか

 excerpt が日本語として破綻してないか（絵文字/改行）

 published_at が妥当なISO8601か（年2000〜現在+1年以内）

 content_hash が記事ごとに固有

 同一URLの多重登録なし（ユニーク制約で検知）

 画像URLが404でない（HEADまたはGET 1つだけ確認）

ライセンス/引用の扱い（最初に決める）

本文全文は自サービスに“転載しない”（excerpt+抜粋、原典リンクを明示）。

画像は直リンク or サムネイル自前生成（サムネイル生成は後段、R2格納時に Cache-Control を長めに）。

必要なら掲載許可フォームを作る動線（後回しOK、運用ポリシーだけ先に文書化）。
