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
  fallbackChatCompletionsUrl: string | null;
  modelsUrl: string;
  fallbackModelsUrl: string | null;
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
  let fallbackChatCompletionsUrl: string | null = null;
  let modelsUrl: string;
  let fallbackModelsUrl: string | null = null;

  if (/\/chat\/completions$/i.test(cleanHref)) {
    chatCompletionsUrl = cleanHref;
    modelsUrl = cleanHref.replace(/\/chat\/completions$/i, '/models');
  } else {
    chatCompletionsUrl = `${cleanHref}/chat/completions`;
    modelsUrl = `${cleanHref}/models`;
    if (!/\/v1$/i.test(cleanHref)) {
      fallbackChatCompletionsUrl = `${cleanHref}/v1/chat/completions`;
      fallbackModelsUrl = `${cleanHref}/v1/models`;
    }
  }

  return {
    chatCompletionsUrl,
    fallbackChatCompletionsUrl,
    modelsUrl,
    fallbackModelsUrl,
    originHost: parsed.host,
  };
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'ngrok-skip-browser-warning': 'true',
  };
  const cleanedKey = apiKey.trim();
  if (cleanedKey) {
    headers['Authorization'] = `Bearer ${cleanedKey}`;
  }
  return headers;
}

function isHtmlPayload(rawText: string): boolean {
  const trimmed = rawText.trim().toLowerCase();
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body')
  );
}

