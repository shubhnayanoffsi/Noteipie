import { NextRequest, NextResponse } from 'next/server';
import { getJobState } from '@/lib/youtube-sync';

export const runtime = 'nodejs';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ jobId: string }> }
) {
  const { jobId } = await context.params;
  const job = await getJobState(jobId);

  if (!job) {
    return NextResponse.json(
      { success: false, error: 'Job not found.' },
      { status: 404 }
    );
  }

  return NextResponse.json({
    success: true,
    job,
  });
}
