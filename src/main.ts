import './style.css';
import L from 'leaflet';
import { DarkSkyLocation } from './data';
import {
  fetchRoute,
  reverseGeocode,
  forwardGeocode,
  formatDuration,
  formatDistance,
  fetchDurationsMatrix,
  RouteResult,
} from './api';

// Fix Leaflet's default icon path issues in Vite
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';

delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconUrl: markerIcon,
  iconRetinaUrl: markerIcon2x,
  shadowUrl: markerShadow,
});

// Custom Icons
const createCustomIcon = (color: string) => {
  return L.divIcon({
    className: 'custom-div-icon',
    html: `<div style="background-color: ${color}; width: 14px; height: 14px; border-radius: 50%; border: 2px solid white; box-shadow: 0 0 10px ${color}"></div>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
};

const icons = {
  observatory: createCustomIcon('#38bdf8'), // Blue for observatories
  park: createCustomIcon('#10b981'), // Green for parks
  spot: createCustomIcon('#a855f7'), // Purple for scenic spots
  user: L.divIcon({
    className: 'user-marker',
    html: `<div style="background-color: #ef4444; width: 18px; height: 18px; border-radius: 50%; border: 3px solid white; box-shadow: 0 0 15px #ef4444; animation: pulse 2s infinite;"></div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  }),
};

// Application State
let map: L.Map;
let userMarker: L.Marker | null = null;
let currentRouteLayer: L.GeoJSON | null = null;

// DOM Elements
const locationInput = document.getElementById(
  'location-input',
) as HTMLInputElement;
const searchBtn = document.getElementById('search-btn') as HTMLButtonElement;
const locateBtn = document.getElementById('locate-btn') as HTMLButtonElement;
const statusMessage = document.getElementById(
  'status-message',
) as HTMLDivElement;
const resultCard = document.getElementById('result-card') as HTMLDivElement;
const loader = document.getElementById('loader') as HTMLDivElement;

const destNameEl = document.getElementById('destination-name') as HTMLElement;
const driveTimeEl = document.getElementById('drive-time') as HTMLElement;
const driveDistanceEl = document.getElementById(
  'drive-distance',
) as HTMLElement;
const sqmValueEl = document.getElementById('sqm-value') as HTMLElement;
const sqmSlider = document.getElementById('sqm-slider') as HTMLInputElement;
const sqmSliderValue = document.getElementById(
  'sqm-slider-value',
) as HTMLElement;

let localDarkSpotsLayers: L.LayerGroup | null = null;

