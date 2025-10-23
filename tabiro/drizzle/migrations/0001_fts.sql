-- 0001_fts.sql
-- 記事タイトル＆要約の全文検索
CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts
USING fts5(title, summary, content='articles', content_rowid='rowid');

-- articles と同期するトリガ
CREATE TRIGGER IF NOT EXISTS articles_ai AFTER INSERT ON articles BEGIN
  INSERT INTO articles_fts(rowid, title, summary)
  VALUES (new.rowid, new.title, new.summary);
END;

CREATE TRIGGER IF NOT EXISTS articles_au AFTER UPDATE ON articles BEGIN
  UPDATE articles_fts
    SET title=new.title, summary=new.summary
  WHERE rowid=new.rowid;
END;

CREATE TRIGGER IF NOT EXISTS articles_ad AFTER DELETE ON articles BEGIN
  DELETE FROM articles_fts WHERE rowid=old.rowid;
END;
