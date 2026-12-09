import { NextRequest, NextResponse } from 'next/server';
import { initLocalUploadSession } from '@/lib/youtube-sync';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.fileName !== 'string' || !body.fileName.trim()) {
      return NextResponse.json(
        { success: false, error: 'Please provide a valid fileName.' },
        { status: 400 }
      );
    }

    const session = await initLocalUploadSession({
      fileName: body.fileName.trim(),
      fileSize: typeof body.fileSize === 'number' ? body.fileSize : 0,
      mimeType: typeof body.mimeType === 'string' ? body.mimeType : 'video/mp4',
      totalChunks: typeof body.totalChunks === 'number' ? body.totalChunks : 1,
    });

    return NextResponse.json({
      success: true,
      uploadId: session.uploadId,
      session,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to initialize upload session.';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
