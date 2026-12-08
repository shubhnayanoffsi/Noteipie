// --- START OF FILE lib/youtube-sync.ts ---

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { runMultimodalBatchCall, runFinalRefinementCall } from './gemini-server';
import {
  runCustomMultimodalBatchCall,
  type CustomMultimodalConfig,
} from './custom-multimodal';
import {
  DEFAULT_MULTIMODAL_AGENT_MD,
  DEFAULT_REFINEMENT_AGENT_MD,
} from './agent-defaults';

const execFileAsync = promisify(execFile);

export const TEMP_STORE_ROOT = path.join(os.tmpdir(), 'mediapipeline-store');
export const FRAME_INTERVAL_SECONDS = 15;
export const FRAMES_PER_MINUTE = 4; // 4 * 15s = 60s
export const FRAMES_PER_BATCH = 8; // Up to 8 unique (>=40% different) frames per multimodal batch
export const FRAME_DIFF_THRESHOLD = 0.4; // Pass next frame only when >= 40% different from last kept frame
export const FRAME_WEBP_QUALITY = 95; // 0.95 WebP quality (matches canvas.toDataURL('image/webp', 0.95))
export const FRAME_MIME_TYPE = 'image/webp' as const;

export interface TranscriptCue {
  start: number;
  end: number;
  duration: number;
  timestamp: string;
  text: string;
}

export interface SynchronizedFrame {
  frameIndex: number;
  startSec: number;
  endSec: number;
  timestamp: string;
  timeRange: string;
  frameFile: string;
  mimeType: 'image/webp';
  diffPercent: number;
  frameSource: 'hd-video-stream' | 'storyboard-crop' | 'thumbnail-fallback';
  transcriptCues: TranscriptCue[];
  transcriptText: string;
}

export interface TwoMinuteBatch {
  batchIndex: number;
  startSec: number;
  endSec: number;
  timeRange: string;
  frames: SynchronizedFrame[];
  alignedTranscript: string;
}

export interface VideoMetadata {
  videoId: string;
  url: string;
  title: string;
  channelTitle: string;
  durationSeconds: number;
  durationFormatted: string;
  thumbnail: string;
  description: string;
  usedYouTubeApi: boolean;
  apiSource: string;
  hasTranscript: boolean;
  transcriptLanguage: string;
  transcriptCount: number;
  transcriptNote: string | null;
}

export interface GeneratedFinalNote {
  title: string;
  videoId: string;
  videoUrl: string;
  channelTitle: string;
  durationFormatted: string;
  contentMarkdown: string;
  batchCount: number;
  totalFrames: number;
  createdAtIso: string;
}

export interface KeptFramePreview {
  frameIndex: number;
  startSec: number;
  endSec: number;
  timestamp: string;
  timeRange: string;
  fileName: string;
  mimeType: 'image/webp';
  diffPercent: number;
  frameSource: 'hd-video-stream' | 'storyboard-crop' | 'thumbnail-fallback';
  dataUrl: string;
}

export interface SyncJobState {
  jobId: string;
  videoId: string;
  url: string;
  status:
    | 'queued'
    | 'validating'
    | 'fetching_metadata'
    | 'extracting_frames'
    | 'processing_batches'
    | 'refining_notes'
    | 'cleaning_temp'
    | 'completed'
    | 'error';
  progressPercent: number;
  totalFrames: number;
  extractedFrames: number;
  keptFrames: number;
  deletedFrames: number;
  keptFramesList: KeptFramePreview[];
  totalBatches: number;
  completedBatches: number;
  tempCleaned: boolean;
  storageDir: string;
  createdAt: string;
  updatedAt: string;
  error: string | null;
  metadata: VideoMetadata | null;
  finalNote: GeneratedFinalNote | null;
}

interface StoryboardLevel {
  width: number;
  height: number;
  totalFrames: number;
  cols: number;
  rows: number;
  intervalMs: number;
  nameTemplate: string;
  sigh: string;
  levelIndex: number;
  baseUrl: string;
}

const globalStore = globalThis as typeof globalThis & {
  __mediaPipelineJobs?: Map<string, SyncJobState>;
};

const jobsMap = globalStore.__mediaPipelineJobs ?? new Map<string, SyncJobState>();
globalStore.__mediaPipelineJobs = jobsMap;

export function extractVideoId(input: string): string | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();

  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    const host = parsed.hostname.replace(/^(www\.|m\.|music\.)/i, '').toLowerCase();

    if (host === 'youtu.be') {
      const seg = parsed.pathname.split('/').filter(Boolean)[0];
      if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) return seg;
    }

    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      const vParam = parsed.searchParams.get('v');
      if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;

      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(segments[0])) {
        if (/^[a-zA-Z0-9_-]{11}$/.test(segments[1])) return segments[1];
      }
    }
  } catch {
    // Fall through to regex
  }

  const regex =
    /(?:youtube\.com\/(?:[^/\s]+\/.+\/|(?:v|e(?:mbed)?|shorts|live)\/|.*[?&]v=)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i;
  const match = trimmed.match(regex);
  return match ? match[1] : null;
}

