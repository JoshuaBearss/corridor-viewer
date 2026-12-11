// Aerial imagery draped on terrain (AWS Terrain Tiles / terrarium) around the project.
// Sources: Esri World Imagery (default) or USGS National Map imagery (public domain).
// Needs the project's coordinate system to convert project coordinates to latitude/longitude.

import * as THREE from 'three';
import { unitInfo } from '../core/units.js';
import { getProj4, resolveCRS } from './crs.js';

export { KNOWN_CRS, resolveCRS } from './crs.js';

export const IMAGERY_SOURCES = {
  esri: {
    label: 'Esri World Imagery',
    url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
    maxZoom: 19,
    attribution: 'Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    host: 'Esri (server.arcgisonline.com)',
  },
  usgs: {
    label: 'USGS National Map',
    url: (z, x, y) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`,
    maxZoom: 16,
    attribution: 'Imagery: USGS The National Map',
    host: 'USGS (basemap.nationalmap.gov)',
  },
};
const TERRAIN = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

const lon2x = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const lat2y = (lat, z) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z; };

function loadImage(url) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('tile failed: ' + url));
    img.src = url;
  });
}

/**
 * Build a textured terrain mesh covering world bounds.
 * o: { crs (project CRS object or EPSG number), source ('esri'|'usgs'), bounds:{minE,minN,maxE,maxN}, units,
 *      margin, terrain:boolean, flatZ, coords, maxTiles, onProgress }
 */
export async function buildImageryMesh(o) {
  const proj4 = await getProj4();
  const crs = await resolveCRS(o.crs ?? o.epsg);
  const src = IMAGERY_SOURCES[o.source] || IMAGERY_SOURCES.esri;
  const toLL = (E, N) => proj4(crs.def, 'EPSG:4326', [E, N]);
  const b = o.bounds, m = o.margin ?? 1500;
  const minE = b.minE - m, maxE = b.maxE + m, minN = b.minN - m, maxN = b.maxN + m;
  const corners = [toLL(minE, minN), toLL(maxE, minN), toLL(minE, maxN), toLL(maxE, maxN)];
  const lons = corners.map((c) => c[0]), lats = corners.map((c) => c[1]);
  const lon0 = Math.min(...lons), lon1 = Math.max(...lons), lat0 = Math.min(...lats), lat1 = Math.max(...lats);
  if (!(Math.abs(lat0) < 85 && Math.abs(lon0) <= 180)) throw new Error('The coordinates don\'t look like this coordinate system (check Project ▸ Coordinate system).');
  // choose zoom so the area spans at most ~maxTiles tiles
  const maxTiles = o.maxTiles || 100;
  let z = src.maxZoom;
  for (; z > 10; z--) {
    const nx = Math.floor(lon2x(lon1, z)) - Math.floor(lon2x(lon0, z)) + 1;
    const ny = Math.floor(lat2y(lat0, z)) - Math.floor(lat2y(lat1, z)) + 1;
    if (nx * ny <= maxTiles) break;
  }
  const tx0 = Math.floor(lon2x(lon0, z)), tx1 = Math.floor(lon2x(lon1, z));
  const ty0 = Math.floor(lat2y(lat1, z)), ty1 = Math.floor(lat2y(lat0, z));
  const nx = tx1 - tx0 + 1, ny = ty1 - ty0 + 1;
  const cv = document.createElement('canvas');
  cv.width = nx * 256; cv.height = ny * 256;
  const g = cv.getContext('2d');
  g.fillStyle = '#6f7a4a'; g.fillRect(0, 0, cv.width, cv.height);
  let done = 0;
  const total = nx * ny;
  const jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    jobs.push(loadImage(src.url(z, tx, ty)).then((img) => g.drawImage(img, (tx - tx0) * 256, (ty - ty0) * 256)).catch(() => {}).finally(() => { done++; o.onProgress?.(0.7 * (done / total)); }));
  }
  await Promise.all(jobs);

  // terrain raster
  let elev = null;
  if (o.terrain) {
    const zt = Math.max(10, z - 3);
    const ex0 = Math.floor(lon2x(lon0, zt)), ex1 = Math.floor(lon2x(lon1, zt)), ey0 = Math.floor(lat2y(lat1, zt)), ey1 = Math.floor(lat2y(lat0, zt));
    const ecv = document.createElement('canvas');
    ecv.width = (ex1 - ex0 + 1) * 256; ecv.height = (ey1 - ey0 + 1) * 256;
    const eg = ecv.getContext('2d', { willReadFrequently: true });
    const ejobs = [];
    for (let ty = ey0; ty <= ey1; ty++) for (let tx = ex0; tx <= ex1; tx++) {
      ejobs.push(loadImage(TERRAIN(zt, tx, ty)).then((img) => eg.drawImage(img, (tx - ex0) * 256, (ty - ey0) * 256)).catch(() => {}));
    }
    await Promise.all(ejobs);
    const data = eg.getImageData(0, 0, ecv.width, ecv.height).data;
    elev = { data, w: ecv.width, h: ecv.height, zt, ex0, ey0 };
  }
  o.onProgress?.(0.85);

  // mesh grid in world coordinates
  const perM = unitInfo(o.units).perMeter;
  const GX = 160, GY = Math.max(16, Math.round(GX * ((maxN - minN) / (maxE - minE))));
  const pos = new Float32Array((GX + 1) * (GY + 1) * 3), uv = new Float32Array((GX + 1) * (GY + 1) * 2);
  const W = cv.width, H = cv.height;
  const v = new THREE.Vector3();
  let k = 0;
  const elevAt = (lon, lat) => {
    if (!elev) return NaN;
    const px = (lon2x(lon, elev.zt) - elev.ex0) * 256, py = (lat2y(lat, elev.zt) - elev.ey0) * 256;
    const x = Math.max(0, Math.min(elev.w - 2, px)), y = Math.max(0, Math.min(elev.h - 2, py));
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const at = (xx, yy) => { const i = (yy * elev.w + xx) * 4, d = elev.data; return d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768; };
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
  };
  for (let j = 0; j <= GY; j++) {
    for (let i = 0; i <= GX; i++) {
      const E = minE + ((maxE - minE) * i) / GX, N = minN + ((maxN - minN) * j) / GY;
      const [lon, lat] = toLL(E, N);
      let Z = o.flatZ;
      if (o.terrain) { const em = elevAt(lon, lat); if (Number.isFinite(em) && em > -500) Z = em * perM + (o.terrainShift || 0); }
      o.coords.toScene(E, N, Z, v);
      pos[3 * k] = v.x; pos[3 * k + 1] = v.y; pos[3 * k + 2] = v.z;
      uv[2 * k] = ((lon2x(lon, z) - tx0) * 256) / W;
      uv[2 * k + 1] = 1 - ((lat2y(lat, z) - ty0) * 256) / H;
      k++;
    }
  }
  const idx = [];
  for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
    const a = j * (GX + 1) + i, b2 = a + 1, c = a + GX + 1, d = c + 1;
    idx.push(a, b2, d, a, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: 3, polygonOffsetUnits: 3 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'imagery';
  o.onProgress?.(1);
  return { mesh, zoom: z, tiles: total, crsName: crs.name, canvas: cv, source: o.source || 'esri', attribution: src.attribution };
}
