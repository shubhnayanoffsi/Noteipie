export interface CustomMultimodalConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
]);

export function validateAndNormalizeBaseUrl(rawUrl: string): {
  chatCompletionsUrl: string;
  modelsUrl: string;
  originHost: string;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Base URL is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Base URL. Include http:// or https:// (for example http://localhost:11434/v1).');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Base URL must start with http:// or https://.');
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(hostLower) || hostLower.endsWith('.metadata.google.internal')) {
    throw new Error('This endpoint hostname is not allowed.');
  }

  const cleanHref = parsed.toString().replace(/\/+$/, '');

  let chatCompletionsUrl: string;
  let modelsUrl: string;

  if (/\/chat\/completions$/i.test(cleanHref)) {
    chatCompletionsUrl = cleanHref;
    modelsUrl = cleanHref.replace(/\/chat\/completions$/i, '/models');
  } else {
    chatCompletionsUrl = `${cleanHref}/chat/completions`;
    modelsUrl = `${cleanHref}/models`;
  }

  return {
    chatCompletionsUrl,
    modelsUrl,
    originHost: parsed.host,
  };
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const cleanedKey = apiKey.trim();
  if (cleanedKey) {
    headers['Authorization'] = `Bearer ${cleanedKey}`;
  }
  return headers;
}

function isLocalHostname(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    lower.startsWith('localhost') ||
    lower.startsWith('127.0.0.1') ||
    lower.startsWith('0.0.0.0') ||
    lower.startsWith('[::1]')
  );
}

function formatConnectionError(err: unknown, originHost: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    isLocalHostname(originHost) &&
    (raw.includes('ECONNREFUSED') ||
      raw.includes('fetch failed') ||
      raw.includes('ENOTFOUND') ||
      raw.includes('EHOSTUNREACH'))
  ) {
    return `Could not reach ${originHost} from this server. If this app is running in the cloud preview, expose your local model with an HTTPS tunnel (such as Cloudflare Tunnel or ngrok) or run the app locally on the same machine.`;
  }
  return raw;
}

export async function verifyCustomMultimodalEndpoint(
  config: CustomMultimodalConfig
): Promise<{
  verified: boolean;
  message: string;
  detectedModels?: string[];
}> {
  const { chatCompletionsUrl, modelsUrl, originHost } = validateAndNormalizeBaseUrl(config.baseUrl);
  const headers = buildAuthHeaders(config.apiKey);

  // 1) Try standard OpenAI-compatible GET /models first
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(modelsUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json().catch(() => null);
      const list: unknown[] = Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.models)
        ? data.models
        : [];
      const modelIds = list
        .map((m) => {
          if (typeof m === 'string') return m;
          if (m && typeof m === 'object') {
            const obj = m as Record<string, unknown>;
            if (typeof obj.id === 'string') return obj.id;
            if (typeof obj.name === 'string') return obj.name;
          }
          return '';
        })
        .filter(Boolean)
        .slice(0, 12);

      const configuredModel = config.model.trim();
      const summary = configuredModel
        ? `Connected to ${originHost} (model: ${configuredModel}).`
        : modelIds.length > 0
        ? `Connected to ${originHost}. Found ${modelIds.length} model(s), e.g. ${modelIds[0]}.`
        : `Connected to ${originHost}.`;

      return {
        verified: true,
        message: summary,
        detectedModels: modelIds,
      };
    }

    if (res.status === 401 || res.status === 403) {
      return {
        verified: false,
        message: `Authentication failed (${res.status}) at ${originHost}. Please check your Multimodal API Key.`,
      };
    }
  } catch (err: unknown) {
    // If network unreachable, report immediately
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('AbortError') || msg.includes('aborted')) {
      return {
        verified: false,
        message: `Timed out connecting to ${originHost}. Check that your endpoint is running and reachable.`,
      };
    }
    return {
      verified: false,
      message: formatConnectionError(err, originHost),
    };
  }

  // 2) Fallback: lightweight POST /chat/completions ping if /models returned 404/405
  const modelToTest = config.model.trim();
  if (!modelToTest) {
    return {
      verified: false,
      message: `${originHost} responded without a /models listing. Please enter a Model Name to verify /chat/completions.`,
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(chatCompletionsUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelToTest,
        messages: [{ role: 'user', content: 'Reply OK' }],
        max_tokens: 8,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.ok) {
      return {
        verified: true,
        message: `Connected & verified ${modelToTest} at ${originHost}.`,
      };
    }

    const errText = await res.text().catch(() => '');
    return {
      verified: false,
      message: `Endpoint returned HTTP ${res.status}: ${errText.slice(0, 180) || res.statusText}`,
    };
  } catch (err: unknown) {
    return {
      verified: false,
      message: formatConnectionError(err, originHost),
    };
  }
}

export async function runCustomMultimodalBatchCall(params: {
  config: CustomMultimodalConfig;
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
  const { chatCompletionsUrl, originHost } = validateAndNormalizeBaseUrl(params.config.baseUrl);
  const modelName = params.config.model.trim();
  if (!modelName) {
    throw new Error(
      'Custom Multimodal Model Name is empty. Please set a Model Name in Settings > APIs.'
    );
  }

  const headers = buildAuthHeaders(params.config.apiKey);

  const userContent: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = [];

  for (const frame of params.frameBuffers) {
    userContent.push({ type: 'text', text: `[Frame at ${frame.timestamp}]` });
    userContent.push({
      type: 'image_url',
      image_url: {
        url: frame.dataUrl || `data:${frame.mimeType || 'image/webp'};base64,${frame.base64Data}`,
      },
    });
  }

  userContent.push({
    type: 'text',
    text: [
      `Video Title: ${params.videoTitle}`,
      `Batch: ${params.batchIndex + 1} of ${params.totalBatches}`,
      `Time Window: ${params.timeRange} (${params.frameBuffers.length} unique WebP frames, >=40% visual change)`,
      '',
      'Aligned Transcript for this window:',
      params.alignedTranscript ||
        '(No spoken transcript available for this segment — rely on the visual frames.)',
    ].join('\n'),
  });

  const systemPrompt =
    params.multimodalAgentMd.trim() ||
    'Extract clear, structured, timestamped notes combining all provided video frames and the aligned 2-minute transcript.';

  const maxAttempts = 4;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 180000);

      const res = await fetch(chatCompletionsUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const isRetryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
        if (isRetryable && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 3000 * attempt));
          continue;
        }
        throw new Error(
          `Custom Multimodal API (${originHost}) returned HTTP ${res.status} on batch ${
            params.batchIndex + 1
          }: ${errBody.slice(0, 260) || res.statusText}`
        );
      }

      const data = await res.json();
      const rawContent = data?.choices?.[0]?.message?.content;

      let text = '';
      if (typeof rawContent === 'string') {
        text = rawContent.trim();
      } else if (Array.isArray(rawContent)) {
        text = rawContent
          .map((part: unknown) => {
            if (typeof part === 'string') return part;
            if (part && typeof part === 'object' && 'text' in part) {
              return String((part as { text?: unknown }).text ?? '');
            }
            return '';
          })
          .join('\n')
          .trim();
      }

      if (!text) {
        throw new Error(
          `Empty response from Custom Multimodal API (${modelName}) on batch ${params.batchIndex + 1}.`
        );
      }
      return text;
    } catch (err: unknown) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < maxAttempts && (msg.includes('429') || msg.includes('503') || msg.includes('502'))) {
        await new Promise((r) => setTimeout(r, 3000 * attempt));
        continue;
      }
      throw new Error(formatConnectionError(err, originHost));
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Custom Multimodal API request failed.');
}
