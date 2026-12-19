import { useEffect, useRef } from 'react';
import type { ThemeName } from '../../../lib/map/constants';

const TAU = Math.PI * 2;
const STORY_PERIOD_MS = 16_000;
const EPOCH_MS = typeof performance !== 'undefined' ? performance.now() : 0;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

interface ContourHill {
  x: number;
  y: number;
  rx: number;
  ry: number;
  rot: number;
  rings: number;
  wobble: number;
  phase: number;
}

interface FloodBasin {
  x: number;
  y: number;
  rx: number;
  ry: number;
  rot: number;
  phase: number;
  primary?: boolean;
  maxCm?: number;
}

interface LotusCluster {
  x: number;
  y: number;
  pads: { dx: number; dy: number; r: number; angle: number; hasBloom?: boolean }[];
  phase: number;
}

interface ChartPalette {
  bgTop: string;
  bgMid: string;
  bgBot: string;
  atmInner: string;
  atmMid: string;
  atmOuter: string;
  grid: string;
  parkFill: string;
  blockFill: string;
  blockShadow: string;
  blockTopEdge: string;
  contourMinor: string;
  contourMajor: string;
  riverFill: string;
  riverStroke: string;
  bathymetry: string;
  riverFlow: string;
  riverRipple: string;
  islandFill: string;
  radarBase: string;
  stormCloud: string;
  minorStreet: string;
  majorRoad: string;
  majorRoadCasing?: string;
  roundaboutFill: string;
  roundaboutStroke: string;
  floodCore: string;
  floodMid: string;
  floodEdge: string;
  floodDash: string;
  floodRipple: string;
  blockedCore: string;
  blockedGlow: string;
  blockedBadgeBg: string;
  routeGlow: string;
  routeCore: string;
  routeDash: string;
  cometRgb: string;
  arrivalRing: string;
  pinBg: string;
  pinRing: string;
  pinFill: string;
  beaconCore: string;
  rain: string;
  labelRiver: string;
  labelPlace: string;
  labelHalo: string;
  microLabel: string;
  floodMicro: string;
  landmarkStroke: string;
  landmarkFill: string;
  templeGlow: string;
  boatHull: string;
  boatGlow: string;
  boatWake: string;
  lilyPad: string;
  lotusPetal: string;
  lotusCenter: string;
  shelterBg: string;
  shelterStroke: string;
  headlight: string;
  lampCore: string;
  lampHalo: string;
  mistRgb: string;
  lightning: string;
}

const CHART_PALETTES: Record<ThemeName, ChartPalette> = {
  dark: {
    bgTop: '#07111e',
    bgMid: '#0a182b',
    bgBot: '#0c1c31',
    atmInner: 'rgba(30, 74, 130, 0.22)',
    atmMid: 'rgba(13, 35, 64, 0.08)',
    atmOuter: 'rgba(7, 17, 30, 0)',
    grid: 'rgba(114, 165, 224, 0.045)',
    parkFill: 'rgba(52, 211, 153, 0.065)',
    blockFill: 'rgba(148, 184, 226, 0.05)',
    blockShadow: 'rgba(3, 8, 18, 0.45)',
    blockTopEdge: 'rgba(148, 184, 226, 0.08)',
    contourMinor: 'rgba(126, 178, 236, 0.08)',
    contourMajor: 'rgba(126, 178, 236, 0.16)',
    riverFill: '#0f2847',
    riverStroke: '#214b7a',
    bathymetry: 'rgba(56, 189, 248, 0.14)',
    riverFlow: 'rgba(96, 165, 250, 0.18)',
    riverRipple: 'rgba(147, 197, 253, ',
    islandFill: '#0a182b',
    radarBase: 'rgba(59, 130, 246, ',
    stormCloud: 'rgba(56, 189, 248, ',
    minorStreet: 'rgba(148, 184, 226, 0.07)',
    majorRoad: 'rgba(168, 202, 240, 0.18)',
    roundaboutFill: '#0a182b',
    roundaboutStroke: 'rgba(168, 202, 240, 0.26)',
    floodCore: 'rgba(245, 158, 11, 0.25)',
    floodMid: 'rgba(245, 158, 11, 0.11)',
    floodEdge: 'rgba(245, 158, 11, 0)',
    floodDash: 'rgba(251, 191, 36, 0.44)',
    floodRipple: 'rgba(251, 191, 36, ',
    blockedCore: '#f97316',
    blockedGlow: 'rgba(249, 115, 22, 0.30)',
    blockedBadgeBg: '#1c120d',
    routeGlow: 'rgba(47, 125, 255, 0.36)',
    routeCore: '#2f7dff',
    routeDash: 'rgba(191, 219, 254, 0.62)',
    cometRgb: '147, 197, 253',
    arrivalRing: '52, 211, 153',
    pinBg: '#07111e',
    pinRing: '#60a5fa',
    pinFill: '#2f7dff',
    beaconCore: '#ffffff',
    rain: 'rgba(147, 197, 253, 0.14)',
    labelRiver: 'rgba(147, 197, 253, 0.48)',
    labelPlace: 'rgba(148, 184, 226, 0.58)',
    labelHalo: 'rgba(7, 17, 30, 0.75)',
    microLabel: 'rgba(126, 178, 236, 0.44)',
    floodMicro: 'rgba(251, 191, 36, 0.68)',
    landmarkStroke: 'rgba(251, 191, 36, 0.74)',
    landmarkFill: 'rgba(251, 191, 36, 0.18)',
    templeGlow: 'rgba(251, 191, 36, ',
    boatHull: '#e2e8f0',
    boatGlow: 'rgba(251, 191, 36, ',
    boatWake: 'rgba(147, 197, 253, 0.28)',
    lilyPad: 'rgba(52, 211, 153, 0.28)',
    lotusPetal: 'rgba(244, 114, 182, 0.76)',
    lotusCenter: '#fbbf24',
    shelterBg: 'rgba(15, 40, 71, 0.88)',
    shelterStroke: 'rgba(52, 211, 153, 0.75)',
    headlight: 'rgba(253, 230, 138, 0.34)',
    lampCore: 'rgba(253, 224, 71, 0.85)',
    lampHalo: 'rgba(251, 191, 36, 0.24)',
    mistRgb: '147, 197, 253',
    lightning: '186, 220, 255',
  },
  light: {
    bgTop: '#eef3f8',
    bgMid: '#e8eff7',
    bgBot: '#e2ebf5',
    atmInner: 'rgba(147, 197, 253, 0.26)',
    atmMid: 'rgba(186, 218, 248, 0.12)',
    atmOuter: 'rgba(238, 243, 248, 0)',
    grid: 'rgba(71, 108, 150, 0.055)',
    parkFill: 'rgba(187, 226, 208, 0.48)',
    blockFill: 'rgba(218, 227, 238, 0.55)',
    blockShadow: 'rgba(148, 173, 202, 0.32)',
    blockTopEdge: 'rgba(255, 255, 255, 0.72)',
    contourMinor: 'rgba(71, 108, 150, 0.12)',
    contourMajor: 'rgba(71, 108, 150, 0.20)',
    riverFill: '#9ccde0',
    riverStroke: '#6ea8be',
    bathymetry: 'rgba(34, 97, 117, 0.20)',
    riverFlow: 'rgba(255, 255, 255, 0.46)',
    riverRipple: 'rgba(255, 255, 255, ',
    islandFill: '#e8eff7',
    radarBase: 'rgba(0, 99, 252, ',
    stormCloud: 'rgba(37, 99, 235, ',
    minorStreet: 'rgba(148, 173, 202, 0.44)',
    majorRoad: '#ffffff',
    majorRoadCasing: 'rgba(148, 173, 202, 0.50)',
    roundaboutFill: '#d7e9e2',
    roundaboutStroke: '#aec1da',
    floodCore: 'rgba(217, 119, 6, 0.22)',
    floodMid: 'rgba(217, 119, 6, 0.09)',
    floodEdge: 'rgba(217, 119, 6, 0)',
    floodDash: 'rgba(217, 119, 6, 0.50)',
    floodRipple: 'rgba(217, 119, 6, ',
    blockedCore: '#ea580c',
    blockedGlow: 'rgba(234, 88, 12, 0.22)',
    blockedBadgeBg: '#ffffff',
    routeGlow: 'rgba(0, 99, 252, 0.24)',
    routeCore: '#0063fc',
    routeDash: 'rgba(255, 255, 255, 0.68)',
    cometRgb: '96, 165, 250',
    arrivalRing: '16, 185, 129',
    pinBg: '#ffffff',
    pinRing: '#0063fc',
    pinFill: '#0063fc',
    beaconCore: '#ffffff',
    rain: 'rgba(59, 110, 168, 0.13)',
    labelRiver: 'rgba(34, 97, 117, 0.72)',
    labelPlace: 'rgba(38, 58, 86, 0.66)',
    labelHalo: 'rgba(246, 248, 251, 0.88)',
    microLabel: 'rgba(71, 108, 150, 0.50)',
    floodMicro: 'rgba(180, 83, 9, 0.74)',
    landmarkStroke: 'rgba(180, 83, 9, 0.72)',
    landmarkFill: 'rgba(217, 119, 6, 0.16)',
    templeGlow: 'rgba(217, 119, 6, ',
    boatHull: '#1e3a5f',
    boatGlow: 'rgba(217, 119, 6, ',
    boatWake: 'rgba(255, 255, 255, 0.60)',
    lilyPad: 'rgba(22, 163, 74, 0.32)',
    lotusPetal: 'rgba(236, 72, 153, 0.72)',
    lotusCenter: '#d97706',
    shelterBg: 'rgba(255, 255, 255, 0.90)',
    shelterStroke: 'rgba(22, 163, 74, 0.78)',
    headlight: 'rgba(245, 158, 11, 0.26)',
    lampCore: 'rgba(217, 119, 6, 0.55)',
    lampHalo: 'rgba(217, 119, 6, 0)',
    mistRgb: '255, 255, 255',
    lightning: '255, 255, 255',
  },
};

