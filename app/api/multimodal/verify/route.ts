import { NextRequest, NextResponse } from 'next/server';
import { verifyCustomMultimodalEndpoint } from '@/lib/custom-multimodal';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const baseUrl = typeof body?.baseUrl === 'string' ? body.baseUrl.trim() : '';
    const apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
    const model = typeof body?.model === 'string' ? body.model.trim() : '';

    if (!baseUrl) {
      return NextResponse.json({
        configured: false,
        verified: false,
        message: 'No custom Multimodal Base URL configured (using default Gemini fallback).',
      });
    }

    const result = await verifyCustomMultimodalEndpoint({
      baseUrl,
      apiKey,
      model,
    });

    return NextResponse.json({
      configured: true,
      verified: result.verified,
      message: result.message,
      detectedModels: result.detectedModels || [],
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to verify custom multimodal endpoint.';
    return NextResponse.json({
      configured: true,
      verified: false,
      message,
    });
  }
}