async function readJsonPayload(res: Response): Promise<{
  isJson: boolean;
  isHtml: boolean;
  data: Record<string, unknown> | null;
  rawText: string;
}> {
  const rawText = await res.text().catch(() => '');
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { isJson: false, isHtml: false, data: null, rawText: '' };
  }
  if (isHtmlPayload(trimmed)) {
    return { isJson: false, isHtml: true, data: null, rawText: trimmed };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') {
      return {
        isJson: true,
        isHtml: false,
        data: parsed as Record<string, unknown>,
        rawText: trimmed,
      };
    }
    return { isJson: false, isHtml: false, data: null, rawText: trimmed };
  } catch {
    return { isJson: false, isHtml: isHtmlPayload(trimmed), data: null, rawText: trimmed };
  }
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
  if (raw.toLowerCase().includes('unexpected token') && raw.toLowerCase().includes('<!doctype')) {
    return `Endpoint at ${originHost} returned an HTML webpage instead of a JSON API response. Check that your Base URL points to an OpenAI-compatible API path (e.g. ending in /v1).`;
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
  const {
    chatCompletionsUrl,
    fallbackChatCompletionsUrl,
    modelsUrl,
    fallbackModelsUrl,
    originHost,
  } = validateAndNormalizeBaseUrl(config.baseUrl);
  const headers = buildAuthHeaders(config.apiKey);

  const modelUrlsToTry = fallbackModelsUrl ? [modelsUrl, fallbackModelsUrl] : [modelsUrl];
  let sawHtmlOnModels = false;

  // 1) Try standard OpenAI-compatible GET /models (and /v1/models fallback) first
  for (const candidateModelsUrl of modelUrlsToTry) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      const res = await fetch(candidateModelsUrl, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 401 || res.status === 403) {
        return {
          verified: false,
          message: `Authentication failed (${res.status}) at ${originHost}. Please check your Multimodal API Key.`,
        };
      }

      if (res.ok) {
        const parsed = await readJsonPayload(res);
        if (parsed.isHtml) {
          sawHtmlOnModels = true;
          continue;
        }
        if (!parsed.isJson || !parsed.data) {
          continue;
        }

        const data = parsed.data;
        const list: unknown[] = Array.isArray(data.data)
          ? data.data
          : Array.isArray(data.models)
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
    } catch (err: unknown) {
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
  }

  // 2) Fallback: lightweight POST /chat/completions ping if /models returned 404/405/HTML
  const modelToTest = config.model.trim();
  if (!modelToTest) {
    return {
      verified: false,
      message: sawHtmlOnModels
        ? `${originHost} returned an HTML webpage instead of a JSON /models list. Ensure your Base URL ends with /v1 and enter a Model Name.`
        : `${originHost} responded without a /models listing. Please enter a Model Name to verify /chat/completions.`,
    };
  }

  const chatUrlsToTry = fallbackChatCompletionsUrl
    ? [chatCompletionsUrl, fallbackChatCompletionsUrl]
    : [chatCompletionsUrl];

  let lastStatus = 0;
  let lastSnippet = '';
  let sawHtmlOnChat = false;

  for (const candidateChatUrl of chatUrlsToTry) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(candidateChatUrl, {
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

      const parsed = await readJsonPayload(res);
      if (res.ok && parsed.isJson) {
        return {
          verified: true,
          message: `Connected & verified ${modelToTest} at ${originHost}.`,
        };
      }

      if (parsed.isHtml) {
        sawHtmlOnChat = true;
        continue;
      }

      lastStatus = res.status;
      lastSnippet = parsed.rawText.slice(0, 180) || res.statusText;
    } catch (err: unknown) {
      return {
        verified: false,
        message: formatConnectionError(err, originHost),
      };
    }
  }

  if (sawHtmlOnChat || sawHtmlOnModels) {
    return {
      verified: false,
      message: `Endpoint at ${originHost} returned an HTML page (<!doctype html>) instead of JSON. Check that your Base URL points to an OpenAI-compatible API server (e.g. ending in /v1).`,
    };
  }

  return {
    verified: false,
    message: `Endpoint returned HTTP ${lastStatus || 404}: ${lastSnippet || 'Not Found'}`,
  };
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
  const { chatCompletionsUrl, fallbackChatCompletionsUrl, originHost } =
    validateAndNormalizeBaseUrl(params.config.baseUrl);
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
  let activeChatUrl = chatCompletionsUrl;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 180000);

      const res = await fetch(activeChatUrl, {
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

      const parsed = await readJsonPayload(res);

      // If user omitted /v1 and the base path returned 404 or an HTML SPA fallback page, automatically switch to /v1/chat/completions
      if (
        (parsed.isHtml || res.status === 404 || res.status === 405) &&
        fallbackChatCompletionsUrl &&
        activeChatUrl !== fallbackChatCompletionsUrl
      ) {
        activeChatUrl = fallbackChatCompletionsUrl;
        attempt -= 1;
        continue;
      }

      if (!res.ok) {
        const isRetryable =
          res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
        if (isRetryable && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 3000 * attempt));
          continue;
        }
        if (parsed.isHtml) {
          throw new Error(
            `Custom Multimodal API (${originHost}) returned an HTML error page (HTTP ${res.status}) on batch ${
              params.batchIndex + 1
            }. Check that your Base URL points to an OpenAI-compatible API endpoint (e.g. ending in /v1).`
          );
        }
        const errMsg =
          typeof (parsed.data?.error as { message?: unknown } | undefined)?.message === 'string'
            ? String((parsed.data?.error as { message?: unknown }).message)
            : parsed.rawText.slice(0, 260) || res.statusText;
        throw new Error(
          `Custom Multimodal API (${originHost}) returned HTTP ${res.status} on batch ${
            params.batchIndex + 1
          }: ${errMsg}`
        );
      }

      if (parsed.isHtml || !parsed.isJson || !parsed.data) {
        throw new Error(
          `Custom Multimodal API (${activeChatUrl}) returned an HTML webpage instead of a JSON API response. Verify your Base URL in Settings > APIs (or clear it to use the built-in Gemini pipeline).`
        );
      }

      const choices = Array.isArray(parsed.data.choices) ? parsed.data.choices : [];
      const firstChoice = choices[0] as { message?: { content?: unknown } } | undefined;
      const rawContent = firstChoice?.message?.content;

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
      if (
        attempt < maxAttempts &&
        (msg.includes('429') || msg.includes('503') || msg.includes('502') || msg.includes('504'))
      ) {
        await new Promise((r) => setTimeout(r, 3000 * attempt));
        continue;
      }
      throw new Error(formatConnectionError(err, originHost));
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Custom Multimodal API request failed.');
}