const HILLS: ContourHill[] = [
  { x: 75, y: -185, rx: 95, ry: 72, rot: -0.2, rings: 6, wobble: 0.08, phase: 0.4 },
  { x: -240, y: -175, rx: 140, ry: 105, rot: 0.18, rings: 7, wobble: 0.07, phase: 1.7 },
  { x: 375, y: -230, rx: 115, ry: 170, rot: -0.14, rings: 6, wobble: 0.06, phase: 2.5 },
  { x: 45, y: 215, rx: 130, ry: 95, rot: 0.12, rings: 6, wobble: 0.07, phase: 3.9 },
  { x: -340, y: -290, rx: 120, ry: 90, rot: -0.25, rings: 5, wobble: 0.08, phase: 5.1 },
];

const DESKTOP_PARKS: [number, number, number, number, number][] = [
  [75, -185, 54, 42, -0.15],
  [144, -22, 44, 58, 0.06],
  [85, 168, 46, 36, 0.1],
  [365, -225, 52, 95, -0.14],
];

const MOBILE_PARKS: [number, number, number, number, number][] = [
  [-8, -68, 34, 22, -0.08],
  [160, -14, 26, 32, 0.08],
];

const DESKTOP_FLOOD_BASINS: FloodBasin[] = [
  { x: -135, y: -62, rx: 62, ry: 44, rot: -0.18, phase: 0.0, primary: true, maxCm: 24 },
  { x: -175, y: 92, rx: 72, ry: 50, rot: 0.22, phase: 2.1, maxCm: 18 },
  { x: 185, y: -95, rx: 46, ry: 68, rot: 0.08, phase: 4.2 },
];

const MOBILE_FLOOD_BASINS: FloodBasin[] = [
  { x: -62, y: 32, rx: 44, ry: 30, rot: -0.12, phase: 0.3, primary: true },
  { x: 56, y: 40, rx: 40, ry: 28, rot: 0.16, phase: 2.4 },
];

const ELEVATION_CALLOUTS: { x: number; y: number; text: string }[] = [
  { x: -295, y: -232, text: '16m' },
  { x: 25, y: -222, text: '19m' },
  { x: -12, y: 262, text: '12m' },
];

// District-aware Phnom Penh street geometry
const DISTRICT_STREETS: [number, number, number, number][] = (() => {
  const lines: [number, number, number, number][] = [];
  // 1. Daun Penh historic core (parallel to Monivong/Norodom, riverfront N-S segments subtly angled toward Sisowath)
  for (let x = -160; x <= 190; x += 52) {
    const riverSkew = x > 100 ? (x - 100) * 0.14 : 0;
    lines.push([x, -260, x + riverSkew, 155]);
  }
  for (let y = -240; y <= 130; y += 48) {
    lines.push([-165, y, 200 + Math.max(0, y * 0.06), y - 2]);
  }
  // 2. Toul Kork (NW) slightly angled avenues
  for (let x = -470; x <= -195; x += 62) {
    lines.push([x, -390, x - 32, -55]);
  }
  for (let y = -370; y <= -75; y += 56) {
    lines.push([-480, y, -180, y + 18]);
  }
  // 3. BKK1 / Chamkar Mon (S) tighter residential grid
  for (let x = -180; x <= 195; x += 42) {
    lines.push([x, 168, x + 6, 405]);
  }
  for (let y = 195; y <= 395; y += 38) {
    lines.push([-195, y, 208, y]);
  }
  // 4. Chroy Changvar peninsula following river curve
  for (let x = 350; x <= 515; x += 52) {
    lines.push([x - 12, -410, x + 16, -155]);
  }
  for (let y = -380; y <= -175; y += 52) {
    lines.push([338, y, 528, y - 14]);
  }
  return lines;
})();

const CITY_BLOCKS: { x: number; y: number; w: number; h: number }[] = (() => {
  const blocks: { x: number; y: number; w: number; h: number }[] = [];
  const rand = (seed: number) => {
    const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
    return s - Math.floor(s);
  };
  const skip = (gx: number, gy: number) =>
    gx > 152 ||
    Math.hypot(gx - 75, gy + 185) < 70 ||
    Math.hypot(gx - 148, gy + 22) < 75 ||
    Math.hypot(gx - 85, gy - 168) < 65 ||
    Math.hypot(gx + 135, gy + 62) < 58 ||
    Math.hypot(gx + 175, gy - 92) < 66;

  // Daun Penh + BKK1 blocks
  for (let gx = -160; gx <= 145; gx += 52) {
    for (let gy = -240; gy <= 355; gy += 48) {
      if (skip(gx, gy)) continue;
      for (let k = 0; k < 2; k++) {
        const seed = gx * 29 + gy * 17 + k * 13;
        blocks.push({
          x: gx + 6 + rand(seed) * 16,
          y: gy + 6 + rand(seed + 1) * 15,
          w: 10 + rand(seed + 2) * 15,
          h: 9 + rand(seed + 3) * 13,
        });
      }
    }
  }
  // Toul Kork blocks
  for (let gx = -440; gx <= -220; gx += 62) {
    for (let gy = -360; gy <= -100; gy += 56) {
      if (skip(gx, gy)) continue;
      const seed = gx * 31 + gy * 19;
      blocks.push({
        x: gx + 8 + rand(seed) * 18,
        y: gy + 8 + rand(seed + 1) * 18,
        w: 14 + rand(seed + 2) * 18,
        h: 11 + rand(seed + 3) * 14,
      });
    }
  }
  return blocks;
})();

const MAJOR_ROADS: [number, number][][] = [
  [[-560, -185], [-260, -180], [-95, -182], [75, -185], [220, -195]],
  [[10, -480], [8, -185], [4, 25], [2, 220], [16, 480]],
  [[72, -480], [75, -185], [88, 12], [85, 168], [82, 340], [98, 480]],
  [[165, -460], [198, -220], [214, -10], [222, 165], [206, 460]],
  [[-520, 160], [-210, 166], [4, 168], [85, 168], [222, 165]],
  [[-480, -64], [-220, -62], [-135, -62], [6, -60], [208, -58]],
  [[75, -185], [195, -245], [345, -275], [475, -440]],
  [[222, 145], [305, 152], [358, 162]],
];

const BRIDGE_LAMPS: [number, number][] = (() => {
  const pts: [number, number][] = [];
  for (let i = 0; i <= 11; i++) {
    const t = i / 11;
    pts.push([180 + t * 38, -290 + t * 440]);
  }
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    pts.push([142 + t * 145, -218 - t * 42]);
  }
  for (let i = 0; i <= 4; i++) {
    const t = i / 4;
    pts.push([236 + t * 84, 146 + t * 10]);
  }
  return pts;
})();

// Direct flooded shortcut (shown flooding & dimming during Beat 2)
const DESKTOP_BLOCKED_ROUTE: [number, number][] = [
  [-265, -245],
  [-210, -155],
  [-135, -62],
  [-155, 45],
  [-175, 92],
  [-78, 168],
  [38, 226],
];

const MOBILE_BLOCKED_ROUTE: [number, number][] = [
  [-168, 18],
  [-115, 24],
  [-62, 32],
  [0, 38],
  [56, 40],
  [102, 30],
  [132, 18],
];

// Curves cleanly around Wat Phnom ([75, -185]), west of Royal Palace ([148, -22]), and around Independence Monument ([85, 168])
const DESKTOP_DRY_ROUTE: [number, number][] = [
  [-265, -245],
  [-255, -180],
  [-95, -182],
  [36, -182],
  [52, -158],
  [76, -144],
  [86, -55],
  [86, 85],
  [60, 146],
  [56, 178],
  [38, 226],
];

// Portrait mobile dry route: curves underneath Wat Phnom ([-8, -68]) and above the amber flood basins
const MOBILE_DRY_ROUTE: [number, number][] = [
  [-168, 18],
  [-112, -16],
  [-38, -32],
  [36, -28],
  [94, -4],
  [132, 18],
];

const DESKTOP_LABELS: { x: number; y: number; text: string; kind: 'river' | 'place' }[] = [
  { x: 282, y: -255, text: 'Tonle Sap', kind: 'river' },
  { x: 372, y: -105, text: 'Mekong', kind: 'river' },
  { x: 285, y: 265, text: 'Bassac', kind: 'river' },
  { x: 75, y: -216, text: 'Wat Phnom', kind: 'place' },
  { x: 148, y: -42, text: 'Royal Palace', kind: 'place' },
  { x: 85, y: 196, text: 'Independence Monument', kind: 'place' },
  { x: -245, y: -268, text: 'Toul Kork', kind: 'place' },
  { x: 38, y: 256, text: 'BKK1', kind: 'place' },
  { x: 358, y: 162, text: 'Koh Pich', kind: 'place' },
  { x: 420, y: -235, text: 'Chroy Changvar', kind: 'place' },
];

