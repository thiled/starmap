import express from 'express';
import cors from 'cors';
import { PNG } from 'pngjs';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());

const PNG_FILE_PATH = path.join(__dirname, 'data', 'Asia2024.png');
const DB_FILE_PATH = path.join(__dirname, 'data', 'china_sqm.db');

let pngData = null;
let pngWidth = 14400;
let pngHeight = 8400;
let db = null;

const MIN_LAT = 5.0;
const MAX_LAT = 75.0;
const MIN_LNG = 60.0;
const MAX_LNG = 180.0;

const PALETTE = [
  { rgb: [0, 0, 0], sqm: 22.0 },
  { rgb: [34, 34, 34], sqm: 21.96 },
  { rgb: [66, 66, 66], sqm: 21.91 },
  { rgb: [20, 47, 114], sqm: 21.85 },
  { rgb: [33, 84, 216], sqm: 21.75 },
  { rgb: [15, 87, 20], sqm: 21.6 },
  { rgb: [31, 161, 42], sqm: 21.38 },
  { rgb: [110, 100, 30], sqm: 21.08 },
  { rgb: [184, 166, 37], sqm: 20.7 },
  { rgb: [191, 100, 30], sqm: 20.25 },
  { rgb: [253, 150, 80], sqm: 19.76 },
  { rgb: [251, 90, 73], sqm: 19.22 },
  { rgb: [251, 153, 138], sqm: 18.66 },
  { rgb: [160, 160, 160], sqm: 18.09 },
  { rgb: [242, 242, 242], sqm: 15.0 }, // Zone 7b - White
];

