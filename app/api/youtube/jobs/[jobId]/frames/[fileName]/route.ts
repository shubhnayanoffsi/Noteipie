import { NextRequest, NextResponse } from 'next/server';
import { getJobFrameBuffer } from '@/lib/youtube-sync';

export const runtime = 'nodejs';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ jobId: string; fileName: string }> }
) {
  const { jobId, fileName } = await context.params;
  const buf = getJobFrameBuffer(jobId, fileName);

  if (!buf) {
    return NextResponse.json(
      { success: false, error: 'Frame not found or expired.' },
      { status: 404 }
    );
  }

  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      'Content-Type': 'image/webp',
      'Cache-Control': 'private, max-age=1800',
    },
  });
}
