import { GoogleGenAI, ThinkingLevel, type Part } from '@google/genai';

// ============================================================================
// REFINEMENT CHUNK SIZE CONFIGURATION
// Change this number (e.g., 5, 8, 10, 15) to control how many 2-minute batches
// are refined together in each pass:
// - 10 = Refines 10 batches (20 mins of video) per section, then combines all
//        sections into one exhaustive multi-page document.
// - 5  = Refines 5 batches (10 mins of video) per section for maximum depth.
// - 0  = Sends all batches in a single call.
// ============================================================================
export const REFINEMENT_BATCHES_PER_CHUNK = 10;

const MULTIMODAL_BATCH_MODEL: string = 'gemini-3-flash-preview';
const REFINEMENT_PRIMARY_MODEL: string = 'gemini-3-flash-preview';
const REFINEMENT_FALLBACK_MODEL: string = 'gemini-3.1-flash-lite-preview';
const REFINEMENT_SECONDARY_FALLBACK_MODEL: string = 'gemini-2.5-flash';

function supportsHighThinking(model: string): boolean {
  return model === 'gemini-3-flash-preview' || model === 'gemini-3.1-pro-preview';
}

function isHtmlGatewayError(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    (lower.includes('unexpected token') && lower.includes('<')) ||
    lower.includes('<!doctype') ||
    lower.includes('is not valid json')
  );
}

function isModelFallbackEligible(err: unknown): boolean {
  if (err instanceof DailyQuotaError) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    isHtmlGatewayError(msg) ||
    msg.includes('404') ||
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('not supported') ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('unavailable') ||
    msg.includes('fetch failed') ||
    msg.includes('thinking')
  );
}

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured in the server environment. Please verify your API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const MIN_GEMINI_REQUEST_GAP_MS = 400;
let lastGeminiCallEndedAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForGeminiPacingGap(): Promise<void> {
  const now = Date.now();
  const elapsed = now - lastGeminiCallEndedAt;
  if (lastGeminiCallEndedAt > 0 && elapsed < MIN_GEMINI_REQUEST_GAP_MS) {
    await sleep(MIN_GEMINI_REQUEST_GAP_MS - elapsed);
  }
}

function parseRetryDelayMs(msg: string): number | null {
  if (/retry\s+in\s+\d+h/i.test(msg)) {
    return null;
  }
  const retryInMatch = msg.match(/retry\s+in\s+([\d.]+)\s*s/i);
  if (retryInMatch) {
    const secs = parseFloat(retryInMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(Math.max(Math.ceil(secs * 1000) + 1000, 5000), 65000);
    }
  }
  const retryDelayMatch = msg.match(/retryDelay["']?\s*[:=]\s*["']?([\d.]+)s/i);
  if (retryDelayMatch) {
    const secs = parseFloat(retryDelayMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(Math.max(Math.ceil(secs * 1000) + 1000, 5000), 65000);
    }
  }
  return null;
}

function isDailyQuotaExhausted(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('requests per day') ||
    lower.includes('per day limit') ||
    lower.includes('perday') ||
    lower.includes('requestsperday') ||
    lower.includes('daily limit') ||
    lower.includes('generate_content_free_tier_requests') ||
    lower.includes('quota_limit_value":"0"') ||
    lower.includes('limit: 0') ||
    /retry\s+in\s+\d+h/i.test(msg)
  );
}

const RATE_LIMIT_BACKOFF_SCHEDULE_MS = [6000, 14000, 28000, 45000, 62000];

class DailyQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DailyQuotaError';
  }
}

