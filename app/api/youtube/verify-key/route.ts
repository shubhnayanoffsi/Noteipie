import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

function isUsableKey(key: string | undefined | null): key is string {
  if (!key) return false;
  const trimmed = key.trim();
  if (!trimmed || trimmed === 'MY_YOUTUBE_DATA_API_KEY' || trimmed.startsWith('MY_')) {
    return false;
  }
  return trimmed.length >= 16;
}

async function probeYouTubeApiKey(key: string): Promise<{ valid: boolean; detail: string }> {
  try {
    const url = `https://www.googleapis.com/youtube/v3/videos?part=id&id=dQw4w9WgXcQ&key=${encodeURIComponent(
      key
    )}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (res.ok) {
      return { valid: true, detail: 'Verified with YouTube Data API v3' };
    }
    const errBody = await res.json().catch(() => null);
    const msg = errBody?.error?.message || `YouTube API returned HTTP ${res.status}`;
    return { valid: false, detail: msg };
  } catch (err: unknown) {
    return {
      valid: false,
      detail: err instanceof Error ? err.message : 'Network error verifying YouTube API key',
    };
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const clientKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
  const serverKey = process.env.YOUTUBE_API_KEY || '';
  const hasServerEnv = isUsableKey(serverKey);

  if (clientKey) {
    if (!isUsableKey(clientKey)) {
      return NextResponse.json({
        available: false,
        verified: false,
        source: 'client',
        serverEnvAvailable: hasServerEnv,
        message: 'Key format looks incomplete. Paste a valid Google Cloud API key.',
      });
    }
    const probe = await probeYouTubeApiKey(clientKey);
    return NextResponse.json({
      available: probe.valid,
      verified: probe.valid,
      source: 'client',
      serverEnvAvailable: hasServerEnv,
      message: probe.detail,
    });
  }

  if (hasServerEnv) {
    const probe = await probeYouTubeApiKey(serverKey.trim());
    return NextResponse.json({
      available: probe.valid,
      verified: probe.valid,
      source: 'server_env',
      serverEnvAvailable: true,
      message: probe.valid
        ? 'Server YOUTUBE_API_KEY is configured and verified'
        : `Server YOUTUBE_API_KEY check failed: ${probe.detail}`,
    });
  }

  return NextResponse.json({
    available: false,
    verified: false,
    source: 'none',
    serverEnvAvailable: false,
    message: 'No YouTube Data API key configured in browser or server environment.',
  });
}
