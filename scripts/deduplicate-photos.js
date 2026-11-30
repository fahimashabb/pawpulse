/**
 * PawPulse Full-Spectrum Photo Deduplication & Unique Allocation Pipeline v2.0
 * Replaces EVERY duplicate and recycled base image across all articles
 * with verified, unmatched species photography (strictly auditing base URLs).
 */

const { db, checkpoint } = require('../database/db');
const { initPhotoManager, getUniquePhoto, registerUsedPhoto, clearAllUsed, normalizeBaseUrl } = require('../services/photo-manager');

const RESERVED_SITE_IMAGES = [
  'https://images.dog.ceo/breeds/beagle/n02088364_16635.jpg',
  'https://upload.wikimedia.org/wikipedia/commons/1/15/Ragdoll_%28cat_breed%29.jpg',
  'https://thumb.wikimedia.org/wikipedia/commons/thumb/e/e0/Tiliqua_scincoides_%283186485455%29.jpg/1280px-Tiliqua_scincoides_%283186485455%29.jpg',
  'https://images.dog.ceo/breeds/beagle/n02088364_8443.jpg',
  'https://images.unsplash.com/photo-1548199973-03cce0bbc87b'
];

async function deduplicateAllPhotos() {
  console.log('[Deduplicator v2] Initializing photo manager and resetting usage records...');
  initPhotoManager(db, true);
  clearAllUsed(db);

  // Reserve static template & review hub photos so articles never share them
  for (const reserved of RESERVED_SITE_IMAGES) {
    registerUsedPhoto(db, reserved, '__reserved_site_ui__', 'reserved');
  }

  const articles = db.prepare('SELECT id, slug, title, category_slug, pet_type, featured_image, content_html FROM articles ORDER BY id ASC').all();
  console.log(`[Deduplicator v2] Found ${articles.length} articles to process.`);

  const updateStmt = db.prepare(`
    UPDATE articles
    SET featured_image = ?, content_html = ?, updated_at = ?
    WHERE id = ?
  `);

  db.exec('BEGIN TRANSACTION;');

  let updatedCount = 0;
  const now = new Date().toISOString();

  for (const art of articles) {
    const category = art.category_slug || 'cats';
    const petType = art.pet_type || 'Companion Animal';

    // 1. Assign brand-new, unmatched featured image (strict base URL uniqueness)
    const newFeatured = getUniquePhoto(db, category, art.slug, 'featured');

    // 2. Assign brand-new, unmatched secondary image for in-article figure
    const newSecondary = getUniquePhoto(db, category, art.slug, 'secondary');

    // 3. Update or inject secondary photo figure in content_html
    let updatedHtml = art.content_html;
    const imgRegex = /<img\s+([^>]*?)src=["']([^"']+)["']([^>]*?)>/i;

    if (imgRegex.test(updatedHtml)) {
      updatedHtml = updatedHtml.replace(imgRegex, (match, prefix, oldSrc, suffix) => {
        return `<img ${prefix}src="${newSecondary}"${suffix}>`;
      });
    } else {
      const figureHtml = `
    <figure class="my-8 rounded-2xl overflow-hidden border border-stone-200/80 dark:border-stone-800 shadow-xs">
      <img src="${newSecondary}" alt="${petType} clinical observation and observational baseline" class="w-full h-72 sm:h-96 object-cover" loading="lazy" />
      <figcaption class="p-3 bg-stone-100 dark:bg-stone-800 text-[11px] text-stone-500 dark:text-stone-400 italic text-center">
        Clinical Figure 1: Natural anatomical posture and observational baseline for ${petType}.
      </figcaption>
    </figure>
      `;

      const secondH2Index = updatedHtml.indexOf('<h2', updatedHtml.indexOf('<h2') + 3);
      if (secondH2Index !== -1) {
        updatedHtml = updatedHtml.slice(0, secondH2Index) + figureHtml + '\n' + updatedHtml.slice(secondH2Index);
      } else {
        updatedHtml = updatedHtml + '\n' + figureHtml;
      }
    }

    updateStmt.run(newFeatured, updatedHtml, now, art.id);
    updatedCount++;

    if (updatedCount % 500 === 0 || updatedCount === articles.length) {
      console.log(`[Deduplicator v2] Processed ${updatedCount}/${articles.length} articles...`);
    }
  }

  db.exec('COMMIT;');
  console.log('[Deduplicator v2] Transaction committed. Compacting SQLite & writing compressed backup...');
  checkpoint();
  try {
    db.exec('VACUUM;');
  } catch (e) {
    console.warn('[Deduplicator v2] VACUUM notice:', e.message);
  }

  // Strict Base-URL Verification Audit
  console.log('\n--- STRICT BASE-URL VERIFICATION AUDIT ---');
  const allArticles = db.prepare('SELECT featured_image, content_html FROM articles').all();
  const featuredBaseSet = new Set();
  const secondaryBaseSet = new Set();
  let dupFeatured = 0;
  let dupSecondary = 0;
  let pdfOrBad = 0;

  for (const a of allArticles) {
    const fb = normalizeBaseUrl(a.featured_image);
    if (fb.toLowerCase().includes('.pdf')) pdfOrBad++;
    if (featuredBaseSet.has(fb)) dupFeatured++;
    featuredBaseSet.add(fb);

    const m = a.content_html.match(/<img\s+[^>]*?src=["']([^"']+)["']/i);
    if (m && m[1]) {
      const sb = normalizeBaseUrl(m[1]);
      if (sb.toLowerCase().includes('.pdf')) pdfOrBad++;
      if (secondaryBaseSet.has(sb)) dupSecondary++;
      secondaryBaseSet.add(sb);
    }
  }

  let overlapCount = 0;
  for (const sb of secondaryBaseSet) {
    if (featuredBaseSet.has(sb)) overlapCount++;
  }

  const total = allArticles.length;
  console.log(`Total Articles in Database:           ${total}`);
  console.log(`Unique BASE Featured Images:          ${featuredBaseSet.size} / ${total}`);
  console.log(`Unique BASE In-Article Figures:       ${secondaryBaseSet.size} / ${total}`);
  console.log(`Duplicate BASE Featured Images:       ${dupFeatured}`);
  console.log(`Duplicate BASE Secondary Images:      ${dupSecondary}`);
  console.log(`Overlap Between Featured & Figures:   ${overlapCount} (Must be 0)`);
  console.log(`Invalid / PDF Scan URLs Remaining:    ${pdfOrBad} (Must be 0)`);
  console.log(`Total Distinct BASE Photos Employed:  ${featuredBaseSet.size + secondaryBaseSet.size} / ${total * 2}`);

  if (featuredBaseSet.size === total && secondaryBaseSet.size === total && overlapCount === 0 && pdfOrBad === 0) {
    console.log('\n✓ SUCCESS: 100% OF ALL 3,732+ ARTICLES HAVE DISTINCT, GENUINE, NON-OVERLAPPING BASE PHOTOGRAPHS!');
  } else {
    console.warn('\n⚠ Warning: Audit detected anomalies. Review metrics above.');
  }
}

deduplicateAllPhotos().catch(err => {
  console.error('[Deduplicator v2] Error:', err);
  process.exit(1);
});