async function withRetry<T>(
  modelName: string,
  fn: () => Promise<T>,
  maxAttempts = 6
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await waitForGeminiPacingGap();
    try {
      const result = await fn();
      lastGeminiCallEndedAt = Date.now();
      return result;
    } catch (err: unknown) {
      lastGeminiCallEndedAt = Date.now();
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);

      const isRateLimit = msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
      const htmlGateway = isHtmlGatewayError(msg);
      const isTransientServer =
        htmlGateway ||
        msg.includes('500') ||
        msg.includes('502') ||
        msg.includes('503') ||
        msg.includes('504') ||
        msg.includes('UNAVAILABLE') ||
        msg.toLowerCase().includes('fetch failed') ||
        msg.toLowerCase().includes('econnreset');
      const dailyExhausted = isRateLimit && isDailyQuotaExhausted(msg);
      const isRetryable = (isRateLimit && !dailyExhausted) || isTransientServer;

      if (!isRetryable || attempt === maxAttempts) {
        if (
          msg.includes('403') ||
          msg.includes('PERMISSION_DENIED') ||
          msg.includes('API_KEY_INVALID')
        ) {
          throw new Error(
            'Gemini API key error (403/400). Please verify your Gemini API key in AI Studio.'
          );
        }
        if (dailyExhausted) {
          const limitMatch = msg.match(/limit:\s*(\d+)/i);
          const limitInfo = limitMatch ? ` (limit: ${limitMatch[1]}/day)` : '';
          throw new DailyQuotaError(
            `Gemini API daily free-tier quota reached for ${modelName}${limitInfo} (not your YouTube Data API v3 key).`
          );
        }
        if (isRateLimit) {
          throw new Error(
            `Gemini API per-minute rate limit (RPM/TPM) reached on ${modelName} after automatic cooldown retries (not your YouTube Data API v3 key). Please wait ~60 seconds and try again.`
          );
        }
        if (htmlGateway) {
          throw new Error(
            `Upstream API gateway returned a temporary HTML error page on ${modelName}. Please try again.`
          );
        }
        throw err;
      }

      const parsedDelay = parseRetryDelayMs(msg);
      const fallbackDelay = isRateLimit
        ? RATE_LIMIT_BACKOFF_SCHEDULE_MS[
            Math.min(attempt - 1, RATE_LIMIT_BACKOFF_SCHEDULE_MS.length - 1)
          ]
        : 2000 * Math.pow(2, attempt - 1);

      await sleep(parsedDelay ?? fallbackDelay);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Gemini API request failed');
}

function hasConfiguredGeminiApiKey(): boolean {
  const apiKey = process.env.GEMINI_API_KEY;
  return Boolean(apiKey && apiKey.trim() && apiKey !== 'MY_GEMINI_API_KEY');
}

export async function runMultimodalBatchCall(params: {
  batchIndex: number;
  totalBatches: number;
  timeRange: string;
  videoTitle: string;
  frameBuffers: Array<{
    timestamp: string;
    mimeType: string;
    base64Data: string;
    dataUrl: string;
  }>;
  alignedTranscript: string;
  multimodalAgentMd: string;
}): Promise<string> {
  if (!hasConfiguredGeminiApiKey()) {
    const frameList =
      params.frameBuffers.length > 0
        ? params.frameBuffers.map((f, i) => `- **Frame ${i + 1}** at \`[${f.timestamp}]\` (${f.mimeType})`).join('\n')
        : '- No unique visual frames in this window';
    return [
      `### [${params.timeRange}] ${params.videoTitle} — Batch ${params.batchIndex + 1} of ${params.totalBatches}`,
      '',
      '#### Kept Visual Keyframes (≥40% FFmpeg Visual Difference)',
      frameList,
      '',
      '#### Aligned Transcript & Lecture Content',
      params.alignedTranscript || '(No spoken transcript cues in this time window)',
    ].join('\n');
  }

  const ai = createGeminiClient();
  const parts: Part[] = [];

  for (const frame of params.frameBuffers) {
    parts.push({ text: `[Frame at ${frame.timestamp}]` });
    parts.push({
      inlineData: {
        mimeType: frame.mimeType || 'image/webp',
        data: frame.base64Data,
      },
    });
  }

  parts.push({
    text: [
      `Video Title: ${params.videoTitle}`,
      `Batch: ${params.batchIndex + 1} of ${params.totalBatches}`,
      `Time Window: ${params.timeRange} (${params.frameBuffers.length} unique WebP frames, >=40% visual change)`,
      '',
      'Aligned Transcript for this window:',
      params.alignedTranscript ||
        '(No spoken transcript available for this segment — transcribe all visible slide/board content and visual steps.)',
    ].join('\n'),
  });

  const callBatchModel = (model: string) =>
    withRetry(model, async () => {
      const response = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction:
            params.multimodalAgentMd.trim() ||
            'Extract exhaustive, structured, timestamped notes combining all provided video frames and the aligned 2-minute transcript.',
          ...(supportsHighThinking(model)
            ? {
                thinkingConfig: {
                  thinkingLevel: ThinkingLevel.HIGH,
                },
              }
            : {}),
        },
      });

      const text = (response.text ?? '').trim();
      if (!text) {
        throw new Error(`Empty response from multimodal model on batch ${params.batchIndex + 1}.`);
      }
      return text;
    });

  try {
    return await callBatchModel(MULTIMODAL_BATCH_MODEL);
  } catch (err: unknown) {
    if (isModelFallbackEligible(err) && MULTIMODAL_BATCH_MODEL !== REFINEMENT_FALLBACK_MODEL) {
      try {
        return await callBatchModel(REFINEMENT_FALLBACK_MODEL);
      } catch (fallbackErr: unknown) {
        if (isModelFallbackEligible(fallbackErr)) {
          return await callBatchModel(REFINEMENT_SECONDARY_FALLBACK_MODEL);
        }
        throw fallbackErr;
      }
    }
    throw err;
  }
}

