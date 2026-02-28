import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PNG_FILE_PATH = path.join(__dirname, 'data', 'Asia2024.png');
const DB_FILE_PATH = path.join(__dirname, 'data', 'china_sqm.db');

// Accurate palette based on David Lorenz 2024 maps matching your image!
const PALETTE = [
  { rgb: [0, 0, 0], sqm: 22.0 }, // Zone 0 - Black
  { rgb: [34, 34, 34], sqm: 21.96 }, // Zone 1a - Dark Gray
  { rgb: [66, 66, 66], sqm: 21.91 }, // Zone 1b - Gray
  { rgb: [20, 47, 114], sqm: 21.85 }, // Zone 2a - Dark Blue
  { rgb: [33, 84, 216], sqm: 21.75 }, // Zone 2b - Blue
  { rgb: [15, 87, 20], sqm: 21.6 }, // Zone 3a - Dark Green
  { rgb: [31, 161, 42], sqm: 21.38 }, // Zone 3b - Green
  { rgb: [110, 100, 30], sqm: 21.08 }, // Zone 4a - Olive
  { rgb: [184, 166, 37], sqm: 20.7 }, // Zone 4b - Yellow
  { rgb: [191, 100, 30], sqm: 20.25 }, // Zone 5a - Brown/Orange
  { rgb: [253, 150, 80], sqm: 19.76 }, // Zone 5b - Orange
  { rgb: [251, 90, 73], sqm: 19.22 }, // Zone 6a - Red-Orange
  { rgb: [251, 153, 138], sqm: 18.66 }, // Zone 6b - Light Red
  { rgb: [160, 160, 160], sqm: 18.09 }, // Zone 7a - Light Gray
  { rgb: [242, 242, 242], sqm: -1 }, // Zone 7b - White (Ignore)
];

// Helper to find closest SQM from palette colors
function getSqmColorMatch(r, g, b) {
  let bestDist = Infinity;
  let bestSqm = -1;
  for (const p of PALETTE) {
    const dr = p.rgb[0] - r;
    const dg = p.rgb[1] - g;
    const db = p.rgb[2] - b;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      bestSqm = p.sqm;
    }
  }
  return bestSqm;
}

// Bounding box of Asia2024.png
const MIN_LAT = 5.0;
const MAX_LAT = 75.0;
const MIN_LNG = 60.0;
const MAX_LNG = 180.0;

// Filter bounding box for China to prune DB scale
const CHINA_MIN_LAT = 18.0;
const CHINA_MAX_LAT = 54.0;
const CHINA_MIN_LNG = 73.0;
const CHINA_MAX_LNG = 135.0;

async function run() {
  console.log('Reading full official Asia2024.png into memory...');
  if (fs.existsSync(DB_FILE_PATH)) fs.unlinkSync(DB_FILE_PATH);

  const db = await open({
    filename: DB_FILE_PATH,
    driver: sqlite3.Database,
  });

  await db.exec('PRAGMA synchronous = OFF;');
  await db.exec('PRAGMA journal_mode = MEMORY;');
  await db.exec(`
    CREATE TABLE sqm_data (
      lat REAL,
      lng REAL,
      sqm REAL
    );
  `);

  console.log('Parsing PNG pixels...');

  const pngParser = new PNG();
  fs.createReadStream(PNG_FILE_PATH)
    .pipe(pngParser)
    .on('parsed', async function () {
      let writtenPoints = 0;
      const width = this.width;
      const height = this.height;

      await db.exec('BEGIN TRANSACTION');
      const stmt = await db.prepare(
        'INSERT INTO sqm_data(lat, lng, sqm) VALUES(?, ?, ?)',
      );

      // The map is approx 14400x8400. That is 1/120 degrees per pixel.
      // We can sub-sample it slightly or dump all points.
      // Every 1 pixel is approx ~1km. We'll sample every 2 pixels to keep it fast and lean!
      const STEP_PIXELS = 2;

      for (let y = 0; y < height; y += STEP_PIXELS) {
        // Calculate true latitude for this row (top down)
        const lat = MAX_LAT - (y / height) * (MAX_LAT - MIN_LAT);
        if (lat < CHINA_MIN_LAT || lat > CHINA_MAX_LAT) continue;

        for (let x = 0; x < width; x += STEP_PIXELS) {
          const lng = MIN_LNG + (x / width) * (MAX_LNG - MIN_LNG);
          if (lng < CHINA_MIN_LNG || lng > CHINA_MAX_LNG) continue;

          const idx = (width * y + x) << 2;
          const r = this.data[idx];
          const g = this.data[idx + 1];
          const b = this.data[idx + 2];
          const a = this.data[idx + 3];

          if (a === 0) continue; // transparent pixel

          const sqm = getSqmColorMatch(r, g, b);

          if (sqm >= 18.0) {
            await stmt.run([
              parseFloat(lat.toFixed(4)),
              parseFloat(lng.toFixed(4)),
              parseFloat(sqm.toFixed(2)),
            ]);
            writtenPoints++;
          }
        }

        if (y % 1000 === 0) {
          console.log(
            `Processed up to Y=${y}/${height}... Found ${writtenPoints} dark spots`,
          );
        }
      }

      await db.exec('COMMIT');

      console.log('Creating DB Spatial Indexes...');
      await db.exec('CREATE INDEX idx_lat_lng ON sqm_data(lat, lng)');
      await db.exec('CREATE INDEX idx_sqm ON sqm_data(sqm)');

      console.log(
        `Done! Ingested ${writtenPoints} ultra-accurate authentic dark spots from David Lorenz Asia map.`,
      );
      process.exit(0);
    });
}
run();
