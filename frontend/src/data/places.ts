import type { LatLng, Place, Shelter, ShelterType } from '../types';

export const HOME: LatLng = [11.5720,104.8970];

export const LIVE_HEADING: {
  deg: number | null;
  gpsDeg: number | null;
  compassDeg: number | null;
  speedMps: number;
  accuracyM: number;
  gpsUpdatedAt: number;
  source: 'compass' | 'gps' | 'none';
} = {
  deg: null,
  gpsDeg: null,
  compassDeg: null,
  speedMps: 0,
  accuracyM: 25,
  gpsUpdatedAt: 0,
  source: 'none',
};

export function setLiveHeading(deg: number, source: 'compass' | 'gps'): void {
  if (!Number.isFinite(deg)) return;
  const norm = ((deg % 360) + 360) % 360;
  if (source === 'gps') {
    LIVE_HEADING.gpsDeg = norm;
    LIVE_HEADING.gpsUpdatedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  } else {
    LIVE_HEADING.compassDeg = norm;
  }
  LIVE_HEADING.deg = norm;
  LIVE_HEADING.source = source;
}

export function setLiveMotion(speedMps: number, accuracyM: number): void {
  LIVE_HEADING.speedMps = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  LIVE_HEADING.accuracyM = Number.isFinite(accuracyM) ? Math.max(1, accuracyM) : 25;
}

export function cardinalOf(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

export function isInPhnomPenh(lat: number, lng: number): boolean {
  return lat >= 9.8 && lat <= 14.8 && lng >= 102.2 && lng <= 107.7;
}

/** Updates HOME (and places[0]) in place when real browser GPS acquires a Phnom Penh fix. */
export function setHomeLocation(latLng: LatLng): void {
  HOME[0] = latLng[0];
  HOME[1] = latLng[1];
  places[0].n = 'Your Live Location';
  places[0].k = 'ទីតាំងផ្ទាល់របស់អ្នក';
}

export const places: Place[] = [
 {n:'Toul Kork',k:'ទួលគោក',p:HOME},
 {n:'BKK1',k:'បឹងកេងកង១',p:[11.5500,104.9240],sub:'Chamkar Mon'},
 {n:'Wat Phnom',k:'វត្តភ្នំ',p:[11.5762,104.9230],sub:'Daun Penh'},
 {n:'Aeon Mall 1',k:'អ៊ីអន ១',p:[11.5485,104.9320],sub:'Sothearos Blvd'},
 {n:'Royal Palace',k:'ព្រះបរមរាជវាំង',p:[11.5637,104.9311],sub:'Sisowath Quay'},
 {n:'Independence Monument',k:'វិមានឯករាជ្យ',p:[11.5564,104.9282],sub:'Norodom × Sihanouk'},
 {n:'Russian Market',k:'ផ្សារទួលទំពូង',p:[11.5404,104.9165],sub:'Tuol Tompoung'},
];

export const shelters: Shelter[] = [
 {n:'Sorya Mall',k:'ផ្សារទំនើបសុរិយា',p:[11.5690,104.9200],ty:'M'},
 {n:'Tela, Russian Blvd',k:'ស្ថានីយ៍ប្រេងតេឡា',p:[11.5738,104.9090],ty:'P'},
 {n:'Phsar Thmei arcade',k:'ផ្សារធំថ្មី',p:[11.5697,104.9210],ty:'K'},
 {n:'Caltex, Norodom × Sihanouk',k:'ខាល់តិច នរោត្តម',p:[11.5585,104.9280],ty:'P'},
 {n:'Aeon Mall 1 basement',k:'អ៊ីអន ១',p:[11.5485,104.9320],ty:'M'},
 {n:'PTT, Mao Tse Toung',k:'ស្ថានីយ៍ប្រេង PTT',p:[11.5500,104.9010],ty:'P'},
 {n:'Phsar Orussey',k:'ផ្សារអូរឫស្សី',p:[11.5655,104.9165],ty:'K'},
];

export const SHICON: Record<ShelterType, string> = {M:'mall',P:'fuel',K:'market'};
