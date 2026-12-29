import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import type {
  Channel,
  ChannelCategory,
  GuideResponse,
  LegacyGuideExport,
  Program,
  WindowMode,
} from '../types/epg.ts';

const EPG_URL = 'https://www.open-epg.com/files/belgium.xml.gz';
const BRUSSELS_TZ = 'Europe/Brussels';
const CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const FORCE_REFRESH_COOLDOWN_MS = 5 * 60 * 1000; // max. 1 geforceerde live fetch per 5 minuten

interface ChannelConfig {
  id: string;
  number: number;
  name: string;
  shortName: string;
  category: ChannelCategory;
  app: string;
  androidPackage: string;
  deepLink: string;
  accentColor: string;
  exactIds: string[];
  keywords: string[];
  excludeKeywords?: string[];
  exportOrder?: number;
}

// Gedeelde zenderconfiguratie (ook gebruikt door fetch_epg.py).
export const CHANNEL_CONFIGS: ChannelConfig[] = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'channels.json'), 'utf-8')
) as ChannelConfig[];

interface RawProgram {
  channelKey: string;
  title: string;
  startTs: number;
  endTs: number;
  genre: string;
  desc: string;
  episode?: string;
}

interface EpgCache {
  fetchedAt: number;
  source: 'live-xmltv' | 'seed-fallback';
  programsByChannel: Record<string, RawProgram[]>;
}

let memoryCache: EpgCache | null = null;
let inflightFetch: Promise<EpgCache> | null = null;
let lastForceRefreshAt = 0;

function extractText(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number') return String(val);
  if (Array.isArray(val)) {
    for (const item of val) {
      const t = extractText(item);
      if (t) return t;
    }
    return '';
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if ('#text' in obj) return extractText(obj['#text']);
  }
  return '';
}

function parseXmltvTimestamp(raw: string | undefined): number | null {
  if (!raw) return null;
  const clean = raw.trim();
  const match = clean.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2}))?/);
  if (!match) return null;
  const [, y, m, d, hh, mm, ss, sign, offH, offM] = match;
  const baseUtc = Date.UTC(
    Number(y),
    Number(m) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    Number(ss)
  );
  if (sign && offH && offM) {
    const offsetMins = (sign === '+' ? 1 : -1) * (Number(offH) * 60 + Number(offM));
    return baseUtc - offsetMins * 60_000;
  }
  return baseUtc;
}

function getBrusselsDateParts(ts: number): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: BRUSSELS_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ts));

  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || '0');
  const hour = get('hour') === 24 ? 0 : get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
  };
}

function brusselsWallToUtc(year: number, month: number, day: number, hour: number, minute = 0): number {
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 2; i++) {
    const actual = getBrusselsDateParts(utc);
    const desiredAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, 0);
    utc += desiredAsUtc - actualAsUtc;
  }
  return utc;
}

