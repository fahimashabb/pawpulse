const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');

const dbPath = path.join(__dirname, 'pawpulse.db');
const db = new DatabaseSync(dbPath);

// Initialize schema
db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS articles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    meta_title TEXT,
    meta_description TEXT NOT NULL,
    category_slug TEXT NOT NULL,
    pet_type TEXT NOT NULL,
    content_html TEXT NOT NULL,
    excerpt TEXT NOT NULL,
    featured_image TEXT NOT NULL,
    author_name TEXT NOT NULL DEFAULT 'Dr. Julian Vance, DVM',
    author_role TEXT NOT NULL DEFAULT 'Veterinary Behavior Specialist',
    author_avatar TEXT DEFAULT 'https://images.unsplash.com/photo-1622253692010-333f2da6031d?w=150&auto=format&fit=crop&q=80',
    reviewer_name TEXT DEFAULT 'Dr. Elena Rostova, DVM, DACVB',
    reading_time_minutes INTEGER DEFAULT 5,
    views INTEGER DEFAULT 0,
    is_featured INTEGER DEFAULT 0,
    is_popular INTEGER DEFAULT 0,
    schema_type TEXT DEFAULT 'Article',
    faqs_json TEXT DEFAULT '[]',
    how_to_json TEXT DEFAULT '[]',
    tags TEXT DEFAULT '[]',
    published_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_articles_slug ON articles(slug);
  CREATE INDEX IF NOT EXISTS idx_articles_category ON articles(category_slug);
  CREATE INDEX IF NOT EXISTS idx_articles_published ON articles(published_at DESC);
  CREATE INDEX IF NOT EXISTS idx_articles_popular ON articles(is_popular, views DESC);
  CREATE INDEX IF NOT EXISTS idx_articles_pet ON articles(pet_type);

  CREATE TABLE IF NOT EXISTS publishing_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    articles_count INTEGER NOT NULL,
    status TEXT NOT NULL,
    details TEXT
  );

  CREATE TABLE IF NOT EXISTS newsletter_subscribers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    pet_type TEXT DEFAULT 'all',
    source TEXT DEFAULT 'website',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_subscribers_email ON newsletter_subscribers(email);
`);

// Self-healing / Auto-restoration from compressed or uncompressed backup if database is ever empty
try {
  const countRow = db.prepare('SELECT COUNT(*) as count FROM articles').get();
  if (countRow.count === 0) {
    const gzBackupPath = path.join(__dirname, 'articles_backup.json.gz');
    const jsonBackupPath = path.join(__dirname, 'articles_backup.json');
    let data = null;
    if (fs.existsSync(gzBackupPath)) {
      console.log('[Database] Empty database detected. Restoring from articles_backup.json.gz...');
      data = JSON.parse(zlib.gunzipSync(fs.readFileSync(gzBackupPath)).toString('utf8'));
    } else if (fs.existsSync(jsonBackupPath)) {
      console.log('[Database] Empty database detected. Restoring from articles_backup.json...');
      data = JSON.parse(fs.readFileSync(jsonBackupPath, 'utf8'));
    }
    if (data) {
      if (data.articles && data.articles.length > 0) {
        db.exec('BEGIN TRANSACTION;');
        const stmt = db.prepare(`
          INSERT INTO articles (
            id, slug, title, meta_title, meta_description, category_slug, pet_type,
            content_html, excerpt, featured_image, author_name, author_role,
            author_avatar, reviewer_name, reading_time_minutes, views,
            is_featured, is_popular, schema_type, faqs_json, how_to_json,
            tags, published_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const a of data.articles) {
          stmt.run(
            a.id, a.slug, a.title, a.meta_title, a.meta_description, a.category_slug, a.pet_type,
            a.content_html, a.excerpt, a.featured_image, a.author_name, a.author_role,
            a.author_avatar, a.reviewer_name, a.reading_time_minutes, a.views,
            a.is_featured, a.is_popular, a.schema_type, a.faqs_json, a.how_to_json,
            a.tags, a.published_at, a.updated_at
          );
        }
        if (data.logs && data.logs.length > 0) {
          const logStmt = db.prepare(`
            INSERT INTO publishing_logs (id, timestamp, articles_count, status, details)
            VALUES (?, ?, ?, ?, ?)
          `);
          for (const l of data.logs) {
            logStmt.run(l.id, l.timestamp, l.articles_count, l.status, l.details);
          }
        }
        db.exec('COMMIT;');
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        console.log(`[Database] Successfully auto-restored ${data.articles.length} articles!`);
      }
    }
  }
} catch (restoreErr) {
  console.warn('[Database] Auto-restore notice:', restoreErr.message);
}

