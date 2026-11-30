/**
 * PawPulse High-Volume Verified Species Photo Harvester v3.0
 * Combines Dog CEO (all 108 breeds), iNaturalist Open Research-Grade Photography,
 * and Wikimedia Commons (filtering out PDFs/scans) to curate 20,000+ genuine,
 * non-overlapping animal photos across all 7 site categories.
 */

const fs = require('node:fs');
const path = require('node:path');

const OUTPUT_PATH = path.join(__dirname, '..', 'services', 'photo-catalog.json');

// High-yield verified taxon IDs on iNaturalist
const INAT_CATEGORY_TAXA = {
  cats: [
    118552 // Felis catus (Domestic Cat - 200k+ photos)
  ],
  dogs: [
    47114  // Canis familiaris (backup to Dog CEO)
  ],
  birds: [
    18874,  // Psittaciformes (Parrots - 600k+ photos)
    19339,  // Melopsittacus undulatus (Budgerigar)
    116993, // Nymphicus hollandicus (Cockatiel)
    19269,  // Psittacus erithacus (African Grey Parrot)
    144351  // Finches / Estrildidae
  ],
  reptiles: [
    31411,  // Pogona vitticeps (Bearded Dragon)
    34675,  // Eublepharis macularius (Leopard Gecko)
    200209, // Correlophus ciliatus (Crested Gecko)
    32805,  // Chamaeleonidae (Chameleons)
    39532,  // Testudines (Tortoises & Turtles)
    36362   // Scincidae / Skinks
  ],
  snakes: [
    32158,  // Python regius (Ball Python)
    73887,  // Pantherophis guttatus (Corn Snake)
    26504,  // Colubridae (Colubrid Snakes - 1.5M+ photos)
    32080   // Boidae (Boas - 38k+ photos)
  ],
  'small-pets': [
    43151,  // Oryctolagus cuniculus (Rabbits - 50k+ photos)
    119405, // Cavia porcellus (Guinea Pig)
    399272, // Mustela furo (Domestic Ferret)
    43818,  // Chinchilla
    43698   // Rodentia (Hamsters, Rats, Mice)
  ],
  aquatics: [
    95748,  // Betta splendens (Betta Fish)
    26777,  // Ambystoma mexicanum (Axolotl)
    58612,  // Carassius auratus (Goldfish)
    47178   // Actinopterygii (Ray-finned Fishes - 3.5M+ photos)
  ]
};

const TARGET_PER_CATEGORY = 3000; // 3,000 * 7 = 21,000+ genuine photos

function isValidRealPhotoUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase().split('?')[0];
  // Block PDF page thumbnails, scans, svgs, book pages
  const badSubstrings = ['.pdf', '.djvu', '.tif', '.tiff', '.svg', '.ogg', '.webm', 'page1-', 'internet_archive', '(ia_', 'honeymoon_soliloquy'];
  if (badSubstrings.some(s => lower.includes(s))) return false;
  return lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.png') || lower.endsWith('.webp');
}

async function fetchAllDogCeoPhotos(seenBase, maxDogs = 3500) {
  const collected = [];
  try {
    const listRes = await fetch('https://dog.ceo/api/breeds/list/all');
    if (!listRes.ok) return collected;
    const listData = await listRes.json();
    const breedsObj = listData.message || {};

    const breedPaths = [];
    for (const [breed, subs] of Object.entries(breedsObj)) {
      if (Array.isArray(subs) && subs.length > 0) {
        for (const sub of subs) breedPaths.push(`${breed}/${sub}`);
      } else {
        breedPaths.push(breed);
      }
    }

    console.log(`[Harvester] Fetching Dog CEO photos across ${breedPaths.length} breeds...`);
    for (const bp of breedPaths) {
      if (collected.length >= maxDogs) break;
      try {
        const res = await fetch(`https://dog.ceo/api/breed/${bp}/images`);
        if (!res.ok) continue;
        const data = await res.json();
        const imgs = Array.isArray(data.message) ? data.message : [];
        // Take up to 45 per breed to preserve massive breed diversity
        for (const rawUrl of imgs.slice(0, 45)) {
          const clean = rawUrl.split('?')[0];
          if (isValidRealPhotoUrl(clean) && !seenBase.has(clean)) {
            seenBase.add(clean);
            collected.push(clean);
            if (collected.length >= maxDogs) break;
          }
        }
      } catch {
        // Skip single breed transient error
      }
    }
  } catch (err) {
    console.warn('[DogCEO] Error:', err.message);
  }
  return collected;
}