function formatBrusselsTime(ts: number): string {
  return new Intl.DateTimeFormat('nl-BE', {
    timeZone: BRUSSELS_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

function formatBrusselsDateTime(ts: number): string {
  const p = getBrusselsDateParts(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

function formatBrusselsDateLabel(ts: number, dayOffset: number): string {
  const formatted = new Intl.DateTimeFormat('nl-BE', {
    timeZone: BRUSSELS_TZ,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date(ts));
  if (dayOffset === 0) return `Vandaag · ${formatted}`;
  if (dayOffset === 1) return `Morgen · ${formatted}`;
  if (dayOffset === -1) return `Gisteren · ${formatted}`;
  return formatted;
}

function inferGenre(rawCategory: string, title: string, desc: string, channelId: string): string {
  if (rawCategory && rawCategory.toLowerCase() !== 'tv' && rawCategory.toLowerCase() !== 'unknown') {
    return rawCategory;
  }
  const text = `${title} ${desc}`.toLowerCase();

  if (channelId === 'ketnet' || /\b(ketnet|karrewiet|kabouter|samson|maya|smurfen|kinderen)\b/.test(text)) {
    return 'Jeugd';
  }
  if (/\b(journaal|nws|nieuws|weerbericht|het weer|terzake|de afspraak|météo|journal|jt |info|aktuell|actua)\b/.test(text)) {
    return 'Nieuws & Actua';
  }
  if (/\b(sport|voetbal|wielrennen|koers|sporza|champions league|formule 1|grand prix|tennis|veldrijden|jupiler|pro league)\b/.test(text)) {
    return 'Sport';
  }
  if (/\b(film|movie|bioscoop|thriller|komedie|action|actiefilm|sciencefiction|romantische komedie|regie:|met o\.a\.)\b/.test(text)) {
    return 'Film';
  }
  if (/\b(documentaire|docu|panorama|pano|vranckx|reizen|natuur|geschiedenis|erfgoed|wetenschap|arte reportage)\b/.test(text)) {
    return 'Documentaire';
  }
  if (/\b(thuis|familie|serie|aflevering|seizoen|season|episode|politieserie|misdaadserie|drama)\b/.test(text)) {
    return 'Serie & Fictie';
  }
  if (/\b(blokken|slimste mens|komen eten|the voice|blind getrouwd|quiz|spelprogramma|show|muziek|concert|talkshow)\b/.test(text)) {
    return 'Entertainment';
  }
  return 'Programma';
}

function matchChannelConfig(xmlId: string, displayName: string): string | null {
  const idLower = xmlId.trim().toLowerCase();
  const combined = `${xmlId} ${displayName}`.toLowerCase();

  // Pass 1: exact xmltv id match
  for (const cfg of CHANNEL_CONFIGS) {
    if (cfg.exactIds.includes(idLower)) {
      return cfg.id;
    }
  }

  // Pass 2: keyword fallback with exclusion guard
  for (const cfg of CHANNEL_CONFIGS) {
    if (cfg.excludeKeywords?.some((ex) => combined.includes(ex))) {
      continue;
    }
    if (cfg.keywords.some((kw) => combined.includes(kw))) {
      return cfg.id;
    }
  }
  return null;
}

function loadSeedFallback(): EpgCache {
  const seedPath = path.resolve(process.cwd(), 'data/seed-guide.json');
  const raw = JSON.parse(fs.readFileSync(seedPath, 'utf-8')) as LegacyGuideExport;
  const programsByChannel: Record<string, RawProgram[]> = {};
  for (const cfg of CHANNEL_CONFIGS) {
    programsByChannel[cfg.id] = [];
  }

  const nowParts = getBrusselsDateParts(Date.now());
  const windowStartHour = raw.windowStartHour ?? 17;

  for (const ch of raw.channels || []) {
    if (!programsByChannel[ch.id]) continue;
    for (const p of ch.programs || []) {
      const startTs = brusselsWallToUtc(nowParts.year, nowParts.month, nowParts.day, windowStartHour, 0) + p.startMins * 60_000;
      const endTs = startTs + p.durationMins * 60_000;
      programsByChannel[ch.id].push({
        channelKey: ch.id,
        title: p.title,
        startTs,
        endTs,
        genre: inferGenre(p.genre, p.title, p.desc, ch.id),
        desc: p.desc,
      });
    }
  }

  return {
    fetchedAt: Date.now(),
    source: 'seed-fallback',
    programsByChannel,
  };
}

async function fetchLiveXmltv(): Promise<EpgCache> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

  try {
    const response = await fetch(EPG_URL, {
      headers: { 'User-Agent': 'BEkijk-EPG/1.0' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from open-epg`);
    }

    const arrayBuf = await response.arrayBuffer();
    const rawBuf = Buffer.from(arrayBuf);
    const xmlStr = EPG_URL.endsWith('.gz')
      ? zlib.gunzipSync(rawBuf).toString('utf-8')
      : rawBuf.toString('utf-8');

    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      textNodeName: '#text',
      isArray: (name) => ['channel', 'programme', 'display-name', 'category', 'episode-num'].includes(name),
    });

    const parsed = parser.parse(xmlStr);
    const tv = parsed?.tv;
    if (!tv) {
      throw new Error('Invalid XMLTV root');
    }

    const xmlToChannelKey: Record<string, string> = {};
    const claimedKeys = new Set<string>();

    for (const ch of tv.channel || []) {
      const xmlId = String(ch['@_id'] || '');
      const disp = extractText(ch['display-name']);
      const matchedKey = matchChannelConfig(xmlId, disp);
      if (matchedKey && !claimedKeys.has(matchedKey)) {
        xmlToChannelKey[xmlId] = matchedKey;
        claimedKeys.add(matchedKey);
      }
    }

    const programsByChannel: Record<string, RawProgram[]> = {};
    for (const cfg of CHANNEL_CONFIGS) {
      programsByChannel[cfg.id] = [];
    }

    for (const prog of tv.programme || []) {
      const xmlCh = String(prog['@_channel'] || '');
      const channelKey = xmlToChannelKey[xmlCh];
      if (!channelKey) continue;

      const startTs = parseXmltvTimestamp(prog['@_start']);
      const endTs = parseXmltvTimestamp(prog['@_stop']);
      if (!startTs || !endTs || endTs <= startTs) continue;

      const title = extractText(prog.title) || 'Geen titel';
      const desc = extractText(prog.desc) || 'Geen beschrijving beschikbaar.';
      const rawCat = extractText(prog.category);
      const episode = extractText(prog['episode-num']) || undefined;

      programsByChannel[channelKey].push({
        channelKey,
        title,
        startTs,
        endTs,
        genre: inferGenre(rawCat, title, desc, channelKey),
        desc: desc.length > 320 ? `${desc.slice(0, 317)}...` : desc,
        episode,
      });
    }

    for (const key of Object.keys(programsByChannel)) {
      programsByChannel[key].sort((a, b) => a.startTs - b.startTs);
    }

    return {
      fetchedAt: Date.now(),
      source: 'live-xmltv',
      programsByChannel,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function getEpgCache(forceRefresh = false): Promise<EpgCache> {
  // Cooldown: een geforceerde refresh mag hoogstens 1x per 5 minuten echt
  // live fetchen; binnen die tijd geven we de bestaande cache terug.
  if (forceRefresh && memoryCache && Date.now() - lastForceRefreshAt < FORCE_REFRESH_COOLDOWN_MS) {
    return memoryCache;
  }
  if (forceRefresh) {
    lastForceRefreshAt = Date.now();
  }

  if (!forceRefresh && memoryCache && Date.now() - memoryCache.fetchedAt < CACHE_TTL_MS) {
    return memoryCache;
  }

  if (inflightFetch && !forceRefresh) {
    return inflightFetch;
  }

  inflightFetch = (async () => {
    try {
      const live = await fetchLiveXmltv();
      memoryCache = live;
      return live;
    } catch (err) {
      console.warn('[BEkijk] Live XMLTV fetch failed, using fallback:', err instanceof Error ? err.message : err);
      if (memoryCache) return memoryCache;
      const seed = loadSeedFallback();
      memoryCache = seed;
      return seed;
    } finally {
      inflightFetch = null;
    }
  })();

  return inflightFetch;
}

export async function buildGuideResponse(options: {
  dayOffset?: number;
  windowMode?: WindowMode;
  forceRefresh?: boolean;
}): Promise<GuideResponse> {
  const dayOffset = Math.max(-1, Math.min(2, options.dayOffset ?? 0));
  const windowMode: WindowMode = options.windowMode === 'primetime' ? 'primetime' : 'day';
  const cache = await getEpgCache(options.forceRefresh);

  const nowParts = getBrusselsDateParts(Date.now());
  const targetMidnightUtc = brusselsWallToUtc(nowParts.year, nowParts.month, nowParts.day + dayOffset, 0, 0);
  const targetParts = getBrusselsDateParts(targetMidnightUtc);

  const windowStartHour = windowMode === 'primetime' ? 17 : 6;
  const windowHours = windowMode === 'primetime' ? 9 : 20; // 17:00->02:00 or 06:00->02:00
  const windowEndHour = windowStartHour + windowHours;

  const windowStartTs = brusselsWallToUtc(
    targetParts.year,
    targetParts.month,
    targetParts.day,
    windowStartHour,
    0
  );
  const windowEndTs = windowStartTs + windowHours * 60 * 60 * 1000;

  const channels: Channel[] = CHANNEL_CONFIGS.map((cfg) => {
    const rawList = cache.programsByChannel[cfg.id] || [];
    const programs: Program[] = [];

    for (const raw of rawList) {
      if (raw.endTs <= windowStartTs || raw.startTs >= windowEndTs) continue;
      const clampedStart = Math.max(raw.startTs, windowStartTs);
      const clampedEnd = Math.min(raw.endTs, windowEndTs);
      const startMins = Math.max(0, Math.floor((clampedStart - windowStartTs) / 60_000));
      const actualDurationMins = Math.max(1, Math.round((raw.endTs - raw.startTs) / 60_000));
      const durationMins = Math.max(10, Math.round((clampedEnd - clampedStart) / 60_000));

      programs.push({
        id: `${cfg.id}-${raw.startTs}`,
        title: raw.title,
        start: formatBrusselsTime(raw.startTs),
        end: formatBrusselsTime(raw.endTs),
        startTs: raw.startTs,
        endTs: raw.endTs,
        startMins,
        durationMins,
        actualDurationMins,
        genre: raw.genre,
        desc: raw.desc,
        episode: raw.episode,
      });
    }

    return {
      id: cfg.id,
      number: cfg.number,
      name: cfg.name,
      shortName: cfg.shortName,
      category: cfg.category,
      app: cfg.app,
      androidPackage: cfg.androidPackage,
      deepLink: cfg.deepLink,
      accentColor: cfg.accentColor,
      programs,
    };
  });

  return {
    updatedAt: formatBrusselsDateTime(cache.fetchedAt),
    source: cache.source,
    timezone: BRUSSELS_TZ,
    windowMode,
    windowStartHour,
    windowEndHour,
    windowStartTs,
    windowEndTs,
    dateLabel: formatBrusselsDateLabel(windowStartTs, dayOffset),
    dayOffset,
    channels,
  };
}

export async function buildLegacyGuideExport(): Promise<LegacyGuideExport> {
  const guide = await buildGuideResponse({ dayOffset: 0, windowMode: 'primetime' });
  const exportOrderIds = CHANNEL_CONFIGS
    .filter((cfg) => cfg.exportOrder !== undefined)
    .sort((a, b) => (a.exportOrder ?? 0) - (b.exportOrder ?? 0))
    .map((cfg) => cfg.id);
  const channels = exportOrderIds
    .map((id) => guide.channels.find((c) => c.id === id))
    .filter((c): c is Channel => Boolean(c))
    .map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      app: c.app,
      androidPackage: c.androidPackage,
      deepLink: c.deepLink,
      programs: c.programs.map((p) => ({
        title: p.title,
        start: p.start,
        end: p.end,
        startMins: p.startMins,
        durationMins: Math.max(15, p.durationMins),
        genre: p.genre,
        desc: p.desc,
      })),
    }));

  return {
    updatedAt: guide.updatedAt,
    windowStartHour: 17,
    channels,
  };
}