const MOBILE_LABELS: { x: number; y: number; text: string; kind: 'river' | 'place' }[] = [
  { x: -158, y: 38, text: 'Toul Kork', kind: 'place' },
  { x: -8, y: -88, text: 'Wat Phnom', kind: 'place' },
  { x: 160, y: 10, text: 'Royal Palace', kind: 'place' },
  { x: 212, y: -42, text: 'Chaktomuk', kind: 'river' },
];

const RIVER_DROPS = [
  { x: 272, y: -180, phase: 0.1 },
  { x: 305, y: -30, phase: 0.42 },
  { x: 288, y: 115, phase: 0.71 },
  { x: 395, y: -15, phase: 0.88 },
];

const DESKTOP_LOTUS_CLUSTERS: LotusCluster[] = [
  {
    x: 236,
    y: -215,
    phase: 0.4,
    pads: [
      { dx: -10, dy: 4, r: 5.5, angle: 0.4, hasBloom: true },
      { dx: 4, dy: -6, r: 4.5, angle: 1.9 },
      { dx: 11, dy: 6, r: 5, angle: -0.7, hasBloom: true },
    ],
  },
  {
    x: 115,
    y: -158,
    phase: 1.8,
    pads: [
      { dx: -6, dy: 2, r: 4.5, angle: 0.9, hasBloom: true },
      { dx: 6, dy: -3, r: 4, angle: 2.6 },
    ],
  },
  {
    x: 245,
    y: 230,
    phase: 3.1,
    pads: [
      { dx: -8, dy: -4, r: 5.2, angle: 0.2, hasBloom: true },
      { dx: 5, dy: 5, r: 4.6, angle: 2.1 },
      { dx: 14, dy: -2, r: 4.2, angle: -1.1, hasBloom: true },
    ],
  },
];

const MOBILE_LOTUS_CLUSTERS: LotusCluster[] = [
  {
    x: 176,
    y: 36,
    phase: 0.9,
    pads: [
      { dx: -7, dy: 3, r: 4.4, angle: 0.5, hasBloom: true },
      { dx: 5, dy: -4, r: 3.8, angle: 2.1 },
      { dx: 9, dy: 5, r: 4.0, angle: -0.8, hasBloom: true },
    ],
  },
];

const BOAT_PATHS: { pts: [number, number][]; period: number; offset: number; lantern: boolean }[] = [
  {
    pts: [[252, -310], [268, -140], [278, 10], [270, 170], [254, 340]],
    period: 36_000,
    offset: 0.12,
    lantern: true,
  },
  {
    pts: [[295, 290], [306, 120], [312, -30], [302, -210], [282, -350]],
    period: 42_000,
    offset: 0.58,
    lantern: true,
  },
  {
    pts: [[340, 20], [425, -35], [510, -85], [600, -145]],
    period: 32_000,
    offset: 0.35,
    lantern: false,
  },
];

const MOBILE_BOAT_PATH: [number, number][] = [
  [188, 52],
  [192, 14],
  [195, -24],
  [190, -64],
];

const DRY_RIDERS: { pts: [number, number][]; period: number; offset: number; poncho: string }[] = [
  {
    pts: [[10, -320], [8, -185], [4, 25], [2, 220], [10, 340]],
    period: 18_000,
    offset: 0.15,
    poncho: '#34d399',
  },
  {
    pts: [[-360, 162], [-210, 166], [4, 168], [85, 168], [210, 165]],
    period: 21_000,
    offset: 0.62,
    poncho: '#38bdf8',
  },
];

const DESKTOP_SHELTERS: [number, number][] = [
  [-110, -162],
  [36, 118],
];

const MOBILE_SHELTERS: [number, number][] = [[-78, -42]];

const RAIN_STREAKS = Array.from({ length: 54 }, (_, i) => {
  const s = Math.sin(i * 78.233 + 11.7) * 43758.5453;
  const r1 = s - Math.floor(s);
  const s2 = Math.sin(i * 39.17 + 91.3) * 24634.6345;
  const r2 = s2 - Math.floor(s2);
  const layer = i % 2;
  return {
    xSeed: r1,
    ySeed: r2,
    len: layer === 0 ? 18 + r1 * 14 : 28 + r2 * 18,
    speed: layer === 0 ? 0.24 : 0.38,
    alpha: layer === 0 ? 0.62 : 1.0,
  };
});

interface SampledPoint {
  x: number;
  y: number;
  d: number;
}

function buildSpline(pts: [number, number][], segments = 16): SampledPoint[] {
  const out: SampledPoint[] = [];
  let totalDist = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];

    for (let s = 0; s < segments; s++) {
      if (i > 0 && s === 0) continue;
      const t = s / segments;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      if (out.length > 0) {
        const prev = out[out.length - 1];
        totalDist += Math.hypot(x - prev.x, y - prev.y);
      }
      out.push({ x, y, d: totalDist });
    }
  }

  const last = pts[pts.length - 1];
  const prev = out[out.length - 1];
  totalDist += Math.hypot(last[0] - prev.x, last[1] - prev.y);
  out.push({ x: last[0], y: last[1], d: totalDist });
  return out;
}

const DESKTOP_SPLINE = buildSpline(DESKTOP_DRY_ROUTE, 18);
const MOBILE_SPLINE = buildSpline(MOBILE_DRY_ROUTE, 18);
const DESKTOP_BLOCKED_SPLINE = buildSpline(DESKTOP_BLOCKED_ROUTE, 14);
const MOBILE_BLOCKED_SPLINE = buildSpline(MOBILE_BLOCKED_ROUTE, 14);

function sampleSplineInto(spline: SampledPoint[], norm: number, out: { x: number; y: number }): void {
  const total = spline[spline.length - 1].d;
  const target = clamp01(norm) * total;
  let lo = 0;
  let hi = spline.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (spline[mid].d <= target) lo = mid;
    else hi = mid;
  }
  const a = spline[lo];
  const b = spline[hi];
  const span = Math.max(1e-6, b.d - a.d);
  const f = (target - a.d) / span;
  out.x = a.x + (b.x - a.x) * f;
  out.y = a.y + (b.y - a.y) * f;
}

function drawPartialSpline(ctx: CanvasRenderingContext2D, spline: SampledPoint[], progress: number) {
  if (progress <= 0.001) return;
  const total = spline[spline.length - 1].d;
  const target = clamp01(progress) * total;
  ctx.beginPath();
  ctx.moveTo(spline[0].x, spline[0].y);
  for (let i = 1; i < spline.length; i++) {
    const prev = spline[i - 1];
    const curr = spline[i];
    if (curr.d <= target) {
      ctx.lineTo(curr.x, curr.y);
    } else {
      const span = Math.max(1e-6, curr.d - prev.d);
      const f = (target - prev.d) / span;
      ctx.lineTo(prev.x + (curr.x - prev.x) * f, prev.y + (curr.y - prev.y) * f);
      break;
    }
  }
  ctx.stroke();
}

function sampleLinearPathInto(
  pts: [number, number][],
  norm: number,
  out: { x: number; y: number; angle: number },
): void {
  const segCount = pts.length - 1;
  const f = (((norm % 1) + 1) % 1) * segCount;
  const idx = Math.min(segCount - 1, Math.floor(f));
  const t = f - idx;
  const [x1, y1] = pts[idx];
  const [x2, y2] = pts[idx + 1];
  out.x = x1 + (x2 - x1) * t;
  out.y = y1 + (y2 - y1) * t;
  out.angle = Math.atan2(y2 - y1, x2 - x1);
}

function drawSmoothContour(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
  wobble: number,
  phase: number,
) {
  const steps = 40;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * TAU;
    const mod = 1 + wobble * Math.sin(a * 3 + phase) + wobble * 0.55 * Math.cos(a * 5 - phase);
    const lx = Math.cos(a) * rx * mod;
    const ly = Math.sin(a) * ry * mod;
    const px = cx + lx * cos - ly * sin;
    const py = cy + lx * sin + ly * cos;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function drawPolyline(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[]) {
  ctx.beginPath();
  pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
  ctx.stroke();
}

function drawRoadPolyline(ctx: CanvasRenderingContext2D, pts: [number, number][]) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();
}