function initMap() {
  // Center roughly on China
  map = L.map('map', {
    zoomControl: false,
    attributionControl: false,
  }).setView([35.8617, 104.1954], 5);

  L.control.zoom({ position: 'bottomright' }).addTo(map);

  // Use a standard, detailed OpenStreetMap light theme for better road visibility
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors',
  }).addTo(map);

  // Add Dynamic True-Color Light Pollution Overlay (rendered exactly from our Node backend)
  L.tileLayer('http://localhost:3001/api/tiles/{z}/{x}/{y}.png', {
    maxZoom: 19,
    opacity: 1.0, // Backend alpha channel takes care of this
    detectRetina: true,
  }).addTo(map);

  // We no longer add hardcoded SQM locations to map!
  // It is now fully dynamic based on local DB searches.
  // locations.forEach(...) is removed.

  // Map click handler with debounce to prevent conflict with double-click zoom
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  map.on('click', (e) => {
    if (clickTimer !== null) clearTimeout(clickTimer);
    clickTimer = setTimeout(async () => {
      clickTimer = null;
      const { lat, lng } = e.latlng;
      await setUserLocation(lat, lng);
    }, 300); // Wait 300ms to see if user is actually double-clicking
  });

  // Cancel single click action if a double click is detected
  map.on('dblclick', () => {
    if (clickTimer !== null) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
  });

  // Setup UI Listeners
  sqmSlider.addEventListener('input', (e) => {
    sqmSliderValue.textContent = (e.target as HTMLInputElement).value;
  });

  // Re-trigger search when user adjusts slider, if we already have a location
  sqmSlider.addEventListener('change', async () => {
    if (userMarker) {
      const pos = userMarker.getLatLng();
      await setUserLocation(pos.lat, pos.lng);
    }
  });

  locateBtn.addEventListener('click', handleLocateMe);
  const locationInput = document.getElementById(
    'location-input',
  ) as HTMLInputElement;

  searchBtn.addEventListener('click', async () => {
    const query = locationInput.value.trim();
    if (!query) {
      updateStatus('🌍 请输入您想要搜索的地址或城市（例如：杭州）', true);
      return;
    }

    updateStatus(`正在搜索: ${query}...`);
    try {
      const coords = await forwardGeocode(query);
      if (coords) {
        map.setView([coords.lat, coords.lng], 9);
        await setUserLocation(coords.lat, coords.lng);
      } else {
        updateStatus(`未能在地图上找到: ${query}`, true);
      }
    } catch (e) {
      updateStatus('搜索出错，请稍后再试。', true);
    }
  });

  locationInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchBtn.click();
    }
  });

  document.getElementById('nav-btn')?.addEventListener('click', () => {
    if (userMarker && currentRouteLayer) {
      map.fitBounds(currentRouteLayer.getBounds(), { padding: [50, 50] });
    }
  });

  localDarkSpotsLayers = L.layerGroup().addTo(map);
}

async function handleLocateMe() {
  if (!navigator.geolocation) {
    updateStatus('您的浏览器不支持地理定位', true);
    return;
  }

  updateStatus('正在获取您的位置...');

  navigator.geolocation.getCurrentPosition(
    async (position) => {
      const { latitude, longitude } = position.coords;
      await setUserLocation(latitude, longitude);
      map.setView([latitude, longitude], 9);
    },
    (error) => {
      updateStatus(`定位失败: ${error.message}`, true);
    },
  );
}

async function setUserLocation(lat: number, lng: number) {
  // Update Marker
  if (userMarker) {
    userMarker.setLatLng([lat, lng]);
  } else {
    userMarker = L.marker([lat, lng], {
      icon: icons.user,
      zIndexOffset: 1000,
    }).addTo(map);
  }

  updateStatus('正在反向解析位置及天光质量...');
  const addressName = await reverseGeocode(lat, lng);
  locationInput.value = addressName;

  // Attempt to fetch High-Precision SQM from our backend
  try {
    const res = await fetch(
      `http://localhost:3001/api/sqm?lat=${lat}&lng=${lng}`,
    );
    const sqmInfo = await res.json();
    if (sqmInfo.sqm) {
      // We temporarily display the SQM in the status message
      updateStatus(`当前点预估 SQM: ${sqmInfo.sqm}  |  ${addressName}`);
    } else {
      updateStatus(addressName);
    }
  } catch (e) {
    console.warn('Backend SQM API not available yet', e);
    updateStatus(addressName);
  }

  // Find fast local dark spots within 200km
  await discoverLocalDarkSpots(lat, lng);

  findFastestRoute(lat, lng);
}