export function formatTimestamp(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs
      .toString()
      .padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function parseISO8601DurationToSeconds(iso: string): number {
  const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return 0;
  const h = parseInt(match[1] || '0', 10);
  const m = parseInt(match[2] || '0', 10);
  const s = parseInt(match[3] || '0', 10);
  return h * 3600 + m * 60 + s;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function isUsableApiKey(key: string | undefined | null): key is string {
  if (!key) return false;
  const cleaned = key.trim();
  if (!cleaned) return false;
  if (cleaned === 'MY_YOUTUBE_DATA_API_KEY' || cleaned.startsWith('MY_')) return false;
  return cleaned.length >= 16;
}

function parseStoryboardSpec(spec: string | undefined, durationSeconds: number): StoryboardLevel | null {
  if (!spec || typeof spec !== 'string') return null;
  const parts = spec.split('|');
  if (parts.length < 2) return null;

  const baseUrl = parts[0];
  const levels: StoryboardLevel[] = [];

  for (let i = 1; i < parts.length; i++) {
    const fields = parts[i].split('#');
    if (fields.length < 8) continue;
    const width = parseInt(fields[0], 10);
    const height = parseInt(fields[1], 10);
    const totalFrames = parseInt(fields[2], 10);
    const cols = parseInt(fields[3], 10);
    const rows = parseInt(fields[4], 10);
    let intervalMs = parseInt(fields[5], 10);
    const nameTemplate = fields[6];
    const sigh = fields[7];

    if (!width || !height || !totalFrames || !cols || !rows) continue;
    if (!intervalMs || intervalMs <= 0) {
      intervalMs =
        durationSeconds > 0
          ? Math.max(1000, Math.round((durationSeconds * 1000) / totalFrames))
          : 2000;
    }

    levels.push({
      width,
      height,
      totalFrames,
      cols,
      rows,
      intervalMs,
      nameTemplate,
      sigh,
      levelIndex: i - 1,
      baseUrl,
    });
  }

  if (levels.length === 0) return null;
  const indexed = levels.filter((l) => l.nameTemplate.includes('$M'));
  const candidates = indexed.length > 0 ? indexed : levels;
  // Pick the highest resolution storyboard level (largest width * height)
  candidates.sort((a, b) => a.width * a.height - b.width * b.height);
  return candidates[candidates.length - 1];
}

function buildStoryboardSheetUrl(level: StoryboardLevel, sheetIndex: number): string {
  const sheetName = level.nameTemplate.replace('$M', String(sheetIndex));
  let url = level.baseUrl
    .replace('$L', String(level.levelIndex))
    .replace('$N', sheetName);

  const separator = url.includes('?') ? '&' : '?';
  if (level.sigh && !url.includes('sigh=')) {
    url += `${separator}sigh=${encodeURIComponent(level.sigh)}`;
  }
  return url;
}

function parseTranscriptJson3(raw: string): TranscriptCue[] {
  try {
    const parsed = JSON.parse(raw);
    const events = Array.isArray(parsed?.events) ? parsed.events : [];
    const cues: TranscriptCue[] = [];

    for (const ev of events) {
      if (typeof ev?.tStartMs !== 'number' || !Array.isArray(ev?.segs)) continue;
      const text = ev.segs
        .map((s: { utf8?: string }) => (typeof s?.utf8 === 'string' ? s.utf8 : ''))
        .join('')
        .replace(/\s+/g, ' ')
        .trim();

      if (!text) continue;
      const start = ev.tStartMs / 1000;
      const duration = typeof ev.dDurationMs === 'number' ? ev.dDurationMs / 1000 : 2;
      cues.push({
        start,
        end: start + duration,
        duration,
        timestamp: formatTimestamp(start),
        text: decodeHtmlEntities(text),
      });
    }
    return cues;
  } catch {
    return [];
  }
}

function parseTranscriptXml(xml: string): TranscriptCue[] {
  const cues: TranscriptCue[] = [];

  const pTagRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pTagRegex.exec(xml)) !== null) {
    const attrs = pMatch[1];
    const tMatch = attrs.match(/\bt="(\d+)"/);
    if (!tMatch) continue;
    const dMatch = attrs.match(/\bd="(\d+)"/);

    const startMs = parseInt(tMatch[1], 10);
    const durMs = dMatch ? parseInt(dMatch[1], 10) : 2000;
    const text = decodeHtmlEntities(pMatch[2].replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();

    if (text) {
      const start = startMs / 1000;
      const duration = durMs / 1000;
      cues.push({
        start,
        end: start + duration,
        duration,
        timestamp: formatTimestamp(start),
        text,
      });
    }
  }

  if (cues.length > 0) return cues;

  const textTagRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  let tMatch: RegExpExecArray | null;
  while ((tMatch = textTagRegex.exec(xml)) !== null) {
    const attrs = tMatch[1];
    const startMatch = attrs.match(/\bstart="([\d.]+)"/);
    if (!startMatch) continue;
    const durMatch = attrs.match(/\bdur="([\d.]+)"/);

    const start = parseFloat(startMatch[1]);
    const duration = durMatch ? parseFloat(durMatch[1]) : 2;
    const text = decodeHtmlEntities(tMatch[2].replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();

    if (text) {
      cues.push({
        start,
        end: start + duration,
        duration,
        timestamp: formatTimestamp(start),
        text,
      });
    }
  }

  return cues;
}

async function fetchCaptionCuesFromTrack(baseUrl: string): Promise<TranscriptCue[]> {
  try {
    const u = new URL(baseUrl);
    if (!u.hostname.endsWith('.youtube.com') && u.hostname !== 'youtube.com') {
      return [];
    }
  } catch {
    return [];
  }

  const json3Url = baseUrl.includes('fmt=')
    ? baseUrl.replace(/fmt=[^&]+/, 'fmt=json3')
    : `${baseUrl}&fmt=json3`;

  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  };

  try {
    const jsonRes = await fetch(json3Url, { headers });
    if (jsonRes.ok) {
      const raw = await jsonRes.text();
      if (raw.trim().startsWith('{')) {
        const cues = parseTranscriptJson3(raw);
        if (cues.length > 0) return cues;
      }
    }
  } catch {
    // Fallback to XML
  }

  try {
    const xmlRes = await fetch(baseUrl, { headers });
    if (xmlRes.ok) {
      const xml = await xmlRes.text();
      if (xml.length > 0) {
        return parseTranscriptXml(xml);
      }
    }
  } catch {
    // Ignore
  }

  return [];
}

interface PlayerExtractionResult {
  title?: string;
  channelTitle?: string;
  durationSeconds?: number;
  thumbnail?: string;
  captionTracks: Array<{ languageCode: string; name?: { simpleText?: string }; baseUrl: string }>;
  storyboardSpec?: string;
  videoStreamUrl?: string;
  playabilityReason?: string;
}

/**
 * Selects the highest-resolution direct MP4 video stream URL (720p / 1080p preferred)
 * from YouTube's Innertube streamingData so `ffmpeg` can pull crisp HD keyframes.
 */
function selectBestVideoStreamUrl(streamingData: unknown): string | undefined {
  if (!streamingData || typeof streamingData !== 'object') return undefined;
  const sd = streamingData as {
    formats?: Array<{ url?: string; mimeType?: string; width?: number; height?: number }>;
    adaptiveFormats?: Array<{ url?: string; mimeType?: string; width?: number; height?: number }>;
  };

  const allFormats = [
    ...(Array.isArray(sd.adaptiveFormats) ? sd.adaptiveFormats : []),
    ...(Array.isArray(sd.formats) ? sd.formats : []),
  ];

  const videoCandidates = allFormats.filter(
    (f) =>
      typeof f?.url === 'string' &&
      f.url.startsWith('https://') &&
      typeof f?.mimeType === 'string' &&
      f.mimeType.startsWith('video/mp4') &&
      typeof f?.height === 'number' &&
      f.height >= 360
  );

  if (videoCandidates.length === 0) return undefined;

  // Sort by native resolution height descending (highest native resolution first, no downscaling)
  videoCandidates.sort((a, b) => (b.height || 0) - (a.height || 0));
  return videoCandidates[0]?.url;
}

/**
 * Optional local `yt-dlp` helper: if the user has `yt-dlp` installed on their machine,
 * this fetches the highest native-resolution MP4 stream URL for `ffmpeg`.
 */
async function tryResolveStreamUrlWithYtDlp(videoId: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'yt-dlp',
      [
        '-g',
        '-f',
        'bestvideo[ext=mp4]/best[ext=mp4]/best',
        `https://www.youtube.com/watch?v=${videoId}`,
      ],
      { timeout: 12000 }
    );
    const firstLine = stdout
      .trim()
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('http'));
    return firstLine || undefined;
  } catch {
    return undefined;
  }
}