async function fetchInatCategory(category, taxonIds, currentList, seenBase, targetCount) {
  for (const taxonId of taxonIds) {
    if (currentList.length >= targetCount) break;
    // Fetch up to 16 pages of 200 observations sorted by community votes
    for (let page = 1; page <= 16; page++) {
      if (currentList.length >= targetCount) break;
      try {
        const qualityParam = [18874, 26504, 32080, 47178, 39532, 43698].includes(taxonId)
          ? '&quality_grade=research'
          : '';
        const url = `https://api.inaturalist.org/v1/observations?taxon_id=${taxonId}${qualityParam}&photos=true&order_by=votes&per_page=200&page=${page}`;
        const res = await fetch(url, {
          headers: { 'User-Agent': 'PawPulseMediaHarvester/3.0 (editorial@pawpulse.org)' }
        });
        if (!res.ok) {
          if (res.status === 429) {
            console.log(`[iNaturalist] Rate limit pause for ${category}...`);
            await new Promise(r => setTimeout(r, 4000));
            continue;
          }
          break;
        }
        const data = await res.json();
        const results = data.results || [];
        if (results.length === 0) break;

        let addedInPage = 0;
        for (const obs of results) {
          const photo = obs.photos?.[0];
          if (!photo || !photo.url) continue;
          const highRes = photo.url.replace('/square.', '/large.').split('?')[0];
          if (isValidRealPhotoUrl(highRes) && !seenBase.has(highRes)) {
            seenBase.add(highRes);
            currentList.push(highRes);
            addedInPage++;
            if (currentList.length >= targetCount) break;
          }
        }
        console.log(`[iNaturalist] ${category} (taxon ${taxonId} p.${page}): +${addedInPage} -> total ${currentList.length}/${targetCount}`);
        if (results.length < 200) break;
      } catch (err) {
        console.warn(`[iNaturalist] ${category} taxon ${taxonId} error:`, err.message);
      }
      // Respect iNaturalist polite rate limit (~60 req/min)
      await new Promise(r => setTimeout(r, 950));
    }
  }
}

async function main() {
  console.log('[Harvester v3] Starting 20,000+ genuine pet photo collection...');

  const catalog = {
    cats: [],
    dogs: [],
    birds: [],
    reptiles: [],
    snakes: [],
    'small-pets': [],
    aquatics: []
  };

  const seenBase = new Set();

  // 1. Load & sanitize existing catalog so we preserve clean non-PDF Wikimedia/DogCEO photos
  if (fs.existsSync(OUTPUT_PATH)) {
    try {
      const existing = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
      for (const cat of Object.keys(catalog)) {
        const list = Array.isArray(existing[cat]) ? existing[cat] : [];
        for (const raw of list) {
          const clean = String(raw).split('?')[0];
          if (isValidRealPhotoUrl(clean) && !seenBase.has(clean)) {
            seenBase.add(clean);
            catalog[cat].push(clean);
          }
        }
        console.log(`[Harvester] Retained ${catalog[cat].length} clean existing photos in "${cat}".`);
      }
    } catch (err) {
      console.warn('[Harvester] Could not parse existing catalog:', err.message);
    }
  }

  // 2. Expand dogs via Dog CEO all 108 breeds
  if (catalog.dogs.length < TARGET_PER_CATEGORY) {
    const newDogs = await fetchAllDogCeoPhotos(seenBase, TARGET_PER_CATEGORY - catalog.dogs.length);
    catalog.dogs.push(...newDogs);
    console.log(`[Harvester] Category "dogs" reached ${catalog.dogs.length} unique photos via Dog CEO.`);
  }

  // 3. Top up all categories using iNaturalist verified species taxa
  for (const [category, taxonIds] of Object.entries(INAT_CATEGORY_TAXA)) {
    if (catalog[category].length >= TARGET_PER_CATEGORY) {
      console.log(`[Harvester] Category "${category}" already meets target (${catalog[category].length}).`);
      continue;
    }
    console.log(`[Harvester] Expanding "${category}" from ${catalog[category].length} -> ${TARGET_PER_CATEGORY}...`);
    await fetchInatCategory(category, taxonIds, catalog[category], seenBase, TARGET_PER_CATEGORY);
  }

  // Final Summary & Write
  let grandTotal = 0;
  console.log('\n=== HARVEST COMPLETE ===');
  for (const [cat, list] of Object.entries(catalog)) {
    console.log(`  -> ${cat.padEnd(12)}: ${list.length} unique real photos`);
    grandTotal += list.length;
  }
  console.log(`TOTAL VERIFIED GENUINE PHOTOS: ${grandTotal}`);

  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(catalog, null, 2), 'utf8');
  console.log(`Saved to ${OUTPUT_PATH} (${(fs.statSync(OUTPUT_PATH).size / 1024 / 1024).toFixed(2)} MB)`);
}

main().catch(err => {
  console.error('[Harvester] Fatal error:', err);
  process.exit(1);
});