export async function runFinalRefinementCall(params: {
  videoTitle: string;
  channelTitle: string;
  durationFormatted: string;
  batchResults: Array<{
    batchIndex: number;
    timeRange: string;
    output: string;
  }>;
  refinementAgentMd: string;
}): Promise<string> {
  if (!hasConfiguredGeminiApiKey()) {
    const sections = params.batchResults.map((b) => b.output).join('\n\n---\n\n');
    return [
      `# ${params.videoTitle}`,
      '',
      `- **Source / Channel**: ${params.channelTitle}`,
      `- **Duration**: \`${params.durationFormatted}\``,
      `- **Processed Batches**: ${params.batchResults.length}`,
      '',
      '---',
      '',
      sections,
    ].join('\n');
  }

  const ai = createGeminiClient();

  const systemInstruction =
    params.refinementAgentMd.trim() ||
    'Synthesize all batch notes into an exhaustive, multi-page, textbook-grade Markdown study document without compressing or omitting details.';

  const executePrompt = async (promptText: string): Promise<string> => {
    const callModel = async (model: string): Promise<string> =>
      withRetry(model, async () => {
        const response = await ai.models.generateContent({
          model,
          contents: promptText,
          config: {
            systemInstruction,
            ...(supportsHighThinking(model)
              ? {
                  thinkingConfig: {
                    thinkingLevel: ThinkingLevel.HIGH,
                  },
                }
              : {}),
          },
        });

        const text = (response.text ?? '').trim();
        if (!text) {
          throw new Error(`Empty response from final refinement model (${model}).`);
        }
        return text;
      });

    try {
      return await callModel(REFINEMENT_PRIMARY_MODEL);
    } catch (err: unknown) {
      if (isModelFallbackEligible(err)) {
        try {
          return await callModel(REFINEMENT_FALLBACK_MODEL);
        } catch (fallbackErr: unknown) {
          if (
            isModelFallbackEligible(fallbackErr) &&
            REFINEMENT_FALLBACK_MODEL !== REFINEMENT_SECONDARY_FALLBACK_MODEL
          ) {
            return await callModel(REFINEMENT_SECONDARY_FALLBACK_MODEL);
          }
          throw fallbackErr;
        }
      }
      throw err;
    }
  };

  const totalBatches = params.batchResults.length;
  const chunkSize =
    REFINEMENT_BATCHES_PER_CHUNK > 0 ? REFINEMENT_BATCHES_PER_CHUNK : totalBatches;

  // If total batches fit in a single chunk, run 1 pass
  if (totalBatches <= chunkSize) {
    const combinedBatches = params.batchResults
      .map((b) => `=== Batch ${b.batchIndex + 1} (${b.timeRange}) ===\n${b.output}`)
      .join('\n\n');

    const singlePrompt = [
      `Video Title: ${params.videoTitle}`,
      `Channel: ${params.channelTitle}`,
      `Duration: ${params.durationFormatted}`,
      `Total 2-Minute Batches Processed: ${totalBatches}`,
      '',
      'Below are the sequential multimodal extraction batches from the video. Compile them into a complete, exhaustive study document following your system instructions (DO NOT compress into a short summary):',
      '',
      combinedBatches,
    ].join('\n');

    return executePrompt(singlePrompt);
  }

  // Multi-Chunk Refinement (e.g., 10 batches per chunk) so long 1-3 hour lectures
  // never get compressed into a single page!
  const chunks: Array<typeof params.batchResults> = [];
  for (let i = 0; i < totalBatches; i += chunkSize) {
    chunks.push(params.batchResults.slice(i, i + chunkSize));
  }

  const refinedSections: string[] = [];

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const chunk = chunks[cIdx];
    const firstBatch = chunk[0];
    const lastBatch = chunk[chunk.length - 1];
    const startRange = firstBatch.timeRange.split(' - ')[0] || firstBatch.timeRange;
    const endRange = lastBatch.timeRange.split(' - ')[1] || lastBatch.timeRange;

    const combinedChunkBatches = chunk
      .map((b) => `=== Batch ${b.batchIndex + 1} (${b.timeRange}) ===\n${b.output}`)
      .join('\n\n');

    const chunkPrompt = [
      `Video Title: ${params.videoTitle}`,
      `Channel: ${params.channelTitle}`,
      `Total Video Duration: ${params.durationFormatted}`,
      `Section: Part ${cIdx + 1} of ${chunks.length} (Batches ${firstBatch.batchIndex + 1} to ${
        lastBatch.batchIndex + 1
      }, Time Window: ${startRange} - ${endRange})`,
      '',
      `IMPORTANT: You are writing Part ${cIdx + 1} of a ${
        chunks.length
      }-part exhaustive study guide. Retain 100% of the definitions, formulas, code blocks, tables, mechanisms, and solved questions from these batches (${
        firstBatch.batchIndex + 1
      } to ${lastBatch.batchIndex + 1}). Do NOT write a brief summary.`,
      '',
      combinedChunkBatches,
    ].join('\n');

    const sectionMarkdown = await executePrompt(chunkPrompt);
    refinedSections.push(
      `<!-- Part ${cIdx + 1} of ${chunks.length} (${startRange} - ${endRange}) -->\n${sectionMarkdown}`
    );
  }

  return refinedSections.join('\n\n---\n\n');
}