async function fetchPlayerDetailsMultiClient(videoId: string): Promise<PlayerExtractionResult> {
  let innerTubeKey = '';
  try {
    const embedRes = await fetch(`https://www.youtube.com/embed/${videoId}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
      },
    });
    if (embedRes.ok) {
      const html = await embedRes.text();
      innerTubeKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] || '';
    }
  } catch {
    // Continue without key
  }

  const endpoint = innerTubeKey
    ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(innerTubeKey)}&prettyPrint=false`
    : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

  const clients = [
    {
      ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)',
      client: {
        clientName: 'ANDROID',
        clientVersion: '20.10.38',
        androidSdkVersion: 34,
        hl: 'en',
        gl: 'US',
      },
    },
    {
      ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
      client: {
        clientName: 'IOS',
        clientVersion: '20.10.4',
        hl: 'en',
        gl: 'US',
      },
    },
  ];

  let lastReason: string | undefined;

  for (const cfg of clients) {
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': cfg.ua,
        },
        body: JSON.stringify({
          context: { client: cfg.client },
          videoId,
        }),
      });

      if (!resp.ok) continue;
      const data = await resp.json();
      const status = data?.playabilityStatus?.status;
      const tracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      const sbSpec = data?.storyboards?.playerStoryboardSpecRenderer?.spec;
      const details = data?.videoDetails;
      const streamUrl = selectBestVideoStreamUrl(data?.streamingData);

      if (status === 'OK' || details?.title || tracks.length > 0) {
        const thumbs = details?.thumbnail?.thumbnails;
        const bestThumb =
          Array.isArray(thumbs) && thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : undefined;
        return {
          title: details?.title,
          channelTitle: details?.author,
          durationSeconds: parseInt(details?.lengthSeconds || '0', 10) || 0,
          thumbnail: bestThumb,
          captionTracks: tracks,
          storyboardSpec: sbSpec,
          videoStreamUrl: streamUrl,
        };
      }

      if (data?.playabilityStatus?.reason) {
        lastReason = data.playabilityStatus.reason;
      }
    } catch {
      // Try next client
    }
  }

  return {
    captionTracks: [],
    playabilityReason: lastReason,
  };
}

function encodeWebpDataUrl(buf: Buffer): string {
  // Matches canvas.toDataURL('image/webp', 0.95)
  return `data:${FRAME_MIME_TYPE};base64,${buf.toString('base64')}`;
}

/**
 * Uses FFmpeg SSIM to measure visual difference between the last kept frame and the new candidate frame.
 * Returns a difference ratio in [0, 1] (e.g. 0.42 = 42% different).
 * Note: `scale2ref` runs only inside FFmpeg's in-memory comparison graph — saved WebP files are never resized.
 */
export async function measureFrameDifferenceWithFfmpeg(
  prevFilePath: string,
  currFilePath: string
): Promise<number> {
  const { stdout, stderr } = await execFileAsync(
    'ffmpeg',
    [
      '-loglevel',
      'info',
      '-i',
      prevFilePath,
      '-i',
      currFilePath,
      '-lavfi',
      '[1:v][0:v]scale2ref[curr][ref];[ref][curr]ssim=stats_file=-',
      '-f',
      'null',
      '-',
    ],
    { timeout: 10000 }
  );

  const combined = `${stdout}\n${stderr}`;
  const match = combined.match(/All:([0-9]+(?:\.[0-9]+)?)/);
  if (!match) {
    throw new Error('Could not parse FFmpeg SSIM score');
  }
  const ssimAll = parseFloat(match[1]);
  if (!Number.isFinite(ssimAll)) {
    throw new Error('Invalid FFmpeg SSIM value');
  }
  return Math.max(0, Math.min(1, 1 - ssimAll));
}

interface ExtractedFrameRecord {
  frameIndex: number;
  startSec: number;
  endSec: number;
  timestamp: string;
  timeRange: string;
  fileName: string;
  frameFile: string;
  mimeType: 'image/webp';
  diffPercent: number;
  frameSource: 'hd-video-stream' | 'storyboard-crop' | 'thumbnail-fallback';
  dataUrl: string;
}

