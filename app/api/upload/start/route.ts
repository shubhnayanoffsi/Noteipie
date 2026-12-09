import { NextRequest, NextResponse } from 'next/server';
import { startLocalVideoNoteJob } from '@/lib/youtube-sync';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.uploadId !== 'string' || !body.uploadId.trim()) {
      return NextResponse.json(
        { success: false, error: 'Missing uploadId.' },
        { status: 400 }
      );
    }

    const multimodalAgentMd =
      typeof body.multimodalAgentMd === 'string' ? body.multimodalAgentMd : null;
    const refinementAgentMd =
      typeof body.refinementAgentMd === 'string' ? body.refinementAgentMd : null;

    const multimodalBaseUrl =
      typeof body.multimodalBaseUrl === 'string' ? body.multimodalBaseUrl.trim() : '';
    const multimodalApiKey =
      typeof body.multimodalApiKey === 'string' ? body.multimodalApiKey.trim() : '';
    const multimodalModel =
      typeof body.multimodalModel === 'string' ? body.multimodalModel.trim() : '';

    const customMultimodalConfig = multimodalBaseUrl
      ? {
          baseUrl: multimodalBaseUrl,
          apiKey: multimodalApiKey,
          model: multimodalModel,
        }
      : null;

    const waitForCompletion = req.nextUrl.searchParams.get('sync') === 'true';

    const job = await startLocalVideoNoteJob({
      uploadId: body.uploadId.trim(),
      multimodalAgentMd,
      refinementAgentMd,
      customMultimodalConfig,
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
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to start uploaded video pipeline.';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