async function discoverLocalDarkSpots(lat: number, lng: number) {
  const targetSqm = sqmSlider.value;
  try {
    const res = await fetch(
      `http://localhost:3001/api/search_dark_spots?lat=${lat}&lng=${lng}&radius_km=300&min_sqm=${targetSqm}&limit=60`,
    );
    if (!res.ok) return;
    const data = await res.json();

    if (localDarkSpotsLayers) {
      localDarkSpotsLayers.clearLayers();
      if (data.results && data.results.length > 0) {
        data.results.forEach((spot: any) => {
          // Create a subtle marker for these database-backed spots
          const marker = L.circleMarker([spot.lat, spot.lng], {
            radius: 6,
            fillColor: '#6366f1',
            color: '#fff',
            weight: 1,
            opacity: 1,
            fillOpacity: 0.8,
          });

          const popupContent = document.createElement('div');
          popupContent.innerHTML = `
                <div class="popup-title">优质野生暗夜区 (高纯净度)</div>
                <div class="popup-sqm">极客纯值 SQM: ${spot.sqm}</div>
                <div style="font-size:0.8rem; margin-top:5px; color:#94a3b8;">直线距离您: ${spot.distance_km.toFixed(1)} km</div>
                <div class="popup-address" style="font-size:0.75rem; margin-top:5px; color:#cbd5e1; font-style: italic;">加载位置名称中...</div>
          `;
          marker.bindPopup(popupContent);

          marker.on('popupopen', async () => {
            const addrEl = popupContent.querySelector('.popup-address');
            if (addrEl && addrEl.textContent === '加载位置名称中...') {
              const addressName = await reverseGeocode(spot.lat, spot.lng);
              addrEl.textContent = addressName;
            }
          });

          localDarkSpotsLayers?.addLayer(marker);
        });
      }
    }
  } catch (err) {
    console.log('Ignore offline db errors');
  }
}

// Inject keyframes dynamic styling for user marker pulse
const styleSheet = document.createElement('style');
styleSheet.innerText = `
@keyframes pulse {
  0% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.7); }
  70% { box-shadow: 0 0 0 15px rgba(239, 68, 68, 0); }
  100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0); }
}`;
document.head.appendChild(styleSheet);

async function findFastestRoute(startLat: number, startLng: number) {
  console.log(
    'Finding fastest route (by driving duration) using SQLite Dark Spots...',
  );

  // Clean UI
  resultCard.classList.add('hidden');
  loader.classList.remove('hidden');
  statusMessage.style.display = 'none';
  if (currentRouteLayer) {
    map.removeLayer(currentRouteLayer);
    currentRouteLayer = null;
  }

  const targetSqm = sqmSlider.value;
  let dbCandidates: any[] = [];
  try {
    const res = await fetch(
      `http://localhost:3001/api/search_dark_spots?lat=${startLat}&lng=${startLng}&radius_km=400&min_sqm=${targetSqm}&limit=60`,
    );
    if (res.ok) {
      const data = await res.json();
      dbCandidates = data.results || [];
    }
  } catch (err) {
    console.warn('Could not fetch DB candidates', err);
  }

  if (dbCandidates.length === 0) {
    loader.classList.add('hidden');
    statusMessage.style.display = 'flex';
    updateStatus(`周边 400km 内没有找到达标的原生暗夜星空区。`, true);
    return;
  }

  let bestRoute: { result: RouteResult; loc: DarkSkyLocation } | null = null;
  loader.querySelector('p')!.textContent = '正在计算全网行车时长矩阵...';

  try {
    // 1. Fetch Driving Duration Matrix to all DB candidates in ONE network call
    const durations = await fetchDurationsMatrix(
      startLng,
      startLat,
      dbCandidates,
    );

    // 2. Sort candidates strictly by true DRIVING TIME, not straight-line flight distance
    const candidatesSortedByDriveTime = dbCandidates
      .map((c, index) => ({
        candidate: c,
        index: index,
        driveTimeSeconds: durations[index] || Infinity,
      }))
      .filter(
        (item) =>
          item.driveTimeSeconds !== Infinity && item.driveTimeSeconds > 0,
      )
      .sort((a, b) => a.driveTimeSeconds - b.driveTimeSeconds);

    if (candidatesSortedByDriveTime.length === 0) {
      throw new Error(
        '抱歉，未能给您规划出到任何原生暗夜坐标的驾车路线。（所有候选项均无法通车）',
      );
    }

    loader.querySelector('p')!.textContent = '正在为您校验最快路线可行道路...';

    // 3. Test from the physically fastest driving route to see if it allows 5km final approach
    for (const item of candidatesSortedByDriveTime) {
      const candidate = item.candidate;

      const fakeLoc: DarkSkyLocation = {
        id: String(item.index + 100),
        name: `推荐原生暗点 (直线 ${candidate.distance_km.toFixed(1)}km)`,
        lat: candidate.lat,
        lng: candidate.lng,
        sqm: candidate.sqm,
        type: 'spot',
        description:
          '基于最新近地空间光污染卫星地图探测出的野生无光害原始区域。',
      };

      try {
        const result = await fetchRoute(
          startLng,
          startLat,
          fakeLoc.lng,
          fakeLoc.lat,
        );

        // If fetchRoute didn't throw an error, it passed the <=5km snap radius test! We found the WINNER.
        bestRoute = { result, loc: fakeLoc };
        break; // Exit early, no need to query other routes' geometries
      } catch (e: any) {
        console.warn(`[时间最优备选] 弃用点 ${fakeLoc.name}: ${e.message}`);
        // This location might have been mathematically fast on a major highway nearby,
        // but the actual GPS point was too deep into the forest (failed 5km snap test). Continues.
      }
    }

    if (!bestRoute) {
      throw new Error(
        '抱歉，按目前条件找到的暗夜点全部深藏无路深山，无法规划自驾路线。',
      );
    }

    loader.querySelector('p')!.textContent = '正在获取导航地名...';
    try {
      const destName = await reverseGeocode(
        bestRoute.loc.lat,
        bestRoute.loc.lng,
      );
      bestRoute.loc.name = destName;
    } catch (e) {
      console.warn('Reverse geocode failed for destination', e);
    }
    loader.querySelector('p')!.textContent = '正在规划最佳路线...'; // restore text

    displayResult(bestRoute.loc, bestRoute.result);
  } catch (err: any) {
    loader.classList.add('hidden');
    statusMessage.style.display = 'flex';
    updateStatus(`路线规划失败: ${err.message}`, true);
  }
}

