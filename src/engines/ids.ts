/**
 * Every engine id the registry holds once `loadEngines()` has run, written out
 * so the config can check a queue's `engines` list at load (card v2) without
 * importing a recipe module: the registry fills itself only on those imports,
 * which happen after the config is read. This file imports nothing.
 *
 * test/engines-ids.test.ts pins it to `engineIds()` after `loadEngines()`, so a
 * recipe added without its id here, or an id here with no recipe, fails there.
 */
export const ENGINE_IDS: readonly string[] = [
  "assessor_lookup_md",
  "court_search_md",
  "google",
  "google_images",
  "google_videos",
  "ia_scholar",
  "license_search_md_physicians",
  "obituary_findagrave",
  "obituary_legacy",
  "obituary_tributearchive",
  "people_familytreenow",
  "people_fastpeoplesearch",
  "people_truepeoplesearch",
  "property_blockshopper",
  "quodb",
  "reverse_image_bing",
  "reverse_image_yandex",
  "tapesearch",
];

/**
 * Card L1b: each recipe's own cadence, written out for the config's check that a profile's `pacing.engines` override
 * is no looser than its recipe (except on the `google_product: search` profile). Pinned to the loaded recipes by
 * test/engines-ids.test.ts, both ways, as the ids are.
 */
export const ENGINE_CADENCES: Readonly<Record<string, { minGapMs: number; jitterMs: number; perHour: number; perDay: number }>> = {
  assessor_lookup_md: { minGapMs: 15000, jitterMs: 3000, perHour: 12, perDay: 100 },
  court_search_md: { minGapMs: 15000, jitterMs: 3000, perHour: 12, perDay: 100 },
  google: { minGapMs: 4000, jitterMs: 3000, perHour: 40, perDay: 300 },
  google_images: { minGapMs: 4000, jitterMs: 3000, perHour: 20, perDay: 150 },
  google_videos: { minGapMs: 4000, jitterMs: 3000, perHour: 40, perDay: 300 },
  ia_scholar: { minGapMs: 12000, jitterMs: 3000, perHour: 20, perDay: 200 },
  license_search_md_physicians: { minGapMs: 15000, jitterMs: 3000, perHour: 12, perDay: 100 },
  obituary_findagrave: { minGapMs: 10000, jitterMs: 2000, perHour: 12, perDay: 100 },
  obituary_legacy: { minGapMs: 10000, jitterMs: 2000, perHour: 12, perDay: 100 },
  obituary_tributearchive: { minGapMs: 10000, jitterMs: 2000, perHour: 12, perDay: 100 },
  people_familytreenow: { minGapMs: 10000, jitterMs: 2000, perHour: 12, perDay: 100 },
  people_fastpeoplesearch: { minGapMs: 10000, jitterMs: 2000, perHour: 12, perDay: 100 },
  people_truepeoplesearch: { minGapMs: 10000, jitterMs: 2000, perHour: 12, perDay: 100 },
  property_blockshopper: { minGapMs: 8000, jitterMs: 4000, perHour: 12, perDay: 100 },
  quodb: { minGapMs: 15000, jitterMs: 3000, perHour: 12, perDay: 100 },
  reverse_image_bing: { minGapMs: 4000, jitterMs: 3000, perHour: 20, perDay: 150 },
  reverse_image_yandex: { minGapMs: 4000, jitterMs: 3000, perHour: 20, perDay: 150 },
  tapesearch: { minGapMs: 8000, jitterMs: 3000, perHour: 30, perDay: 200 },
};
