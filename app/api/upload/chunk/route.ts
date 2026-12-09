import { NextRequest, NextResponse } from 'next/server';
import { appendLocalUploadChunk } from '@/lib/youtube-sync';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const uploadId = req.headers.get('x-upload-id') || '';
    const chunkIndex = parseInt(req.headers.get('x-chunk-index') || '0', 10);
    const totalChunks = parseInt(req.headers.get('x-total-chunks') || '1', 10);

    if (!uploadId) {
      return NextResponse.json(
        { success: false, error: 'Missing x-upload-id header.' },
        { status: 400 }
      );
    }

    const arrayBuf = await req.arrayBuffer();
    const chunkBuffer = Buffer.from(arrayBuf);

    const session = await appendLocalUploadChunk({
      uploadId,
      chunkIndex: Number.isFinite(chunkIndex) ? chunkIndex : 0,
      totalChunks: Number.isFinite(totalChunks) ? totalChunks : 1,
      chunkBuffer,
    });

    return NextResponse.json({
      success: true,
      uploadId: session.uploadId,
      receivedBytes: session.receivedBytes,
      receivedChunks: session.receivedChunks,
      totalChunks: session.totalChunks,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to append upload chunk.';
    const isClientError =
      message.includes('Invalid') ||
      message.includes('not found') ||
      message.includes('Out-of-order');
    return NextResponse.json(
      { success: false, error: message },
      { status: isClientError ? 400 : 500 }
    );
  }
}