function displayResult(location: DarkSkyLocation, routeInfo: RouteResult) {
  loader.classList.add('hidden');

  // Draw route on map
  currentRouteLayer = L.geoJSON(routeInfo.geometry, {
    style: {
      color: '#38bdf8',
      weight: 5,
      opacity: 0.8,
      lineCap: 'round',
      lineJoin: 'round',
      dashArray: '10, 10', // Animated line effect fallback
      className: 'animated-route',
    },
  }).addTo(map);

  // Zoom map to cover user and destination and route
  map.fitBounds(currentRouteLayer.getBounds(), { padding: [50, 50] });

  // Update DOM
  destNameEl.textContent = location.name;
  driveTimeEl.textContent = formatDuration(routeInfo.duration);
  driveDistanceEl.textContent = formatDistance(routeInfo.distance);
  sqmValueEl.textContent = location.sqm.toString();

  resultCard.classList.remove('hidden');

  // Add animation to route
  const routeStyle = document.createElement('style');
  routeStyle.innerHTML = `
    .animated-route {
      stroke-dasharray: 20;
      animation: dash 20s linear infinite;
    }
    @keyframes dash {
      to { stroke-dashoffset: -1000; }
    }
  `;
  document.head.appendChild(routeStyle);
}

function updateStatus(msg: string, isError = false) {
  statusMessage.style.display = 'flex';
  statusMessage.innerHTML = `<span class="status-icon">${isError ? '⚠️' : '✨'}</span>
                             <span class="status-text">${msg}</span>`;
  if (isError) {
    statusMessage.style.borderColor = 'rgba(239, 68, 68, 0.5)';
    statusMessage.style.color = '#ef4444';
  } else {
    statusMessage.style.borderColor = 'var(--glass-border)';
    statusMessage.style.color = 'var(--text-secondary)';
  }
}

document.addEventListener('DOMContentLoaded', initMap);