function drawWatPhnomStupa(ctx: CanvasRenderingContext2D, x: number, y: number, p: ChartPalette, glowPulse: number) {
  ctx.save();
  ctx.translate(x, y);
  const g = ctx.createRadialGradient(0, -4, 1, 0, -4, 24);
  g.addColorStop(0, `${p.templeGlow}${0.22 + glowPulse * 0.08})`);
  g.addColorStop(1, `${p.templeGlow}0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, -4, 24, 0, TAU);
  ctx.fill();

  ctx.fillStyle = p.landmarkFill;
  ctx.strokeStyle = p.landmarkStroke;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(-10, 6);
  ctx.lineTo(10, 6);
  ctx.lineTo(7, 1);
  ctx.lineTo(5, 1);
  ctx.lineTo(3.5, -5);
  ctx.lineTo(2, -5);
  ctx.lineTo(0, -14);
  ctx.lineTo(-2, -5);
  ctx.lineTo(-3.5, -5);
  ctx.lineTo(-5, 1);
  ctx.lineTo(-7, 1);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawRoyalPalaceRoof(ctx: CanvasRenderingContext2D, x: number, y: number, p: ChartPalette, glowPulse: number) {
  ctx.save();
  ctx.translate(x, y);
  const g = ctx.createRadialGradient(0, -2, 1, 0, -2, 26);
  g.addColorStop(0, `${p.templeGlow}${0.20 + glowPulse * 0.08})`);
  g.addColorStop(1, `${p.templeGlow}0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, -2, 26, 0, TAU);
  ctx.fill();

  ctx.fillStyle = p.landmarkFill;
  ctx.strokeStyle = p.landmarkStroke;
  ctx.lineWidth = 1.25;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-13, 6);
  ctx.lineTo(13, 6);
  ctx.lineTo(13, 2);
  ctx.quadraticCurveTo(8, 0, 5, -3);
  ctx.lineTo(2, -5);
  ctx.lineTo(0, -13);
  ctx.lineTo(-2, -5);
  ctx.lineTo(-5, -3);
  ctx.quadraticCurveTo(-8, 0, -13, 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawIndependenceMonument(ctx: CanvasRenderingContext2D, x: number, y: number, p: ChartPalette, glowPulse: number) {
  ctx.save();
  ctx.translate(x, y);
  const g = ctx.createRadialGradient(0, -3, 1, 0, -3, 22);
  g.addColorStop(0, `${p.templeGlow}${0.18 + glowPulse * 0.06})`);
  g.addColorStop(1, `${p.templeGlow}0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, -3, 22, 0, TAU);
  ctx.fill();

  ctx.fillStyle = p.landmarkFill;
  ctx.strokeStyle = p.landmarkStroke;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(-9, 6);
  ctx.lineTo(9, 6);
  ctx.lineTo(6, 1);
  ctx.lineTo(4.5, -2);
  ctx.lineTo(3.5, -6);
  ctx.quadraticCurveTo(0, -13, 0, -13);
  ctx.quadraticCurveTo(0, -13, -3.5, -6);
  ctx.lineTo(-4.5, -2);
  ctx.lineTo(-6, 1);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawLotusCluster(ctx: CanvasRenderingContext2D, cluster: LotusCluster, p: ChartPalette, elapsed: number, reducedMotion: boolean) {
  const sway = reducedMotion ? 0 : Math.sin(elapsed * 0.0014 + cluster.phase) * 1.4;
  ctx.save();
  ctx.translate(cluster.x + sway, cluster.y + sway * 0.4);
  cluster.pads.forEach((pad) => {
    ctx.save();
    ctx.translate(pad.dx, pad.dy);
    ctx.rotate(pad.angle);
    ctx.fillStyle = p.lilyPad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, pad.r, 0.25, TAU - 0.25);
    ctx.closePath();
    ctx.fill();

    if (pad.hasBloom) {
      ctx.fillStyle = p.lotusPetal;
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * TAU;
        ctx.beginPath();
        ctx.ellipse(Math.cos(a) * 1.9, Math.sin(a) * 1.9, 1.9, 1.05, a, 0, TAU);
        ctx.fill();
      }
      ctx.fillStyle = p.lotusCenter;
      ctx.beginPath();
      ctx.arc(0, 0, 1.1, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  });
  ctx.restore();
}

function drawRiverBoat(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  lantern: boolean,
  p: ChartPalette,
  glowPulse: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  ctx.strokeStyle = p.boatWake;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-6, 0);
  ctx.lineTo(-19, -5.5);
  ctx.moveTo(-6, 0);
  ctx.lineTo(-19, 5.5);
  ctx.stroke();

  if (lantern) {
    const g = ctx.createRadialGradient(0, 0, 1, 0, 0, 14);
    g.addColorStop(0, `${p.boatGlow}${0.45 + glowPulse * 0.18})`);
    g.addColorStop(1, `${p.boatGlow}0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 14, 0, TAU);
    ctx.fill();
  }

  ctx.fillStyle = p.boatHull;
  ctx.beginPath();
  ctx.moveTo(8, 0);
  ctx.quadraticCurveTo(2, -2.6, -7, -1.6);
  ctx.lineTo(-9, 0);
  ctx.lineTo(-7, 1.6);
  ctx.quadraticCurveTo(2, 2.6, 8, 0);
  ctx.closePath();
  ctx.fill();

  if (lantern) {
    ctx.fillStyle = p.lotusCenter;
    ctx.beginPath();
    ctx.arc(0.5, 0, 1.5, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawDryShelter(ctx: CanvasRenderingContext2D, x: number, y: number, p: ChartPalette) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = p.shelterBg;
  ctx.strokeStyle = p.shelterStroke;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(0, 0, 8.5, 0, TAU);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(-4.5, 0.5);
  ctx.lineTo(0, -3.5);
  ctx.lineTo(4.5, 0.5);
  ctx.moveTo(-3, 0.5);
  ctx.lineTo(-3, 3.5);
  ctx.lineTo(3, 3.5);
  ctx.lineTo(3, 0.5);
  ctx.stroke();
  ctx.restore();
}

interface CachedWorldLayer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  minX: number;
  minY: number;
  drawW: number;
  drawH: number;
  empty: boolean;
}

const WORLD_UNDER_BOUNDS = { minX: -620, minY: -600, maxX: 760, maxY: 620 } as const;
const WORLD_ROAD_BOUNDS = { minX: -600, minY: -520, maxX: 560, maxY: 520 } as const;
const WORLD_TOP_BOUNDS = { minX: -380, minY: -320, maxX: 560, maxY: 320 } as const;

function getTargetDpr(width: number, height: number): number {
  const rawDpr = window.devicePixelRatio || 1;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const isMobileOrPortrait =
    width < 768 ||
    height > width ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
  const isLowSpec =
    (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 4) ||
    (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4);
  const isLargeViewport = width * height > 1920 * 1080;
  const cap = isMobileOrPortrait || isLowSpec || isLargeViewport ? 1.5 : 2;
  return Math.min(rawDpr, cap);
}

function createLayer(): CachedWorldLayer | null {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx, minX: 0, minY: 0, drawW: 0, drawH: 0, empty: true };
}

function configureWorldLayer(
  layer: CachedWorldLayer,
  visMinX: number,
  visMinY: number,
  visMaxX: number,
  visMaxY: number,
  artBounds: { minX: number; minY: number; maxX: number; maxY: number },
  texScale: number,
): boolean {
  const minX = Math.max(visMinX, artBounds.minX);
  const minY = Math.max(visMinY, artBounds.minY);
  const maxX = Math.min(visMaxX, artBounds.maxX);
  const maxY = Math.min(visMaxY, artBounds.maxY);

  if (maxX <= minX || maxY <= minY) {
    layer.empty = true;
    if (layer.canvas.width !== 0) {
      layer.canvas.width = 0;
      layer.canvas.height = 0;
    }
    return false;
  }

  const pixelW = Math.max(1, Math.ceil((maxX - minX) * texScale));
  const pixelH = Math.max(1, Math.ceil((maxY - minY) * texScale));
  if (layer.canvas.width !== pixelW || layer.canvas.height !== pixelH) {
    layer.canvas.width = pixelW;
    layer.canvas.height = pixelH;
  } else {
    layer.ctx.setTransform(1, 0, 0, 1, 0, 0);
    layer.ctx.clearRect(0, 0, pixelW, pixelH);
  }
  layer.ctx.setTransform(texScale, 0, 0, texScale, -minX * texScale, -minY * texScale);
  layer.minX = minX;
  layer.minY = minY;
  layer.drawW = pixelW / texScale;
  layer.drawH = pixelH / texScale;
  layer.empty = false;
  return true;
}

/**
 * Animated Phnom Penh cartographic background for Login & auth screens.
 * Choreographs a 16s storm -> flood -> Plov Chrok dry-reroute visual story arc over
 * district-aware Phnom Penh street geometry, hydrographic bathymetry, and Khmer monsoon landmarks.
 */