function buildSynchronizedBatches(
  frames: ExtractedFrameRecord[],
  transcript: TranscriptCue[],
  effectiveDuration: number
): {
  synchronizedFrames: SynchronizedFrame[];
  twoMinuteBatches: TwoMinuteBatch[];
} {
  const sortedCues = [...transcript].sort((a, b) => a.start - b.start);

  const synchronizedFrames: SynchronizedFrame[] = frames.map((frame, idx) => {
    const isLastFrame = idx === frames.length - 1;
    const windowStart = frame.startSec;
    // Span until the next kept frame so 100% of spoken transcript across deleted (<40% diff) frames is preserved
    const windowEnd = isLastFrame
      ? Math.max(effectiveDuration, frame.endSec)
      : Math.max(frame.endSec, frames[idx + 1].startSec);

    const matchedCues = sortedCues.filter((cue) => {
      if (isLastFrame) {
        return cue.start >= windowStart;
      }
      return cue.start >= windowStart && cue.start < windowEnd;
    });

    const combinedText = matchedCues
      .map((c) => `[${c.timestamp}] ${c.text}`)
      .join(' ')
      .trim();

    return {
      ...frame,
      endSec: windowEnd,
      timeRange: `${formatTimestamp(windowStart)} - ${formatTimestamp(windowEnd)}`,
      transcriptCues: matchedCues,
      transcriptText: combinedText,
    };
  });

  const twoMinuteBatches: TwoMinuteBatch[] = [];
  for (let i = 0; i < synchronizedFrames.length; i += FRAMES_PER_BATCH) {
    const slice = synchronizedFrames.slice(i, i + FRAMES_PER_BATCH);
    const batchIndex = Math.floor(i / FRAMES_PER_BATCH);
    const startSec = slice[0].startSec;
    const endSec = slice[slice.length - 1].endSec;

    const alignedTranscript = slice
      .map((f) => {
        const line = f.transcriptText || '(no speech in this segment)';
        return `Frame ${f.frameIndex + 1} [${f.timestamp}] (${f.timeRange}, diff ${f.diffPercent}%): ${line}`;
      })
      .join('\n');

    twoMinuteBatches.push({
      batchIndex,
      startSec,
      endSec,
      timeRange: `${formatTimestamp(startSec)} - ${formatTimestamp(endSec)}`,
      frames: slice,
      alignedTranscript,
    });
  }

  return { synchronizedFrames, twoMinuteBatches };
}

/**
 * NATIVE-RESOLUTION 0.95 WEBP EXTRACTION + FFMPEG 40% VISUAL DIFFERENCE FILTER:
 * 1. Captures each candidate frame at its native resolution (NO resizing) encoded as 0.95 WebP (`-c:v libwebp -quality 95`)
 *    with its exact timestamp in the filename.
 * 2. Compares each newly captured frame against the last kept frame using FFmpeg SSIM.
 * 3. Only passes and retains the frame if it is >= 40% different than the last kept frame;
 *    otherwise immediately deletes it from disk to avoid redundant multimodal API calls.
 */