module.exports = {
  db,
  
  // Article Queries
  getAllArticles(limit = 100, offset = 0) {
    const stmt = db.prepare(`
      SELECT * FROM articles 
      ORDER BY datetime(published_at) DESC 
      LIMIT ? OFFSET ?
    `);
    return stmt.all(limit, offset);
  },

  getArticleCount() {
    const stmt = db.prepare(`SELECT COUNT(*) as count FROM articles`);
    return stmt.get().count;
  },

  getArticleBySlug(slug) {
    const stmt = db.prepare(`SELECT * FROM articles WHERE slug = ?`);
    return stmt.get(slug);
  },

  incrementViews(slug) {
    const stmt = db.prepare(`UPDATE articles SET views = views + 1 WHERE slug = ?`);
    stmt.run(slug);
  },

  getPopularArticles(limit = 6) {
    const stmt = db.prepare(`
      SELECT * FROM articles 
      ORDER BY is_popular DESC, views DESC, datetime(published_at) DESC 
      LIMIT ?
    `);
    return stmt.all(limit);
  },

  getFeaturedArticles(limit = 4) {
    const stmt = db.prepare(`
      SELECT * FROM articles 
      WHERE is_featured = 1 
      ORDER BY datetime(published_at) DESC 
      LIMIT ?
    `);
    const featured = stmt.all(limit);
    if (featured.length < limit) {
      // Fallback to latest if not enough featured
      const fallbackStmt = db.prepare(`
        SELECT * FROM articles 
        ORDER BY datetime(published_at) DESC 
        LIMIT ?
      `);
      return fallbackStmt.all(limit);
    }
    return featured;
  },

  getArticlesByCategory(categorySlug, limit = 50, offset = 0) {
    const stmt = db.prepare(`
      SELECT * FROM articles 
      WHERE category_slug = ? 
      ORDER BY datetime(published_at) DESC 
      LIMIT ? OFFSET ?
    `);
    return stmt.all(categorySlug, limit, offset);
  },

  getCategoryArticleCount(categorySlug) {
    const stmt = db.prepare(`SELECT COUNT(*) as count FROM articles WHERE category_slug = ?`);
    return stmt.get(categorySlug).count;
  },

  searchArticles(query, limit = 50) {
    const wildcard = `%${query.toLowerCase()}%`;
    const stmt = db.prepare(`
      SELECT * FROM articles 
      WHERE lower(title) LIKE ? 
         OR lower(excerpt) LIKE ? 
         OR lower(content_html) LIKE ? 
         OR lower(pet_type) LIKE ?
         OR lower(tags) LIKE ?
      ORDER BY 
        CASE 
          WHEN lower(title) LIKE ? THEN 1
          WHEN lower(pet_type) LIKE ? THEN 2
          ELSE 3
        END,
        datetime(published_at) DESC
      LIMIT ?
    `);
    return stmt.all(wildcard, wildcard, wildcard, wildcard, wildcard, wildcard, wildcard, limit);
  },

  getRelatedArticles(categorySlug, currentSlug, limit = 4) {
    const stmt = db.prepare(`
      SELECT * FROM articles 
      WHERE category_slug = ? AND slug != ? 
      ORDER BY datetime(published_at) DESC 
      LIMIT ?
    `);
    return stmt.all(categorySlug, currentSlug, limit);
  },

  insertArticle(article) {
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO articles (
        slug, title, meta_title, meta_description, category_slug, pet_type,
        content_html, excerpt, featured_image, author_name, author_role,
        author_avatar, reviewer_name, reading_time_minutes, views,
        is_featured, is_popular, schema_type, faqs_json, how_to_json,
        tags, published_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?
      )
    `);

    return stmt.run(
      article.slug,
      article.title,
      article.meta_title || article.title,
      article.meta_description,
      article.category_slug,
      article.pet_type,
      article.content_html,
      article.excerpt,
      article.featured_image,
      article.author_name || 'Dr. Julian Vance, DVM',
      article.author_role || 'Veterinary Behavior Specialist',
      article.author_avatar || 'https://images.unsplash.com/photo-1622253692010-333f2da6031d?w=150&auto=format&fit=crop&q=80',
      article.reviewer_name || 'Dr. Elena Rostova, DVM, DACVB',
      article.reading_time_minutes || 5,
      article.views || Math.floor(Math.random() * 2500) + 120,
      article.is_featured ? 1 : 0,
      article.is_popular ? 1 : 0,
      article.schema_type || 'Article',
      typeof article.faqs_json === 'string' ? article.faqs_json : JSON.stringify(article.faqs_json || []),
      typeof article.how_to_json === 'string' ? article.how_to_json : JSON.stringify(article.how_to_json || []),
      typeof article.tags === 'string' ? article.tags : JSON.stringify(article.tags || []),
      article.published_at || new Date().toISOString(),
      article.updated_at || new Date().toISOString()
    );
  },

  logPublishing(articlesCount, status, details) {
    const stmt = db.prepare(`
      INSERT INTO publishing_logs (timestamp, articles_count, status, details)
      VALUES (?, ?, ?, ?)
    `);
    return stmt.run(new Date().toISOString(), articlesCount, status, details);
  },

  getRecentLogs(limit = 20) {
    const stmt = db.prepare(`
      SELECT * FROM publishing_logs 
      ORDER BY datetime(timestamp) DESC 
      LIMIT ?
    `);
    return stmt.all(limit);
  },

  getSearchIndex() {
    const stmt = db.prepare(`
      SELECT slug, title, pet_type, category_slug, featured_image, excerpt, reading_time_minutes, published_at
      FROM articles 
      ORDER BY datetime(published_at) DESC
    `);
    return stmt.all();
  },

  addSubscriber(email, petType = 'all', source = 'website') {
    try {
      const stmt = db.prepare(`
        INSERT INTO newsletter_subscribers (email, pet_type, source, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET pet_type = excluded.pet_type
      `);
      stmt.run(email.toLowerCase().trim(), petType, source, new Date().toISOString());
      return { success: true };
    } catch (err) {
      console.warn('[Database] Add subscriber error:', err.message);
      return { success: false, error: err.message };
    }
  },

  getSubscribersCount() {
    try {
      const row = db.prepare('SELECT COUNT(*) as count FROM newsletter_subscribers').get();
      return row ? row.count : 0;
    } catch {
      return 0;
    }
  },

  checkpoint() {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      try {
        const gzBackupPath = path.join(__dirname, 'articles_backup.json.gz');
        const oldJsonPath = path.join(__dirname, 'articles_backup.json');
        const articles = db.prepare('SELECT * FROM articles').all();
        const logs = db.prepare('SELECT * FROM publishing_logs').all();
        const gz = zlib.gzipSync(JSON.stringify({ articles, logs }));
        fs.writeFileSync(gzBackupPath, gz);
        if (fs.existsSync(oldJsonPath)) fs.unlinkSync(oldJsonPath);
      } catch (backupErr) {
        console.warn('JSON backup write warning:', backupErr.message);
      }
      return true;
    } catch (err) {
      console.warn('SQLite checkpoint warning:', err.message);
      return false;
    }
  }
};
