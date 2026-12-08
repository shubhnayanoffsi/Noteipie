import { NextRequest, NextResponse } from 'next/server';
import { extractVideoId, startYouTubeNoteJob } from '@/lib/youtube-sync';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.url !== 'string' || !body.url.trim()) {
      return NextResponse.json(
        { success: false, error: 'Please provide a YouTube URL.' },
        { status: 400 }
      );
    }

    const url = body.url.trim();
    const videoId = extractVideoId(url);
    if (!videoId) {
      return NextResponse.json(
        { success: false, error: 'Invalid YouTube URL or Video ID. Please check the link.' },
        { status: 400 }
      );
    }

    const apiKey =
      (typeof body.apiKey === 'string' && body.apiKey.trim()) ||
      req.headers.get('x-youtube-api-key') ||
      null;

    const multimodalAgentMd =
      typeof body.multimodalAgentMd === 'string' ? body.multimodalAgentMd : null;
    const refinementAgentMd =
      typeof body.refinementAgentMd === 'string' ? body.refinementAgentMd : null;

    const waitForCompletion = req.nextUrl.searchParams.get('sync') === 'true';

    const job = await startYouTubeNoteJob({
      url,
      apiKey,
      multimodalAgentMd,
      refinementAgentMd,
      customMultimodalConfig: null,
      waitForCompletion,
    });

    if (waitForCompletion && job.status === 'error') {
      return NextResponse.json(
        { success: false, error: job.error || 'Processing failed', job },
        { status: 422 }
      );
    }

    return NextResponse.json({
      success: true,
      jobId: job.jobId,
      videoId: job.videoId,
      status: job.status,
      job,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to start YouTube processing';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