async function extractFramesEvery15Seconds(params: {
  videoId: string;
  durationSeconds: number;
  videoStreamUrl?: string;
  storyboardLevel: StoryboardLevel | null;
  jobDir: string;
  onFrameExtracted: (
    scanned: number,
    total: number,
    kept: number,
    deleted: number,
    keptList: KeptFramePreview[]
  ) => void;
}): Promise<{
  keptFrames: ExtractedFrameRecord[];
  scannedCount: number;
  deletedCount: number;
}> {
  const { videoId, durationSeconds, videoStreamUrl, storyboardLevel, jobDir, onFrameExtracted } =
    params;
  const framesDir = path.join(jobDir, 'frames');
  const sheetsDir = path.join(jobDir, 'sheets');
  await fs.mkdir(framesDir, { recursive: true });
  await fs.mkdir(sheetsDir, { recursive: true });

  const effectiveDuration = durationSeconds > 0 ? durationSeconds : 60;
  const timestamps: number[] = [];
  for (let t = 0; t < effectiveDuration; t += FRAME_INTERVAL_SECONDS) {
    timestamps.push(t);
  }
  if (timestamps.length === 0) {
    timestamps.push(0);
  }

  const downloadedSheets = new Map<number, string | null>();
  const fallbackThumbCache = new Map<string, Buffer | null>();
  let streamExtractionFailedCount = 0;

  async function ensureSheet(sheetIndex: number): Promise<string | null> {
    if (!storyboardLevel) return null;
    if (downloadedSheets.has(sheetIndex)) {
      return downloadedSheets.get(sheetIndex) ?? null;
    }
    const sheetUrl = buildStoryboardSheetUrl(storyboardLevel, sheetIndex);
    try {
      const res = await fetch(sheetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      if (!res.ok) {
        downloadedSheets.set(sheetIndex, null);
        return null;
      }
      const arrayBuf = await res.arrayBuffer();
      const sheetPath = path.join(sheetsDir, `sheet_${sheetIndex}.jpg`);
      await fs.writeFile(sheetPath, Buffer.from(arrayBuf));
      downloadedSheets.set(sheetIndex, sheetPath);
      return sheetPath;
    } catch {
      downloadedSheets.set(sheetIndex, null);
      return null;
    }
  }

  async function saveFallbackThumbnailWebp(frameIndex: number, outPath: string): Promise<boolean> {
    const slot = (frameIndex % 3) + 1;
    const candidates = [
      `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
      `https://i.ytimg.com/vi/${videoId}/${slot}.jpg`,
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    ];

    for (const url of candidates) {
      let buf = fallbackThumbCache.get(url);
      if (buf === undefined) {
        try {
          const res = await fetch(url);
          buf = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
        } catch {
          buf = null;
        }
        fallbackThumbCache.set(url, buf);
      }
      if (buf) {
        const tmpRaw = path.join(sheetsDir, `thumb_tmp_${frameIndex}.jpg`);
        try {
          await fs.writeFile(tmpRaw, buf);
          // Encode at native resolution (NO resizing) as 0.95 WebP
          await execFileAsync('ffmpeg', [
            '-y',
            '-loglevel',
            'error',
            '-i',
            tmpRaw,
            '-frames:v',
            '1',
            '-c:v',
            'libwebp',
            '-quality',
            String(FRAME_WEBP_QUALITY),
            outPath,
          ]);
          return true;
        } finally {
          await fs.unlink(tmpRaw).catch(() => {});
        }
      }
    }
    return false;
  }

  const keptFrames: ExtractedFrameRecord[] = [];
  let lastKeptFramePath: string | null = null;
  let scannedCount = 0;
  let deletedCount = 0;

  return new Promise((resolve, reject) => {
    let cursor = 0;
    let inFlight = false;

    const intervalHandle = setInterval(async () => {
      if (inFlight) return;
      if (cursor >= timestamps.length) {
        clearInterval(intervalHandle);
        resolve({ keptFrames, scannedCount, deletedCount });
        return;
      }

      inFlight = true;
      const frameIndex = cursor;
      const startSec = timestamps[cursor];
      const endSec = Math.min(startSec + FRAME_INTERVAL_SECONDS, effectiveDuration);
      cursor += 1;

      const tsLabel = formatTimestamp(startSec);
      const safeTs = tsLabel.replace(/:/g, '-');
      const fileName = `frame_${String(frameIndex).padStart(4, '0')}_${safeTs}.webp`;
      const outPath = path.join(framesDir, fileName);

      try {
        let frameSource: 'hd-video-stream' | 'storyboard-crop' | 'thumbnail-fallback' =
          'thumbnail-fallback';
        let captured = false;

        // 1) Native-resolution direct video stream capture via ffmpeg -> 0.95 WebP (NO resizing)
        if (videoStreamUrl && streamExtractionFailedCount < 3) {
          try {
            await execFileAsync(
              'ffmpeg',
              [
                '-y',
                '-loglevel',
                'error',
                '-ss',
                String(startSec),
                '-i',
                videoStreamUrl,
                '-frames:v',
                '1',
                '-c:v',
                'libwebp',
                '-quality',
                String(FRAME_WEBP_QUALITY),
                outPath,
              ],
              { timeout: 15000 }
            );
            frameSource = 'hd-video-stream';
            captured = true;
          } catch {
            streamExtractionFailedCount += 1;
          }
        }

        // 2) Fallback: Native-resolution storyboard crop via ffmpeg -> 0.95 WebP (NO resizing)
        if (!captured && storyboardLevel) {
          const rawFrameIdx = Math.min(
            storyboardLevel.totalFrames - 1,
            Math.floor((startSec * 1000) / storyboardLevel.intervalMs)
          );
          const framesPerSheet = storyboardLevel.cols * storyboardLevel.rows;
          const sheetIdx = Math.floor(rawFrameIdx / framesPerSheet);
          const idxInSheet = rawFrameIdx % framesPerSheet;
          const col = idxInSheet % storyboardLevel.cols;
          const row = Math.floor(idxInSheet / storyboardLevel.cols);
          const cropX = col * storyboardLevel.width;
          const cropY = row * storyboardLevel.height;

          const sheetPath = await ensureSheet(sheetIdx);
          if (sheetPath) {
            try {
              await execFileAsync('ffmpeg', [
                '-y',
                '-loglevel',
                'error',
                '-i',
                sheetPath,
                '-vf',
                `crop=${storyboardLevel.width}:${storyboardLevel.height}:${cropX}:${cropY}`,
                '-frames:v',
                '1',
                '-c:v',
                'libwebp',
                '-quality',
                String(FRAME_WEBP_QUALITY),
                outPath,
              ]);
              frameSource = 'storyboard-crop';
              captured = true;
            } catch {
              captured = await saveFallbackThumbnailWebp(frameIndex, outPath);
            }
          } else {
            captured = await saveFallbackThumbnailWebp(frameIndex, outPath);
          }
        } else if (!captured) {
          captured = await saveFallbackThumbnailWebp(frameIndex, outPath);
        }

        scannedCount += 1;

        if (captured) {
          let shouldKeep = true;
          let diffPercent = 100;

          if (lastKeptFramePath) {
            try {
              const diffRatio = await measureFrameDifferenceWithFfmpeg(lastKeptFramePath, outPath);
              diffPercent = Math.round(diffRatio * 1000) / 10;
              if (diffRatio < FRAME_DIFF_THRESHOLD) {
                shouldKeep = false;
              }
            } catch {
              // If comparison fails unexpectedly on a valid image, keep it safely
              shouldKeep = true;
              diffPercent = 100;
            }
          }

          if (shouldKeep) {
            lastKeptFramePath = outPath;
            let dataUrl = '';
            try {
              const buf = await fs.readFile(outPath);
              dataUrl = encodeWebpDataUrl(buf);
            } catch {
              dataUrl = '';
            }
            keptFrames.push({
              frameIndex,
              startSec,
              endSec,
              timestamp: tsLabel,
              timeRange: `${tsLabel} - ${formatTimestamp(endSec)}`,
              fileName,
              frameFile: outPath,
              mimeType: FRAME_MIME_TYPE,
              diffPercent,
              frameSource,
              dataUrl,
            });
          } else {
            await fs.unlink(outPath).catch(() => {});
            deletedCount += 1;
          }
        }

        onFrameExtracted(
          scannedCount,
          timestamps.length,
          keptFrames.length,
          deletedCount,
          keptFrames.map((f) => ({
            frameIndex: f.frameIndex,
            startSec: f.startSec,
            endSec: f.endSec,
            timestamp: f.timestamp,
            timeRange: f.timeRange,
            fileName: f.fileName,
            mimeType: f.mimeType,
            diffPercent: f.diffPercent,
            frameSource: f.frameSource,
            dataUrl: f.dataUrl,
          }))
        );

        if (cursor >= timestamps.length) {
          clearInterval(intervalHandle);
          resolve({ keptFrames, scannedCount, deletedCount });
        }
      } catch (err) {
        clearInterval(intervalHandle);
        reject(err);
      } finally {
        inFlight = false;
      }
    }, 60);
  });
}

const GEMINI_BATCH_DISPATCH_GAP_MS = 5000;
const CUSTOM_BATCH_DISPATCH_GAP_MS = 500;

async function processTwoMinuteBatchesWithSetInterval(params: {
  batches: TwoMinuteBatch[];
  videoTitle: string;
  multimodalAgentMd: string;
  customMultimodalConfig?: CustomMultimodalConfig | null;
  onBatchCompleted: (completed: number, total: number) => void;
}): Promise<Array<{ batchIndex: number; timeRange: string; output: string }>> {
  const { batches, videoTitle, multimodalAgentMd, customMultimodalConfig, onBatchCompleted } =
    params;
  const results: Array<{ batchIndex: number; timeRange: string; output: string }> = [];

  if (batches.length === 0) return results;

  const useCustomEndpoint = Boolean(customMultimodalConfig?.baseUrl?.trim());
  const dispatchGapMs = useCustomEndpoint
    ? CUSTOM_BATCH_DISPATCH_GAP_MS
    : GEMINI_BATCH_DISPATCH_GAP_MS;

  return new Promise((resolve, reject) => {
    let cursor = 0;
    let inFlight = false;
    let nextDispatchAt = 0;

    const intervalHandle = setInterval(async () => {
      if (inFlight) return;
      if (Date.now() < nextDispatchAt) return;
      if (cursor >= batches.length) {
        clearInterval(intervalHandle);
        resolve(results);
        return;
      }

      inFlight = true;
      const batch = batches[cursor];
      cursor += 1;

      try {
        const frameBuffers: Array<{
          timestamp: string;
          mimeType: string;
          base64Data: string;
          dataUrl: string;
        }> = [];
        for (const frame of batch.frames) {
          try {
            const buf = await fs.readFile(frame.frameFile);
            const base64Data = buf.toString('base64');
            frameBuffers.push({
              timestamp: frame.timestamp,
              mimeType: frame.mimeType || FRAME_MIME_TYPE,
              base64Data,
              dataUrl: encodeWebpDataUrl(buf),
            });
          } catch {
            // Skip unreadable frame safely
          }
        }

        const output =
          useCustomEndpoint && customMultimodalConfig
            ? await runCustomMultimodalBatchCall({
                config: customMultimodalConfig,
                batchIndex: batch.batchIndex,
                totalBatches: batches.length,
                timeRange: batch.timeRange,
                videoTitle,
                frameBuffers,
                alignedTranscript: batch.alignedTranscript,
                multimodalAgentMd,
              })
            : await runMultimodalBatchCall({
                batchIndex: batch.batchIndex,
                totalBatches: batches.length,
                timeRange: batch.timeRange,
                videoTitle,
                frameBuffers,
                alignedTranscript: batch.alignedTranscript,
                multimodalAgentMd,
              });

        results.push({
          batchIndex: batch.batchIndex,
          timeRange: batch.timeRange,
          output,
        });

        onBatchCompleted(results.length, batches.length);

        if (cursor >= batches.length) {
          clearInterval(intervalHandle);
          resolve(results);
        } else {
          nextDispatchAt = Date.now() + dispatchGapMs;
        }
      } catch (err) {
        clearInterval(intervalHandle);
        reject(err);
      } finally {
        inFlight = false;
      }
    }, 300);
  });
}

async function inlineReferencedFramesIfPresent(
  markdown: string,
  frames: SynchronizedFrame[]
): Promise<string> {
  const frameRefPattern = /\[\[frame:(\d{1,2}:\d{2}(?::\d{2})?)\]\]/gi;
  const matches = [...markdown.matchAll(frameRefPattern)];
  if (matches.length === 0) return markdown;

  const byTimestamp = new Map<string, SynchronizedFrame>();
  for (const f of frames) {
    byTimestamp.set(f.timestamp, f);
  }

  let updated = markdown;
  let embeddedCount = 0;
  for (const m of matches) {
    if (embeddedCount >= 8) break;
    const ts = m[1];
    const matched = byTimestamp.get(ts);
    if (!matched) continue;
    try {
      const buf = await fs.readFile(matched.frameFile);
      const dataUrl = encodeWebpDataUrl(buf);
      updated = updated.replace(m[0], `![Frame ${ts}](${dataUrl})`);
      embeddedCount += 1;
    } catch {
      // Leave clean text fallback if file missing
    }
  }
  return updated;
}

const MAX_JOBS_IN_MEMORY = 40;
const JOB_RETENTION_TTL_MS = 30 * 60 * 1000; // 30 minutes

function evictStaleJobs(): void {
  const nowMs = Date.now();
  for (const [id, existing] of jobsMap.entries()) {
    const isTerminal = existing.status === 'completed' || existing.status === 'error';
    const updatedMs = Date.parse(existing.updatedAt || existing.createdAt);
    if (isTerminal && Number.isFinite(updatedMs) && nowMs - updatedMs > JOB_RETENTION_TTL_MS) {
      jobsMap.delete(id);
    }
  }

  if (jobsMap.size <= MAX_JOBS_IN_MEMORY) return;

  // Evict oldest terminal jobs first
  for (const [id, existing] of jobsMap.entries()) {
    if (jobsMap.size <= MAX_JOBS_IN_MEMORY) break;
    if (existing.status === 'completed' || existing.status === 'error') {
      jobsMap.delete(id);
    }
  }

  // If still above capacity, evict oldest entries
  for (const id of jobsMap.keys()) {
    if (jobsMap.size <= MAX_JOBS_IN_MEMORY) break;
    jobsMap.delete(id);
  }
}

function saveJobInMemory(job: SyncJobState): void {
  job.updatedAt = new Date().toISOString();
  jobsMap.set(job.jobId, { ...job });
  evictStaleJobs();
}

export async function getJobState(jobId: string): Promise<SyncJobState | null> {
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(jobId)) return null;
  return jobsMap.get(jobId) ?? null;
}