export async function runDocumentNoteExtractionCall(params: {
  fileName: string;
  mimeType: string;
  extractedText?: string;
  inlineBase64Data?: string;
  refinementAgentMd: string;
}): Promise<string> {
  if (!hasConfiguredGeminiApiKey()) {
    const bodyText = (params.extractedText || '').trim();
    return [
      `# ${params.fileName}`,
      '',
      `- **Source Document**: \`${params.fileName}\` (${params.mimeType || 'document'})`,
      '',
      '---',
      '',
      bodyText || '_Uploaded binary/image document processed locally._',
    ].join('\n');
  }

  const ai = createGeminiClient();
  const parts: Part[] = [];

  if (params.inlineBase64Data && params.mimeType) {
    parts.push({
      inlineData: {
        mimeType: params.mimeType,
        data: params.inlineBase64Data,
      },
    });
  }

  parts.push({
    text: [
      `Document File: ${params.fileName}`,
      `MIME Type: ${params.mimeType}`,
      '',
      'Convert the uploaded document/image into an exhaustive, well-structured, textbook-grade Markdown study guide retaining all definitions, formulas, tables, code snippets, and key facts:',
      '',
      params.extractedText || '(Extract all visual and textual information directly from the attached document/image.)',
    ].join('\n'),
  });

  const systemInstruction =
    params.refinementAgentMd.trim() ||
    'Synthesize the provided document into an exhaustive, textbook-grade Markdown study guide without omitting details.';

  const callDocModel = (model: string) =>
    withRetry(model, async () => {
      const response = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction,
          ...(supportsHighThinking(model)
            ? {
                thinkingConfig: {
                  thinkingLevel: ThinkingLevel.HIGH,
                },
              }
            : {}),
        },
      });
      const text = (response.text ?? '').trim();
      if (!text) {
        throw new Error(`Empty response when generating study notes for ${params.fileName}.`);
      }
      return text;
    });

  try {
    return await callDocModel(REFINEMENT_PRIMARY_MODEL);
  } catch (err: unknown) {
    if (isModelFallbackEligible(err)) {
      try {
        return await callDocModel(REFINEMENT_FALLBACK_MODEL);
      } catch (fallbackErr: unknown) {
        if (isModelFallbackEligible(fallbackErr)) {
          return await callDocModel(REFINEMENT_SECONDARY_FALLBACK_MODEL);
        }
        throw fallbackErr;
      }
    }
    throw err;
  }
}