function getSqmColorMatch(r, g, b) {
  let bestDist = Infinity;
  let bestSqm = 15;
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

async function loadLightPollutionMap() {
  try {
    if (!fs.existsSync(PNG_FILE_PATH)) {
      console.warn(`WARNING: Asia2024.png not found at ${PNG_FILE_PATH}`);
      return;
    }

    console.log('Loading PNG light pollution true-color data into memory...');
    const buffer = fs.readFileSync(PNG_FILE_PATH);
    pngData = PNG.sync.read(buffer);
    pngWidth = pngData.width;
    pngHeight = pngData.height;

    console.log(`PNG loaded successfully! Bound 15 unique color palettes.`);
  } catch (error) {
    console.error('Error loading PNG:', error);
  }
}

app.get('/api/sqm', async (req, res) => {
  const { lat, lng } = req.query;

  if (!lat || !lng) {
    return res.status(400).json({ error: 'Missing lat or lng parameters' });
  }

  const latitude = parseFloat(lat);
  const longitude = parseFloat(lng);

  if (!pngData) {
    return res.status(503).json({
      error: 'PNG data not loaded.',
      mock_sqm: (20.0 + Math.random() * 2).toFixed(2),
    });
  }

  try {
    if (
      longitude < MIN_LNG ||
      longitude > MAX_LNG ||
      latitude < MIN_LAT ||
      latitude > MAX_LAT
    ) {
      return res.json({
        sqm: 15.0,
        note: 'Out of Asia bounds',
      });
    }

    const pixelX = Math.floor(
      ((longitude - MIN_LNG) / (MAX_LNG - MIN_LNG)) * pngWidth,
    );
    const pixelY = Math.floor(
      ((MAX_LAT - latitude) / (MAX_LAT - MIN_LAT)) * pngHeight,
    );

    if (pixelX >= 0 && pixelX < pngWidth && pixelY >= 0 && pixelY < pngHeight) {
      const idx = (pngWidth * pixelY + pixelX) << 2;
      const r = pngData.data[idx];
      const g = pngData.data[idx + 1];
      const b = pngData.data[idx + 2];
      const a = pngData.data[idx + 3];

      let sqm = 15.0; // Assume bright default
      if (a > 0) {
        sqm = getSqmColorMatch(r, g, b);
      }

      return res.json({
        lat: latitude,
        lng: longitude,
        sqm: parseFloat(sqm.toFixed(2)),
      });
    }

    res.json({ sqm: 15.0, note: 'Out of map boundaries' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error while reading PNG' });
  }
});

// Serve PNG tiles to frontend Leaflet mapping exactly Web Mercator to Plate Carrée
app.get('/api/tiles/:z/:x/:y.png', (req, res) => {
  const z = parseInt(req.params.z);
  const x = parseInt(req.params.x);
  const y = parseInt(req.params.y);

  if (!pngData) {
    return res.status(503).send('Not ready');
  }

  const width = 256;
  const height = 256;
  const outPng = new PNG({ width, height });

  function tile2lat(ty, tz) {
    const n = Math.PI - (2.0 * Math.PI * ty) / Math.pow(2.0, tz);
    return (180.0 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  function tile2lng(tx, tz) {
    return (tx / Math.pow(2.0, tz)) * 360.0 - 180.0;
  }

  const MAX_LAT_CLIP = tile2lat(y, z);
  const MIN_LAT_CLIP = tile2lat(y + 1, z);
  const MIN_LNG_CLIP = tile2lng(x, z);
  const MAX_LNG_CLIP = tile2lng(x + 1, z);

  // Quick bounding box rejection
  if (
    MIN_LAT_CLIP > MAX_LAT ||
    MAX_LAT_CLIP < MIN_LAT ||
    MAX_LNG_CLIP < MIN_LNG ||
    MIN_LNG_CLIP > MAX_LNG
  ) {
    for (let i = 0; i < outPng.data.length; i++) outPng.data[i] = 0;
    res.setHeader('Content-Type', 'image/png');
    return outPng.pack().pipe(res);
  }

  for (let py = 0; py < height; py++) {
    const lat = tile2lat(y + py / 256.0, z);
    const srcY = Math.floor(
      ((MAX_LAT - lat) / (MAX_LAT - MIN_LAT)) * pngHeight,
    );

    for (let px = 0; px < width; px++) {
      const lng = tile2lng(x + px / 256.0, z);
      const srcX = Math.floor(
        ((lng - MIN_LNG) / (MAX_LNG - MIN_LNG)) * pngWidth,
      );

      const outIdx = (width * py + px) << 2;
      outPng.data[outIdx + 3] = 0; // Default transparent

      if (srcX >= 0 && srcX < pngWidth && srcY >= 0 && srcY < pngHeight) {
        const inIdx = (pngWidth * srcY + srcX) << 2;
        const a = pngData.data[inIdx + 3];

        if (a > 0) {
          outPng.data[outIdx] = pngData.data[inIdx]; // R
          outPng.data[outIdx + 1] = pngData.data[inIdx + 1]; // G
          outPng.data[outIdx + 2] = pngData.data[inIdx + 2]; // B
          outPng.data[outIdx + 3] = 160; // A (approx 63% opacity blur)
        }
      }
    }
  }

  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  outPng.pack().pipe(res);
});

// Calculate distance between two lat/lng points using Haversine formula
function getDistanceFromLatLonInKm(lat1, lon1, lat2, lon2) {
  const R = 6371; // Radius of the earth in km
  const dLat = (lat2 - lat1) * (Math.PI / 180);
  const dLon = (lon2 - lon1) * (Math.PI / 180);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * (Math.PI / 180)) *
      Math.cos(lat2 * (Math.PI / 180)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

app.get('/api/search_dark_spots', async (req, res) => {
  let { lat, lng, radius_km = 50, min_sqm = 21.0, limit = 10 } = req.query;

  if (!lat || !lng)
    return res.status(400).json({ error: 'Missing lat or lng' });
  if (!db)
    return res
      .status(503)
      .json({ error: 'Dark spot database not initialized yet.' });

  lat = parseFloat(lat);
  lng = parseFloat(lng);
  radius_km = parseFloat(radius_km);
  min_sqm = parseFloat(min_sqm);
  limit = parseInt(limit);

  // Rough bounding box for SQL pruning (1 deg lat ~ 111km)
  const latOffset = radius_km / 111.0;
  // Lng distance varies by latitude
  const lngOffset = radius_km / (111.0 * Math.cos(lat * (Math.PI / 180)));

  const minLat = lat - latOffset;
  const maxLat = lat + latOffset;
  const minLng = lng - lngOffset;
  const maxLng = lng + lngOffset;

  try {
    // Find fast within rough bounding box & SQM threshold
    const candidates = await db.all(
      `
            SELECT lat, lng, sqm 
            FROM sqm_data 
            WHERE 
                sqm >= ? 
                AND lat BETWEEN ? AND ? 
                AND lng BETWEEN ? AND ?
        `,
      [min_sqm, minLat, maxLat, minLng, maxLng],
    );

    // Filter exact distance via Haversine and sort
    const results = candidates
      .map((spot) => ({
        ...spot,
        distance_km: getDistanceFromLatLonInKm(lat, lng, spot.lat, spot.lng),
      }))
      .filter((spot) => spot.distance_km <= radius_km)
      .sort((a, b) => {
        // Since all candidates already meet the min_sqm threshold, we should group by distance
        // to ensure we provide the geometrically closest points to the routing engine.
        // The routing engine (frontend) will then calculate true drive times.
        if (Math.abs(a.distance_km - b.distance_km) < 5) {
          return b.sqm - a.sqm; // If almost same distance, prefer darker
        }
        return a.distance_km - b.distance_km; // Closest first
      })
      .slice(0, limit);

    res.json({ results });
  } catch (err) {
    console.error('Search API Error:', err);
    res.status(500).json({ error: 'Failed to search dark spots' });
  }
});

const PORT = 3001;
app.listen(PORT, async () => {
  console.log(`SQM API Server running on port ${PORT}`);

  if (fs.existsSync(DB_FILE_PATH)) {
    console.log('Connecting to valid SQLite SQLite DB for Fast Search...');
    db = await open({
      filename: DB_FILE_PATH,
      driver: sqlite3.Database,
    });
  } else {
    console.log(
      'WARNING: SQLite db not generated yet. Run process_png.js first for fast searches.',
    );
  }

  await loadLightPollutionMap();
});