export function AnimatedMapBg({ theme }: { theme: ThemeName }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const themeRef = useRef<ThemeName>(theme);
  const drawOnceRef = useRef<(() => void) | null>(null);

  themeRef.current = theme;

  useEffect(() => {
    drawOnceRef.current?.();
  }, [theme]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bgCanvas = document.createElement('canvas');
    const bgCtx = bgCanvas.getContext('2d');
    const worldUnder = createLayer();
    const worldRoad = createLayer();
    const worldTop = createLayer();
    if (!bgCtx || !worldUnder || !worldRoad || !worldTop) return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reducedMotion = motionQuery.matches;
    let disposed = false;
    let rafId = 0;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let targetPx = 0;
    let targetPy = 0;
    let smoothPx = 0;
    let smoothPy = 0;

    // Cache key to ensure static offscreen layers only rebuild on viewport/orientation/DPR/theme/motion changes
    let cachedW = -1;
    let cachedH = -1;
    let cachedPortrait = false;
    let cachedDpr = -1;
    let cachedTheme: ThemeName | null = null;
    let cachedReduced = false;

    let cachedRadarTheme: ThemeName | null = null;
    let cachedRadarGrad: CanvasGradient | null = null;

    // Reusable scratch points for hot-path sampling
    const scratchPt0 = { x: 0, y: 0 };
    const scratchPt1 = { x: 0, y: 0 };
    const scratchBeacon = { x: 0, y: 0 };
    const scratchPos = { x: 0, y: 0, angle: 0 };

    const invalidateStaticCache = () => {
      cachedTheme = null;
    };

    const resize = () => {
      const nextW = window.innerWidth;
      const nextH = window.innerHeight;
      const nextDpr = getTargetDpr(nextW, nextH);
      const pixelW = Math.max(1, Math.floor(nextW * nextDpr));
      const pixelH = Math.max(1, Math.floor(nextH * nextDpr));

      width = nextW;
      height = nextH;
      dpr = nextDpr;
      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const ensureStaticCaches = (
      currentTheme: ThemeName,
      isPortrait: boolean,
      anchorX: number,
      anchorY: number,
      baseScale: number,
    ) => {
      if (
        cachedW === width &&
        cachedH === height &&
        cachedPortrait === isPortrait &&
        cachedDpr === dpr &&
        cachedTheme === currentTheme &&
        cachedReduced === reducedMotion
      ) {
        return;
      }

      cachedW = width;
      cachedH = height;
      cachedPortrait = isPortrait;
      cachedDpr = dpr;
      cachedTheme = currentTheme;
      cachedReduced = reducedMotion;

      const p = CHART_PALETTES[currentTheme];

      // 1 & 2. Screen-space static backdrop: base gradient + atmospheric glow + graticule grid
      const pixelW = Math.max(1, Math.floor(width * dpr));
      const pixelH = Math.max(1, Math.floor(height * dpr));
      if (bgCanvas.width !== pixelW || bgCanvas.height !== pixelH) {
        bgCanvas.width = pixelW;
        bgCanvas.height = pixelH;
      } else {
        bgCtx.setTransform(1, 0, 0, 1, 0, 0);
        bgCtx.clearRect(0, 0, pixelW, pixelH);
      }
      bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const bgGrad = bgCtx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, p.bgTop);
      bgGrad.addColorStop(0.55, p.bgMid);
      bgGrad.addColorStop(1, p.bgBot);
      bgCtx.fillStyle = bgGrad;
      bgCtx.fillRect(0, 0, width, height);

      const atm = bgCtx.createRadialGradient(anchorX, anchorY, 10, anchorX, anchorY, Math.max(width, height) * 0.65);
      atm.addColorStop(0, p.atmInner);
      atm.addColorStop(0.55, p.atmMid);
      atm.addColorStop(1, p.atmOuter);
      bgCtx.fillStyle = atm;
      bgCtx.fillRect(0, 0, width, height);

      const gridStep = 72;
      bgCtx.strokeStyle = p.grid;
      bgCtx.lineWidth = 1;
      bgCtx.beginPath();
      for (let gx = (anchorX % gridStep) - gridStep; gx < width; gx += gridStep) {
        bgCtx.moveTo(gx, 0);
        bgCtx.lineTo(gx, height);
      }
      for (let gy = (anchorY % gridStep) - gridStep; gy < height; gy += gridStep) {
        bgCtx.moveTo(0, gy);
        bgCtx.lineTo(width, gy);
      }
      bgCtx.stroke();

      // Compute visible world bounds across maximum drift, parallax, and micro-zoom
      const minZoom = reducedMotion ? 1 : 1.018 - (isPortrait ? 0.012 : 0.022);
      const maxZoom = reducedMotion ? 1 : 1.018 + (isPortrait ? 0.012 : 0.022);
      const centerX = isPortrait ? 0 : -26;
      const centerY = isPortrait ? 6 : -16;
      const driftAmpX = isPortrait ? 6 : 24;
      const driftAmpY = isPortrait ? 4 : 14;
      const maxShiftX = reducedMotion ? 0 : driftAmpX + 14;
      const maxShiftY = reducedMotion ? 0 : driftAmpY + 10;
      const minWorldScale = Math.max(1e-4, baseScale * minZoom);

      const visMinX = (0 - anchorX) / minWorldScale - centerX - maxShiftX - 16;
      const visMaxX = (width - anchorX) / minWorldScale - centerX + maxShiftX + 16;
      const visMinY = (0 - anchorY) / minWorldScale - centerY - maxShiftY - 16;
      const visMaxY = (height - anchorY) / minWorldScale - centerY + maxShiftY + 16;
      const texScale = baseScale * maxZoom * dpr;

      // World Under-Layer: parks, elevation contours, callouts, 2.5D city blocks, riverbanks, bathymetry, Koh Pich
      if (configureWorldLayer(worldUnder, visMinX, visMinY, visMaxX, visMaxY, WORLD_UNDER_BOUNDS, texScale)) {
        const uCtx = worldUnder.ctx;

        // Parks
        const parks = isPortrait ? MOBILE_PARKS : DESKTOP_PARKS;
        uCtx.fillStyle = p.parkFill;
        parks.forEach(([px, py, rx, ry, rot]) => {
          uCtx.beginPath();
          uCtx.ellipse(px, py, rx, ry, rot, 0, TAU);
          uCtx.fill();
        });

        // Topographic elevation contours + elevation micro-callouts
        HILLS.forEach((h) => {
          for (let r = 1; r <= h.rings; r++) {
            const frac = r / h.rings;
            drawSmoothContour(uCtx, h.x, h.y, h.rx * frac, h.ry * frac, h.rot, h.wobble, h.phase);
            uCtx.strokeStyle = r % 3 === 0 ? p.contourMajor : p.contourMinor;
            uCtx.lineWidth = r % 3 === 0 ? 1.1 : 0.75;
            uCtx.stroke();
          }
        });

        if (!isPortrait) {
          uCtx.font = '500 8.5px "IBM Plex Mono", ui-monospace, monospace';
          uCtx.fillStyle = p.microLabel;
          uCtx.textAlign = 'center';
          uCtx.textBaseline = 'middle';
          ELEVATION_CALLOUTS.forEach((ec) => uCtx.fillText(ec.text, ec.x, ec.y));
        }

        // 2.5D Urban block footprints (batched by fillStyle to minimize state switches)
        uCtx.fillStyle = p.blockShadow;
        for (let i = 0; i < CITY_BLOCKS.length; i++) {
          const b = CITY_BLOCKS[i];
          uCtx.fillRect(b.x + 1.5, b.y + 1.8, b.w, b.h);
        }
        uCtx.fillStyle = p.blockFill;
        for (let i = 0; i < CITY_BLOCKS.length; i++) {
          const b = CITY_BLOCKS[i];
          uCtx.fillRect(b.x, b.y, b.w, b.h);
        }
        uCtx.fillStyle = p.blockTopEdge;
        for (let i = 0; i < CITY_BLOCKS.length; i++) {
          const b = CITY_BLOCKS[i];
          uCtx.fillRect(b.x, b.y, b.w, 1);
        }

        // Chaktomuk 4-river confluence + bathymetric shelf contours
        uCtx.fillStyle = p.riverFill;
        uCtx.strokeStyle = p.riverStroke;
        uCtx.lineWidth = 1.7;

        uCtx.beginPath();
        uCtx.moveTo(195, -560);
        uCtx.bezierCurveTo(220, -280, 232, -90, 244, 80);
        uCtx.bezierCurveTo(250, 240, 224, 410, 212, 580);
        uCtx.lineTo(318, 580);
        uCtx.bezierCurveTo(328, 380, 336, 195, 344, 45);
        uCtx.bezierCurveTo(368, -115, 340, -320, 305, -560);
        uCtx.closePath();
        uCtx.fill();
        uCtx.stroke();

        uCtx.beginPath();
        uCtx.moveTo(318, -22);
        uCtx.bezierCurveTo(435, -75, 560, -185, 720, -270);
        uCtx.lineTo(720, 360);
        uCtx.bezierCurveTo(535, 240, 415, 165, 318, 108);
        uCtx.closePath();
        uCtx.fill();
        uCtx.stroke();

        uCtx.strokeStyle = p.bathymetry;
        uCtx.lineWidth = 0.9;
        uCtx.beginPath();
        uCtx.moveTo(214, -520);
        uCtx.bezierCurveTo(236, -260, 248, -80, 258, 82);
        uCtx.bezierCurveTo(262, 235, 240, 395, 228, 540);
        uCtx.moveTo(292, -520);
        uCtx.bezierCurveTo(322, -300, 346, -110, 326, 48);
        uCtx.bezierCurveTo(318, 195, 310, 375, 302, 540);
        uCtx.moveTo(342, -6);
        uCtx.bezierCurveTo(450, -56, 568, -162, 700, -236);
        uCtx.stroke();

        // Koh Pich island
        uCtx.fillStyle = p.islandFill;
        uCtx.strokeStyle = p.riverStroke;
        uCtx.lineWidth = 1.5;
        uCtx.beginPath();
        uCtx.ellipse(358, 162, 36, 66, 0.08, 0, TAU);
        uCtx.fill();
        uCtx.stroke();
      }

      // World Road-Layer: district streets, major roads, roundabouts, bridge lamps
      if (configureWorldLayer(worldRoad, visMinX, visMinY, visMaxX, visMaxY, WORLD_ROAD_BOUNDS, texScale)) {
        const rCtx = worldRoad.ctx;
        rCtx.lineCap = 'round';
        rCtx.lineJoin = 'round';
        rCtx.strokeStyle = p.minorStreet;
        rCtx.lineWidth = 1;
        rCtx.beginPath();
        DISTRICT_STREETS.forEach(([x1, y1, x2, y2]) => {
          rCtx.moveTo(x1, y1);
          rCtx.lineTo(x2, y2);
        });
        rCtx.stroke();

        if (p.majorRoadCasing) {
          rCtx.strokeStyle = p.majorRoadCasing;
          rCtx.lineWidth = 3.8;
          MAJOR_ROADS.forEach((road) => drawRoadPolyline(rCtx, road));
        }
        rCtx.strokeStyle = p.majorRoad;
        rCtx.lineWidth = 2.2;
        MAJOR_ROADS.forEach((road) => drawRoadPolyline(rCtx, road));

        [
          [75, -185, 13],
          [85, 168, 11],
        ].forEach(([rx, ry, rad]) => {
          rCtx.beginPath();
          rCtx.arc(rx, ry, rad, 0, TAU);
          rCtx.fillStyle = p.roundaboutFill;
          rCtx.fill();
          rCtx.strokeStyle = p.roundaboutStroke;
          rCtx.lineWidth = 2;
          rCtx.stroke();
        });

        if (!isPortrait) {
          BRIDGE_LAMPS.forEach(([lx, ly]) => {
            if (p.lampHalo !== 'rgba(217, 119, 6, 0)') {
              rCtx.fillStyle = p.lampHalo;
              rCtx.beginPath();
              rCtx.arc(lx, ly, 4, 0, TAU);
              rCtx.fill();
            }
            rCtx.fillStyle = p.lampCore;
            rCtx.beginPath();
            rCtx.arc(lx, ly, 1.2, 0, TAU);
            rCtx.fill();
          });
        }
      }

      // World Top-Layer: shelters, landmark silhouettes, static labels
      if (configureWorldLayer(worldTop, visMinX, visMinY, visMaxX, visMaxY, WORLD_TOP_BOUNDS, texScale)) {
        const tCtx = worldTop.ctx;

        const shelters = isPortrait ? MOBILE_SHELTERS : DESKTOP_SHELTERS;
        shelters.forEach(([sx, sy]) => drawDryShelter(tCtx, sx, sy, p));

        if (isPortrait) {
          drawWatPhnomStupa(tCtx, -8, -68, p, 0.5);
          drawRoyalPalaceRoof(tCtx, 160, -14, p, 0.5);
        } else {
          drawWatPhnomStupa(tCtx, 75, -185, p, 0.5);
          drawRoyalPalaceRoof(tCtx, 148, -22, p, 0.5);
          drawIndependenceMonument(tCtx, 85, 168, p, 0.5);
        }

        const labels = isPortrait ? MOBILE_LABELS : DESKTOP_LABELS;
        tCtx.textAlign = 'center';
        tCtx.textBaseline = 'middle';
        tCtx.lineJoin = 'round';
        labels.forEach((lbl) => {
          tCtx.font =
            lbl.kind === 'river'
              ? 'italic 600 10.5px Inter, system-ui, sans-serif'
              : '600 10.5px Inter, system-ui, sans-serif';
          tCtx.lineWidth = 3;
          tCtx.strokeStyle = p.labelHalo;
          tCtx.strokeText(lbl.text, lbl.x, lbl.y);
          tCtx.fillStyle = lbl.kind === 'river' ? p.labelRiver : p.labelPlace;
          tCtx.fillText(lbl.text, lbl.x, lbl.y);
        });
      }
    };

    const drawFrame = (now: number) => {
      if (width <= 0 || height <= 0) return;
      const currentTheme = themeRef.current;
      const p = CHART_PALETTES[currentTheme];
      const elapsed = reducedMotion ? 0 : Math.max(0, now - EPOCH_MS);
      const isPortrait = height > width;
      const isLandscapeWide = width >= 768 && width >= height;
      const glowPulse = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(elapsed * 0.0022);

      // 16s Choreographed Story Envelope
      const storyT = reducedMotion ? 0.85 : (elapsed % STORY_PERIOD_MS) / STORY_PERIOD_MS;

      // Beat 1: Storm arrival & rain surge
      const stormActive = reducedMotion
        ? 0
        : storyT < 0.06
          ? storyT / 0.06
          : storyT < 0.42
            ? 1
            : storyT < 0.78
              ? 1 - (storyT - 0.42) / 0.36
              : 0;
      const rainIntensity = 1 + 0.75 * stormActive;

      // Flood basin swell (10 cm -> 24 cm during storm)
      const floodSwell = reducedMotion
        ? 1.0
        : storyT < 0.30
          ? lerp(0.76, 1.08, easeInOutCubic(clamp01(storyT / 0.30)))
          : storyT < 0.72
            ? 1.08 - 0.08 * ((storyT - 0.30) / 0.42)
            : 1.0 - 0.24 * easeInOutCubic(clamp01((storyT - 0.86) / 0.14));

      // Beat 2: Direct shortcut flooded -> dims to ghost
      const blockedAlpha = reducedMotion
        ? 0.26
        : storyT < 0.22
          ? 0
          : storyT < 0.30
            ? easeOutCubic((storyT - 0.22) / 0.08) * 0.92
            : storyT < 0.46
              ? 0.92
              : storyT < 0.56
                ? lerp(0.92, 0.24, easeInOutCubic((storyT - 0.46) / 0.10))
                : storyT < 0.92
                  ? 0.24
                  : lerp(0.24, 0, (storyT - 0.92) / 0.08);
      const blockedPulse = reducedMotion ? 0 : storyT >= 0.26 && storyT <= 0.50 ? 1 : 0;

      // Beat 3 & 4: Plov Chrok dry bypass progressive draw -> comet glide -> hold -> seamless fade
      const dryDraw = reducedMotion
        ? 1
        : storyT < 0.46
          ? 0
          : storyT < 0.66
            ? easeInOutCubic((storyT - 0.46) / 0.20)
            : 1;
      const dryAlpha = reducedMotion
        ? 1
        : storyT < 0.46
          ? 0.14
          : storyT < 0.52
            ? lerp(0.14, 1, (storyT - 0.46) / 0.06)
            : storyT < 0.94
              ? 1
              : lerp(1, 0.14, (storyT - 0.94) / 0.06);
      const dryBeaconT = reducedMotion ? 0.58 : storyT >= 0.62 && storyT <= 0.88 ? (storyT - 0.62) / 0.26 : -1;
      const arrivalBloom = !reducedMotion && storyT >= 0.84 && storyT <= 0.96 ? (storyT - 0.84) / 0.12 : -1;

      smoothPx += (targetPx - smoothPx) * 0.06;
      smoothPy += (targetPy - smoothPy) * 0.06;

      const anchorX = isLandscapeWide ? Math.max(220, (width - 480) * 0.52) : width * 0.5;
      const anchorY = isPortrait ? height * 0.205 : height * 0.5;
      const baseScale = isPortrait
        ? Math.max(0.58, Math.min((width - 44) / 370, (height * 0.34) / 145))
        : isLandscapeWide
          ? Math.min(1.36, Math.max(0.84, Math.min((width - 360) / 760, height / 640)))
          : Math.min(1.12, Math.max(0.72, Math.min(width / 640, height / 460)));

      ensureStaticCaches(currentTheme, isPortrait, anchorX, anchorY, baseScale);

      // 1 & 2. Blit cached screen-space backdrop (base gradient + atm + grid) 1:1 in device pixels
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(bgCanvas, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Distant monsoon horizon sheet-lightning shimmer near Beat 1 peak rain (0.21..0.26)
      if (!reducedMotion && storyT >= 0.21 && storyT <= 0.26) {
        const flash = Math.sin(((storyT - 0.21) / 0.05) * Math.PI) * 0.11;
        const lg = ctx.createRadialGradient(width * 0.72, height * 0.14, 10, width * 0.72, height * 0.14, width * 0.58);
        lg.addColorStop(0, `rgba(${p.lightning}, ${flash})`);
        lg.addColorStop(1, `rgba(${p.lightning}, 0)`);
        ctx.fillStyle = lg;
        ctx.fillRect(0, 0, width, height);
      }

      // Living camera glide + desktop pointer parallax
      const driftAmpX = isPortrait ? 6 : 24;
      const driftAmpY = isPortrait ? 4 : 14;
      const driftX = reducedMotion ? 0 : Math.sin((elapsed / 22_000) * TAU) * driftAmpX + smoothPx;
      const driftY = reducedMotion ? 0 : Math.cos((elapsed / 26_000) * TAU) * driftAmpY + smoothPy;
      const microZoom = reducedMotion ? 1 : 1.018 + (isPortrait ? 0.012 : 0.022) * Math.sin((elapsed / 24_000) * TAU);
      const scale = baseScale * microZoom;

      ctx.save();
      ctx.translate(anchorX, anchorY);
      ctx.scale(scale, scale);
      ctx.translate((isPortrait ? 0 : -26) + driftX, (isPortrait ? 6 : -16) + driftY);

      // 3-6a. Blit cached static world under-layer (parks, contours, 2.5D blocks, riverbanks, bathymetry, Koh Pich)
      if (!worldUnder.empty) {
        ctx.drawImage(worldUnder.canvas, worldUnder.minX, worldUnder.minY, worldUnder.drawW, worldUnder.drawH);
      }

      // Dynamic river current dashes
      const riverShift = reducedMotion ? 0 : (elapsed * 0.022) % 44;
      ctx.strokeStyle = p.riverFlow;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([14, 30]);
      ctx.lineDashOffset = -riverShift;
      ctx.beginPath();
      ctx.moveTo(262, -480);
      ctx.bezierCurveTo(278, -220, 290, -20, 282, 180);
      ctx.bezierCurveTo(274, 340, 266, 460, 258, 540);
      ctx.stroke();
      ctx.setLineDash([]);

      // River raindrop ripples
      if (!reducedMotion) {
        ctx.lineWidth = 1.1;
        for (let i = 0; i < RIVER_DROPS.length; i++) {
          const drop = RIVER_DROPS[i];
          const rp = (elapsed * 0.00034 + drop.phase) % 1;
          ctx.strokeStyle = `${p.riverRipple}${(1 - rp) * 0.35})`;
          ctx.beginPath();
          ctx.arc(drop.x, drop.y, 4 + rp * 22, 0, TAU);
          ctx.stroke();
        }
      }

      // Soft drifting Mekong monsoon mist veils
      if (!isPortrait) {
        const mistDrift = reducedMotion ? 0 : Math.sin(elapsed * 0.00018) * 18;
        const m0x = 300 + mistDrift;
        const m1x = 365 - mistDrift * 0.8;
        const mg0 = ctx.createRadialGradient(m0x, -70, 6, m0x, -70, 120);
        mg0.addColorStop(0, `rgba(${p.mistRgb}, 0.048)`);
        mg0.addColorStop(1, `rgba(${p.mistRgb}, 0)`);
        ctx.fillStyle = mg0;
        ctx.beginPath();
        ctx.arc(m0x, -70, 120, 0, TAU);
        ctx.fill();

        const mg1 = ctx.createRadialGradient(m1x, 75, 6, m1x, 75, 110);
        mg1.addColorStop(0, `rgba(${p.mistRgb}, 0.048)`);
        mg1.addColorStop(1, `rgba(${p.mistRgb}, 0)`);
        ctx.fillStyle = mg1;
        ctx.beginPath();
        ctx.arc(m1x, 75, 110, 0, TAU);
        ctx.fill();
      }

      // Green-season lotus & water lily clusters
      const lotusClusters = isPortrait ? MOBILE_LOTUS_CLUSTERS : DESKTOP_LOTUS_CLUSTERS;
      for (let i = 0; i < lotusClusters.length; i++) {
        drawLotusCluster(ctx, lotusClusters[i], p, elapsed, reducedMotion);
      }

      // Gliding Pratib lantern boats & Bon Om Touk river craft
      if (isPortrait) {
        const boatNorm = reducedMotion ? 0.45 : elapsed / 24_000;
        sampleLinearPathInto(MOBILE_BOAT_PATH, boatNorm, scratchPos);
        drawRiverBoat(ctx, scratchPos.x, scratchPos.y, scratchPos.angle, true, p, glowPulse);
      } else {
        for (let i = 0; i < BOAT_PATHS.length; i++) {
          const boat = BOAT_PATHS[i];
          const boatNorm = reducedMotion ? boat.offset : elapsed / boat.period + boat.offset;
          sampleLinearPathInto(boat.pts, boatNorm, scratchPos);
          drawRiverBoat(ctx, scratchPos.x, scratchPos.y, scratchPos.angle, boat.lantern, p, glowPulse);
        }
      }

      // 7. Monsoon storm cell drifting eastward + subtle radar sweep
      if (!reducedMotion && stormActive > 0.01) {
        const stormX = isPortrait ? lerp(-140, 120, storyT) : lerp(-260, 210, storyT);
        const stormY = isPortrait ? 16 : -45;
        const stormR = isPortrait ? 95 : 175;
        const sg = ctx.createRadialGradient(stormX, stormY, 8, stormX, stormY, stormR);
        sg.addColorStop(0, `${p.stormCloud}${0.12 * stormActive})`);
        sg.addColorStop(0.55, `${p.stormCloud}${0.05 * stormActive})`);
        sg.addColorStop(1, `${p.stormCloud}0)`);
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(stormX, stormY, stormR, 0, TAU);
        ctx.fill();
      }

      if (!reducedMotion) {
        const radarAngle = (elapsed * 0.00042) % TAU;
        const radarR = 390;
        if (cachedRadarTheme !== currentTheme || !cachedRadarGrad) {
          const sweep = ctx.createRadialGradient(180, -20, 12, 180, -20, radarR);
          sweep.addColorStop(0, `${p.radarBase}0.06)`);
          sweep.addColorStop(0.7, `${p.radarBase}0.02)`);
          sweep.addColorStop(1, `${p.radarBase}0)`);
          cachedRadarGrad = sweep;
          cachedRadarTheme = currentTheme;
        }
        ctx.fillStyle = cachedRadarGrad;
        ctx.beginPath();
        ctx.moveTo(180, -20);
        ctx.arc(180, -20, radarR, radarAngle - 0.45, radarAngle);
        ctx.closePath();
        ctx.fill();
      }

      // 8. Blit cached static road network (district streets, major roads, roundabouts, bridge lamps)
      if (!worldRoad.empty) {
        ctx.drawImage(worldRoad.canvas, worldRoad.minX, worldRoad.minY, worldRoad.drawW, worldRoad.drawH);
      }

      // Rainy-season motorbike/tuk-tuk riders in colorful ponchos on dry avenues
      if (!isPortrait) {
        for (let i = 0; i < DRY_RIDERS.length; i++) {
          const rider = DRY_RIDERS[i];
          const rNorm = reducedMotion ? rider.offset : elapsed / rider.period + rider.offset;
          sampleLinearPathInto(rider.pts, rNorm, scratchPos);
          ctx.save();
          ctx.translate(scratchPos.x, scratchPos.y);
          ctx.rotate(scratchPos.angle);
          ctx.fillStyle = p.headlight;
          ctx.beginPath();
          ctx.moveTo(2, 0);
          ctx.lineTo(18, -5.5);
          ctx.lineTo(18, 5.5);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = rider.poncho;
          ctx.beginPath();
          ctx.arc(0, 0, 2.7, 0, TAU);
          ctx.fill();
          ctx.restore();
        }
      }

      // 9. Muted amber flood basins (responding dynamically to the storm story arc)
      const basins = isPortrait ? MOBILE_FLOOD_BASINS : DESKTOP_FLOOD_BASINS;
      if (!isPortrait) {
        ctx.font = '600 8.5px "IBM Plex Mono", ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
      }
      for (let i = 0; i < basins.length; i++) {
        const b = basins[i];
        const breathe = reducedMotion ? 1 : 1 + 0.045 * Math.sin(elapsed * 0.0016 + b.phase);
        const swell = b.primary ? floodSwell : lerp(0.9, 1.04, clamp01(floodSwell - 0.1));
        const rx = b.rx * breathe * swell;
        const ry = b.ry * breathe * swell;

        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.rot);
        ctx.scale(1, ry / rx);
        const g = ctx.createRadialGradient(0, 0, 2, 0, 0, rx);
        g.addColorStop(0, p.floodCore);
        g.addColorStop(0.62, p.floodMid);
        g.addColorStop(1, p.floodEdge);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, TAU);
        ctx.fill();
        ctx.restore();

        drawSmoothContour(ctx, b.x, b.y, rx * 0.78, ry * 0.78, b.rot, 0.06, b.phase);
        ctx.strokeStyle = p.floodDash;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 5]);
        ctx.stroke();
        ctx.setLineDash([]);

        if (!reducedMotion) {
          ctx.lineWidth = 1.0;
          for (let oi = 0; oi < 2; oi++) {
            const offset = oi * 0.5;
            const rp = (elapsed * 0.00038 + b.phase * 0.15 + offset) % 1;
            drawSmoothContour(ctx, b.x, b.y, rx * (0.28 + rp * 0.62), ry * (0.28 + rp * 0.62), b.rot, 0.05, b.phase);
            ctx.strokeStyle = `${p.floodRipple}${(1 - rp) * 0.34})`;
            ctx.stroke();
          }
        }

        if (!isPortrait && b.maxCm) {
          const cm = b.primary
            ? reducedMotion
              ? b.maxCm
              : Math.round(lerp(10, b.maxCm, clamp01((floodSwell - 0.76) / 0.32)))
            : b.maxCm;
          ctx.fillStyle = p.floodMicro;
          ctx.fillText(`${cm} cm`, b.x, b.y - (b.primary ? 11 : 0));
        }
      }

      // 11. Beat 2: Flooded direct shortcut (pulses warning coral -> dims to dashed ghost)
      const blockedSpline = isPortrait ? MOBILE_BLOCKED_SPLINE : DESKTOP_BLOCKED_SPLINE;
      if (blockedAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = blockedAlpha;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (blockedPulse > 0) {
          ctx.strokeStyle = p.blockedGlow;
          ctx.lineWidth = 8.5;
          drawPolyline(ctx, blockedSpline);
        }

        ctx.strokeStyle = p.blockedCore;
        ctx.lineWidth = blockedPulse > 0 ? 2.4 : 1.7;
        ctx.setLineDash([5, 6]);
        drawPolyline(ctx, blockedSpline);
        ctx.setLineDash([]);

        // Flood-block warning badge inside the primary Phsar Depo flood basin
        const bx = isPortrait ? -62 : -135;
        const by = isPortrait ? 32 : -62;
        if (blockedPulse > 0 && !reducedMotion) {
          const ringT = (elapsed * 0.0014) % 1;
          ctx.beginPath();
          ctx.arc(bx, by, 7 + ringT * 14, 0, TAU);
          ctx.strokeStyle = p.blockedCore;
          ctx.lineWidth = 1.4 * (1 - ringT);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(bx, by, 6.2, 0, TAU);
        ctx.fillStyle = p.blockedBadgeBg;
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = p.blockedCore;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(bx - 2.3, by - 2.3);
        ctx.lineTo(bx + 2.3, by + 2.3);
        ctx.moveTo(bx + 2.3, by - 2.3);
        ctx.lineTo(bx - 2.3, by + 2.3);
        ctx.stroke();
        ctx.restore();
      }

      // 12. Beat 3 & 4: Luminous Plov Chrok dry bypass (progressive draw + comet wake + start/end pins)
      const spline = isPortrait ? MOBILE_SPLINE : DESKTOP_SPLINE;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Quiet baseline preview when route hasn't drawn yet
      if (dryDraw < 1) {
        ctx.save();
        ctx.globalAlpha = 0.14;
        ctx.strokeStyle = p.routeCore;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 8]);
        drawPolyline(ctx, spline);
        ctx.restore();
      }

      if (dryDraw > 0.01) {
        ctx.save();
        ctx.globalAlpha = dryAlpha;

        ctx.strokeStyle = p.routeGlow;
        ctx.lineWidth = 12;
        drawPartialSpline(ctx, spline, dryDraw);

        ctx.strokeStyle = p.routeCore;
        ctx.lineWidth = 3.6;
        drawPartialSpline(ctx, spline, dryDraw);

        ctx.strokeStyle = p.routeDash;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([8, 16]);
        ctx.lineDashOffset = reducedMotion ? 0 : -(elapsed * 0.036);
        drawPartialSpline(ctx, spline, dryDraw);
        ctx.setLineDash([]);

        // Comet wake & leading beacon
        if (dryBeaconT >= 0 && dryBeaconT <= 1) {
          if (!reducedMotion) {
            const wakeSteps = 22;
            const wakeSpan = 0.18;
            for (let i = 0; i < wakeSteps; i++) {
              const f0 = i / wakeSteps;
              const f1 = (i + 1) / wakeSteps;
              const t0 = dryBeaconT - (1 - f0) * wakeSpan;
              const t1 = dryBeaconT - (1 - f1) * wakeSpan;
              if (t1 < 0) continue;
              sampleSplineInto(spline, Math.max(0, t0), scratchPt0);
              sampleSplineInto(spline, t1, scratchPt1);
              const fade = f1 * f1;
              ctx.strokeStyle = `rgba(${p.cometRgb}, ${fade * 0.90})`;
              ctx.lineWidth = 2.4 + fade * 3.8;
              ctx.beginPath();
              ctx.moveTo(scratchPt0.x, scratchPt0.y);
              ctx.lineTo(scratchPt1.x, scratchPt1.y);
              ctx.stroke();
            }
          }

          sampleSplineInto(spline, dryBeaconT, scratchBeacon);
          const halo = ctx.createRadialGradient(scratchBeacon.x, scratchBeacon.y, 1, scratchBeacon.x, scratchBeacon.y, 17);
          halo.addColorStop(0, `rgba(${p.cometRgb}, 0.88)`);
          halo.addColorStop(0.5, `rgba(${p.cometRgb}, 0.28)`);
          halo.addColorStop(1, `rgba(${p.cometRgb}, 0)`);
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(scratchBeacon.x, scratchBeacon.y, 17, 0, TAU);
          ctx.fill();

          ctx.beginPath();
          ctx.arc(scratchBeacon.x, scratchBeacon.y, 3.8, 0, TAU);
          ctx.fillStyle = p.beaconCore;
          ctx.fill();
        }
        ctx.restore();
      }

      // Start pin (always anchored and clear)
      const startPt = spline[0];
      const startPulse = reducedMotion ? 0 : 0.5 + 0.5 * Math.sin(elapsed * 0.003);
      ctx.beginPath();
      ctx.arc(startPt.x, startPt.y, 7.5 + startPulse * 1.6, 0, TAU);
      ctx.fillStyle = p.pinBg;
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = p.pinRing;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(startPt.x, startPt.y, 2.8, 0, TAU);
      ctx.fillStyle = p.pinFill;
      ctx.fill();

      // Destination pin + emerald arrival sonar ring on Beat 3 completion
      const endPt = spline[spline.length - 1];
      if (arrivalBloom >= 0) {
        ctx.beginPath();
        ctx.arc(endPt.x, endPt.y, 7 + arrivalBloom * 22, 0, TAU);
        ctx.strokeStyle = `rgba(${p.arrivalRing}, ${(1 - arrivalBloom) * 0.85})`;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      } else if (!reducedMotion) {
        const sonar = (elapsed * 0.00055) % 1;
        ctx.beginPath();
        ctx.arc(endPt.x, endPt.y, 7 + sonar * 15, 0, TAU);
        ctx.strokeStyle = `rgba(${p.cometRgb}, ${(1 - sonar) * 0.55})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(endPt.x, endPt.y, 6.8, 0, TAU);
      ctx.fillStyle = p.pinFill;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = p.beaconCore;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(endPt.x, endPt.y, 2.3, 0, TAU);
      ctx.fillStyle = p.beaconCore;
      ctx.fill();
      ctx.restore();

      // 9b, 10, 13. Blit cached static top layer (shelters, landmark silhouettes, static labels)
      if (!worldTop.empty) {
        ctx.drawImage(worldTop.canvas, worldTop.minX, worldTop.minY, worldTop.drawW, worldTop.drawH);
      }

      ctx.restore();

      // 14. Layered monsoon rain streaks (batched into 2 draw calls)
      if (!reducedMotion) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineWidth = 1.1;
        ctx.strokeStyle = p.rain;
        const activeCount = Math.min(RAIN_STREAKS.length, Math.round(30 * rainIntensity));
        const spanW = width + 160;
        const spanH = height + 160;
        const speedFactor = 0.9 + 0.25 * stormActive;
        const alphaBase = 0.85 + 0.25 * stormActive;

        for (let layer = 0; layer < 2; layer++) {
          ctx.globalAlpha = (layer === 0 ? 0.62 : 1.0) * alphaBase;
          ctx.beginPath();
          for (let i = layer; i < activeCount; i += 2) {
            const st = RAIN_STREAKS[i];
            const speed = st.speed * speedFactor;
            const rx = (((st.xSeed * spanW - elapsed * speed * 0.35) % spanW) + spanW) % spanW - 80;
            const ry = ((st.ySeed * spanH + elapsed * speed) % spanH) - 80;
            ctx.moveTo(rx, ry);
            ctx.lineTo(rx - st.len * 0.35, ry + st.len);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    };

    drawOnceRef.current = () => {
      if (!document.hidden && reducedMotion) drawFrame(performance.now());
    };

    const tick = (now: number) => {
      if (document.hidden || disposed) {
        rafId = 0;
        return;
      }
      drawFrame(now);
      if (!reducedMotion) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const startOrStop = () => {
      cancelAnimationFrame(rafId);
      rafId = 0;
      if (document.hidden || disposed) return;
      if (reducedMotion) {
        drawFrame(performance.now());
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    const onResize = () => {
      resize();
      if (!document.hidden) drawFrame(performance.now());
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || width < 768) return;
      targetPx = ((event.clientX / Math.max(1, width)) - 0.5) * -24;
      targetPy = ((event.clientY / Math.max(1, height)) - 0.5) * -16;
    };

    const onMotionChange = (event: MediaQueryListEvent) => {
      reducedMotion = event.matches;
      startOrStop();
    };

    startOrStop();
    document.addEventListener('visibilitychange', startOrStop);
    window.addEventListener('resize', onResize);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    motionQuery.addEventListener('change', onMotionChange);
    document.fonts?.ready?.then(() => {
      if (disposed) return;
      invalidateStaticCache();
      if (!document.hidden && reducedMotion) drawFrame(performance.now());
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      drawOnceRef.current = null;
      document.removeEventListener('visibilitychange', startOrStop);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      motionQuery.removeEventListener('change', onMotionChange);
      bgCanvas.width = 0;
      bgCanvas.height = 0;
      worldUnder.canvas.width = 0;
      worldUnder.canvas.height = 0;
      worldRoad.canvas.width = 0;
      worldRoad.canvas.height = 0;
      worldTop.canvas.width = 0;
      worldTop.canvas.height = 0;
    };
  }, []);

  return (
    <div className="m-bg" aria-hidden="true">
      <canvas ref={canvasRef} className="m-bg-canvas" />
      <div className="m-bg-tint" />
    </div>
  );
}