export async function startYouTubeNoteJob(params: {
  url: string;
  apiKey?: string | null;
  multimodalAgentMd?: string | null;
  refinementAgentMd?: string | null;
  customMultimodalConfig?: CustomMultimodalConfig | null;
  waitForCompletion?: boolean;
}): Promise<SyncJobState> {
  const videoId = extractVideoId(params.url);
  if (!videoId) {
    throw new Error('Invalid YouTube URL or Video ID. Please paste a valid YouTube link.');
  }

  const jobId = `${videoId}_${crypto.randomBytes(4).toString('hex')}`;
  const storageDir = path.join(TEMP_STORE_ROOT, jobId);
  await fs.mkdir(storageDir, { recursive: true });

  const now = new Date().toISOString();
  const job: SyncJobState = {
    jobId,
    videoId,
    url: params.url.trim(),
    status: 'validating',
    progressPercent: 4,
    totalFrames: 0,
    extractedFrames: 0,
    keptFrames: 0,
    deletedFrames: 0,
    keptFramesList: [],
    totalBatches: 0,
    completedBatches: 0,
    tempCleaned: false,
    storageDir,
    createdAt: now,
    updatedAt: now,
    error: null,
    metadata: null,
    finalNote: null,
  };

  saveJobInMemory(job);

  const multimodalPrompt =
    typeof params.multimodalAgentMd === 'string' && params.multimodalAgentMd.trim()
      ? params.multimodalAgentMd
      : DEFAULT_MULTIMODAL_AGENT_MD;

  const refinementPrompt =
    typeof params.refinementAgentMd === 'string' && params.refinementAgentMd.trim()
      ? params.refinementAgentMd
      : DEFAULT_REFINEMENT_AGENT_MD;

  const runPipeline = async () => {
    try {
      job.status = 'fetching_metadata';
      job.progressPercent = 10;
      saveJobInMemory(job);

      const resolvedKey = isUsableApiKey(params.apiKey)
        ? params.apiKey.trim()
        : isUsableApiKey(process.env.YOUTUBE_API_KEY)
        ? process.env.YOUTUBE_API_KEY!.trim()
        : '';

      let title = '';
      let channelTitle = '';
      let durationSeconds = 0;
      let thumbnail = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      let description = '';
      let usedYouTubeApi = false;
      let apiSource = 'Direct extraction';

      if (resolvedKey) {
        try {
          const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${encodeURIComponent(
            videoId
          )}&key=${encodeURIComponent(resolvedKey)}`;
          const apiRes = await fetch(apiUrl);
          if (apiRes.ok) {
            const apiJson = await apiRes.json();
            const item = apiJson?.items?.[0];
            if (item) {
              title = item.snippet?.title || title;
              channelTitle = item.snippet?.channelTitle || channelTitle;
              description = item.snippet?.description || '';
              const thumbs = item.snippet?.thumbnails || {};
              thumbnail =
                thumbs.maxres?.url ||
                thumbs.standard?.url ||
                thumbs.high?.url ||
                thumbs.medium?.url ||
                thumbs.default?.url ||
                thumbnail;
              if (item.contentDetails?.duration) {
                durationSeconds = parseISO8601DurationToSeconds(item.contentDetails.duration);
              }
              usedYouTubeApi = true;
              apiSource = 'YouTube Data API v3';
            } else {
              throw new Error(
                'Video not found via YouTube Data API. Check that the link is public and valid.'
              );
            }
          } else {
            const errJson = await apiRes.json().catch(() => null);
            const reason = errJson?.error?.message || `HTTP ${apiRes.status}`;
            apiSource = `Fallback (YouTube API: ${reason})`;
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('Video not found')) {
            throw err;
          }
          apiSource = 'Fallback extraction';
        }
      }

      const playerInfo = await fetchPlayerDetailsMultiClient(videoId);
      if (!title && playerInfo.title) title = playerInfo.title;
      if (!channelTitle && playerInfo.channelTitle) channelTitle = playerInfo.channelTitle;
      if (!durationSeconds && playerInfo.durationSeconds)
        durationSeconds = playerInfo.durationSeconds;
      if (playerInfo.thumbnail && !usedYouTubeApi) thumbnail = playerInfo.thumbnail;

      if (!title || !channelTitle) {
        try {
          const oembedRes = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(
              `https://www.youtube.com/watch?v=${videoId}`
            )}&format=json`
          );
          if (oembedRes.ok) {
            const oembed = await oembedRes.json();
            if (!title && oembed.title) title = oembed.title;
            if (!channelTitle && oembed.author_name) channelTitle = oembed.author_name;
            if (!usedYouTubeApi && oembed.thumbnail_url) thumbnail = oembed.thumbnail_url;
          } else if (oembedRes.status === 404 || oembedRes.status === 400) {
            if (!title) {
              throw new Error('This YouTube video does not exist or is private.');
            }
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('does not exist')) {
            throw err;
          }
        }
      }

      if (!title) {
        throw new Error(
          'Could not fetch video metadata. Please check the YouTube URL or verify your YouTube Data API key.'
        );
      }

      let transcript: TranscriptCue[] = [];
      let transcriptLanguage = 'English';
      let transcriptNote: string | null = null;

      if (playerInfo.captionTracks.length > 0) {
        // Prefer English, then Hindi (for Indian lectures), then any available track
        const chosenTrack =
          playerInfo.captionTracks.find(
            (t) => t.languageCode === 'en' || t.languageCode?.startsWith('en')
          ) ||
          playerInfo.captionTracks.find(
            (t) => t.languageCode === 'hi' || t.languageCode?.startsWith('hi')
          ) ||
          playerInfo.captionTracks[0];
        transcriptLanguage =
          chosenTrack.name?.simpleText || chosenTrack.languageCode || 'Default';
        transcript = await fetchCaptionCuesFromTrack(chosenTrack.baseUrl);
      }

      if (transcript.length === 0) {
        transcriptNote = playerInfo.playabilityReason
          ? `No transcript available (${playerInfo.playabilityReason})`
          : 'No transcript available';
      }

      if (!durationSeconds && transcript.length > 0) {
        durationSeconds = Math.ceil(transcript[transcript.length - 1].end);
      }

      const metadata: VideoMetadata = {
        videoId,
        url: params.url.trim(),
        title,
        channelTitle: channelTitle || 'Unknown Channel',
        durationSeconds,
        durationFormatted: durationSeconds > 0 ? formatTimestamp(durationSeconds) : '00:00',
        thumbnail,
        description,
        usedYouTubeApi,
        apiSource,
        hasTranscript: transcript.length > 0,
        transcriptLanguage,
        transcriptCount: transcript.length,
        transcriptNote,
      };

      job.metadata = metadata;
      job.progressPercent = 18;
      saveJobInMemory(job);

      await fs.writeFile(
        path.join(storageDir, 'metadata.json'),
        JSON.stringify(metadata, null, 2),
        'utf-8'
      );
      await fs.writeFile(
        path.join(storageDir, 'transcript.json'),
        JSON.stringify(transcript, null, 2),
        'utf-8'
      );

      // Step 2: Extract 1 High-Res frame every 15 seconds via Node.js setInterval + ffmpeg
      job.status = 'extracting_frames';
      const storyboardLevel = parseStoryboardSpec(playerInfo.storyboardSpec, durationSeconds);
      const videoStreamUrl =
        playerInfo.videoStreamUrl || (await tryResolveStreamUrlWithYtDlp(videoId));

      const effectiveDuration = durationSeconds > 0 ? durationSeconds : 60;
      const expectedFrames = Math.max(
        1,
        Math.ceil(effectiveDuration / FRAME_INTERVAL_SECONDS)
      );
      job.totalFrames = expectedFrames;
      job.keptFrames = 0;
      job.deletedFrames = 0;
      job.keptFramesList = [];
      saveJobInMemory(job);

      const { keptFrames } = await extractFramesEvery15Seconds({
        videoId,
        durationSeconds: effectiveDuration,
        videoStreamUrl,
        storyboardLevel,
        jobDir: storageDir,
        onFrameExtracted: (scannedCount, totalCount, keptCount, deletedCount, keptList) => {
          job.extractedFrames = scannedCount;
          job.totalFrames = totalCount;
          job.keptFrames = keptCount;
          job.deletedFrames = deletedCount;
          job.keptFramesList = keptList;
          job.progressPercent = 18 + Math.round((scannedCount / totalCount) * 20);
          saveJobInMemory(job);
        },
      });

      const { synchronizedFrames, twoMinuteBatches } = buildSynchronizedBatches(
        keptFrames,
        transcript,
        effectiveDuration
      );

      await fs.writeFile(
        path.join(storageDir, 'synchronized.json'),
        JSON.stringify({ metadata, frames: synchronizedFrames, batches: twoMinuteBatches }, null, 2),
        'utf-8'
      );

      // Step 3: Process 8 frames + 2-minute transcript batches via Node.js setInterval + multimodal AI
      job.status = 'processing_batches';
      job.totalBatches = twoMinuteBatches.length;
      job.completedBatches = 0;
      job.progressPercent = 40;
      saveJobInMemory(job);

      const batchResults = await processTwoMinuteBatchesWithSetInterval({
        batches: twoMinuteBatches,
        videoTitle: metadata.title,
        multimodalAgentMd: multimodalPrompt,
        customMultimodalConfig: params.customMultimodalConfig ?? null,
        onBatchCompleted: (doneBatches, totalBatches) => {
          job.completedBatches = doneBatches;
          job.totalBatches = totalBatches;
          job.progressPercent = 40 + Math.round((doneBatches / totalBatches) * 42);
          saveJobInMemory(job);
        },
      });

      // Step 4: Final refinement (chunked by REFINEMENT_BATCHES_PER_CHUNK in lib/gemini-server.ts)
      job.status = 'refining_notes';
      job.progressPercent = 86;
      saveJobInMemory(job);

      const refinedRawMarkdown = await runFinalRefinementCall({
        videoTitle: metadata.title,
        channelTitle: metadata.channelTitle,
        durationFormatted: metadata.durationFormatted,
        batchResults,
        refinementAgentMd: refinementPrompt,
      });

      const finalMarkdown = await inlineReferencedFramesIfPresent(
        refinedRawMarkdown,
        synchronizedFrames
      );

      job.finalNote = {
        title: metadata.title,
        videoId: metadata.videoId,
        videoUrl: metadata.url,
        channelTitle: metadata.channelTitle,
        durationFormatted: metadata.durationFormatted,
        contentMarkdown: finalMarkdown,
        batchCount: batchResults.length,
        totalFrames: synchronizedFrames.length,
        createdAtIso: new Date().toISOString(),
      };

      // Step 5: Delete ALL temporary frames & transcript ONLY AFTER notes are prepared!
      job.status = 'cleaning_temp';
      job.progressPercent = 96;
      saveJobInMemory(job);

      await fs.rm(storageDir, { recursive: true, force: true }).catch(() => {});
      job.tempCleaned = true;

      job.status = 'completed';
      job.progressPercent = 100;
      saveJobInMemory(job);
    } catch (err: unknown) {
      await fs.rm(storageDir, { recursive: true, force: true }).catch(() => {});
      job.tempCleaned = true;
      job.status = 'error';
      job.error =
        err instanceof Error ? err.message : 'Failed to generate notes from YouTube video';
      saveJobInMemory(job);
    }
  };

  if (params.waitForCompletion) {
    await runPipeline();
  } else {
    void runPipeline();
  }

  return job;
}

// --- END OF FILE lib/youtube-sync.ts ---