import * as GeoTIFF from 'geotiff';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TIF_FILE_PATH = path.join(__dirname, 'data', 'light_pollution.tif');
const DB_FILE_PATH = path.join(__dirname, 'data', 'china_sqm.db');

// China Bounding Box (Approximate to limit parsing)
// latitude: 18° to 54° N
// longitude: 73° to 135° E
const CHINA_MIN_LAT = 18.0;
const CHINA_MAX_LAT = 54.0;
const CHINA_MIN_LNG = 73.0;
const CHINA_MAX_LNG = 135.0;

// Step size (subsampling to avoid billion-row DB).
// The raw VIIRS is 15 arc-second (approx 500 meters at equator).
// To keep DB size manageable, we can take a sample every ~2.5km or ~5km
// Let's sample every 5 pixels (~2.5km)
const STEP_PIXELS = 5;

// Radiance to SQM calculation (matches server.js)
function calculateSQM(pixelValue) {
  if (pixelValue <= 0) return 22.0;
  const artificial_radiance = pixelValue;
  const natural_background = 0.25;
  const total_radiance = artificial_radiance + natural_background;
  let sqm = 22.0 - 2.5 * Math.log10(total_radiance / natural_background);
  return Math.max(13.0, Math.min(22.0, sqm));
}

async function convertTiffToSqlite() {
  console.log('Starting GeoTIFF to SQLite conversion for China region...');
  console.log(`Resolution step size: 1 point every ${STEP_PIXELS} pixels.`);

  // 1. Initialize SQLite Database
  if (fs.existsSync(DB_FILE_PATH)) {
    fs.unlinkSync(DB_FILE_PATH);
  }
  const db = await open({
    filename: DB_FILE_PATH,
    driver: sqlite3.Database,
  });

  await db.exec(`
        CREATE TABLE sqm_data (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            lat REAL,
            lng REAL,
            sqm REAL
        );
        -- Indexes for ultra fast spatial bounding box and SQM value queries
        CREATE INDEX idx_lat_lng ON sqm_data(lat, lng);
        CREATE INDEX idx_sqm ON sqm_data(sqm);
    `);

  // 2. Open GeoTIFF 11G file
  console.log('Reading GeoTIFF Metadata...');
  const tiff = await GeoTIFF.fromFile(TIF_FILE_PATH);
  const image = await tiff.getImage();

  const tiffWidth = image.getWidth();
  const tiffHeight = image.getHeight();
  const [minX, minY, maxX, maxY] = image.getBoundingBox();

  console.log(
    `TIFF Global Bounds: Lng[${minX}, ${maxX}], Lat[${minY}, ${maxY}]`,
  );
  console.log(`TIFF Dimensions: ${tiffWidth} x ${tiffHeight}`);

  // Map China geographic bounds to TIFF pixel indices
  const startX = Math.max(
    0,
    Math.floor(((CHINA_MIN_LNG - minX) / (maxX - minX)) * tiffWidth),
  );
  const endX = Math.min(
    tiffWidth,
    Math.floor(((CHINA_MAX_LNG - minX) / (maxX - minX)) * tiffWidth),
  );

  // Y axis goes from maxY to minY
  const startY = Math.max(
    0,
    Math.floor(((maxY - CHINA_MAX_LAT) / (maxY - minY)) * tiffHeight),
  );
  const endY = Math.min(
    tiffHeight,
    Math.floor(((maxY - CHINA_MIN_LAT) / (maxY - minY)) * tiffHeight),
  );

  console.log(
    `Cropped China Pixel Area: X[${startX}-${endX}], Y[${startY}-${endY}]`,
  );

  // We will read the TIFF in medium-sized "window" blocks to prevent Out Of Memory
  const BLOCK_SIZE = 500; // 500x500 pixels per block memory read
  let processedPoints = 0;
  let writtenPoints = 0;
  let lastCommitPoints = 0;

  await db.exec('BEGIN TRANSACTION');
  const stmt = await db.prepare(
    'INSERT INTO sqm_data (lat, lng, sqm) VALUES (?, ?, ?)',
  );

  for (let currentY = startY; currentY < endY; currentY += BLOCK_SIZE) {
    for (let currentX = startX; currentX < endX; currentX += BLOCK_SIZE) {
      const windowEndX = Math.min(currentX + BLOCK_SIZE, endX);
      const windowEndY = Math.min(currentY + BLOCK_SIZE, endY);

      // Read 500x500 block lazily, but with a PADDING to overlap and see adjacent city lights!
      const RADIUS = 40; // Approx 20km skyglow bleed radius
      const PADDING = RADIUS;

      const readStartX = Math.max(0, currentX - PADDING);
      const readStartY = Math.max(0, currentY - PADDING);
      const readEndX = Math.min(tiffWidth, windowEndX + PADDING);
      const readEndY = Math.min(tiffHeight, windowEndY + PADDING);

      const rasters = await image.readRasters({
        window: [readStartX, readStartY, readEndX, readEndY],
      });
      const dataView = rasters[0];
      const readWidth = readEndX - readStartX;
      const readHeight = readEndY - readStartY;

      const blockWidth = windowEndX - currentX;
      const blockHeight = windowEndY - currentY;

      const offsetX = currentX - readStartX;
      const offsetY = currentY - readStartY;

      // Iterate through pixels inside this block in STEP_PIXELS increments
      for (let by = 0; by < blockHeight; by += STEP_PIXELS) {
        for (let bx = 0; bx < blockWidth; bx += STEP_PIXELS) {
          const globalX = currentX + bx;
          const globalY = currentY + by;

          const localX = offsetX + bx;
          const localY = offsetY + by;

          let val = dataView[localY * readWidth + localX];
          // Skip if no data or corrupt
          if (val === undefined || isNaN(val)) continue;
          if (val < 0) val = 0;

          // --- FAST ATMOSPHERIC SKYGLOW KERNEL ---
          // Calculates how much light pollution from nearby cities bleeds into this pixel's sky
          let skyglow_radiance = 0;
          const SEARCH_STEP = 5; // skip pixels to speed up convolution

          for (
            let sy = Math.max(0, localY - RADIUS);
            sy <= Math.min(readHeight - 1, localY + RADIUS);
            sy += SEARCH_STEP
          ) {
            for (
              let sx = Math.max(0, localX - RADIUS);
              sx <= Math.min(readWidth - 1, localX + RADIUS);
              sx += SEARCH_STEP
            ) {
              if (sx === localX && sy === localY) continue;
              const s_val = dataView[sy * readWidth + sx];
              if (s_val > 0.5) {
                // Only cities/bright lights matter for long-range glow
                const distSq =
                  (sx - localX) * (sx - localX) + (sy - localY) * (sy - localY);
                if (distSq <= RADIUS * RADIUS) {
                  // Inverse square law proxy for atmospheric scatter
                  // Multiplier calibrates bleed intensity
                  skyglow_radiance += (s_val / distSq) * 1.5;
                }
              }
            }
          }

          // Total observed radiance = ground direct + scattered skyglow
          const total_effective_radiance = val + skyglow_radiance;
          const sqm = calculateSQM(total_effective_radiance);

          if (sqm >= 18.0) {
            const lng = minX + (globalX / tiffWidth) * (maxX - minX);
            const lat = maxY - (globalY / tiffHeight) * (maxY - minY);

            await stmt.run([
              parseFloat(lat.toFixed(4)),
              parseFloat(lng.toFixed(4)),
              parseFloat(sqm.toFixed(2)),
            ]);
            writtenPoints++;
          }
          processedPoints++;
        }
      }

      // Periodically commit to DB so it doesn't crash
      if (processedPoints - lastCommitPoints >= 50000) {
        console.log(
          `Processed ${processedPoints} pixels, Found ${writtenPoints} dark spots...`,
        );
        lastCommitPoints = processedPoints;
        await db.exec('COMMIT');
        await db.exec('BEGIN TRANSACTION');
      }
    }
  }

  await db.exec('COMMIT');
  await stmt.finalize();
  await db.close();

  console.log(
    `Done! Created SQLite database matching ${writtenPoints} dark spots (SQM >= 18) in China.`,
  );
}

convertTiffToSqlite().catch(console.error);
