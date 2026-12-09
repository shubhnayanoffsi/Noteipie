import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { resolveLocalUploadSession, cleanupLocalUploadSession } from '@/lib/youtube-sync';

export const runtime = 'nodejs';

const ALLOWED_EXTENSIONS = new Set(['.txt', '.md', '.docx', '.pdf', '.html']);

function getFileExtension(filename: string): string {
  const lower = filename.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  return dotIdx >= 0 ? lower.slice(dotIdx) : '';
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function parseHtmlToCleanMarkdown(rawHtml: string): string {
  let content = rawHtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  content = content
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n')
    .replace(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi, '\n#### $1\n')
    .replace(/<h5\b[^>]*>([\s\S]*?)<\/h5>/gi, '\n##### $1\n')
    .replace(/<h6\b[^>]*>([\s\S]*?)<\/h6>/gi, '\n###### $1\n')
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, '\n```\n$1\n```\n')
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
    .replace(/<strong\b[^>]*>([\s\S]*?)<\/strong>/gi, '**$1**')
    .replace(/<b\b[^>]*>([\s\S]*?)<\/b>/gi, '**$1**')
    .replace(/<em\b[^>]*>([\s\S]*?)<\/em>/gi, '*$1*')
    .replace(/<i\b[^>]*>([\s\S]*?)<\/i>/gi, '*$1*')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|tr|blockquote|ul|ol|table)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  return decodeXmlEntities(content)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractDocxTextFromZipBuffer(buf: Buffer): string {
  // Parse Central Directory to accurately find word/document.xml sizes even when data descriptors (bit 3) are used
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  let docXmlString: string | null = null;

  if (eocdOffset >= 0) {
    const cdCount = buf.readUInt16LE(eocdOffset + 10);
    const cdOffset = buf.readUInt32LE(eocdOffset + 16);
    let ptr = cdOffset;

    for (let entry = 0; entry < cdCount && ptr + 46 <= buf.length; entry++) {
      if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
      const compressionMethod = buf.readUInt16LE(ptr + 10);
      const compressedSize = buf.readUInt32LE(ptr + 20);
      const fileNameLen = buf.readUInt16LE(ptr + 28);
      const extraLen = buf.readUInt16LE(ptr + 30);
      const commentLen = buf.readUInt16LE(ptr + 32);
      const localHeaderOffset = buf.readUInt32LE(ptr + 42);

      const fileName = buf.subarray(ptr + 46, ptr + 46 + fileNameLen).toString('utf-8');
      ptr += 46 + fileNameLen + extraLen + commentLen;

      if (fileName === 'word/document.xml' && localHeaderOffset + 30 <= buf.length) {
        if (buf.readUInt32LE(localHeaderOffset) === 0x04034b50) {
          const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
          const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
          const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
          const compressedData = buf.subarray(dataStart, dataStart + compressedSize);

          if (compressionMethod === 0) {
            docXmlString = compressedData.toString('utf-8');
          } else if (compressionMethod === 8) {
            docXmlString = zlib.inflateRawSync(compressedData).toString('utf-8');
          }
          break;
        }
      }
    }
  }

  if (!docXmlString) {
    throw new Error('Could not read word/document.xml inside .docx file.');
  }

  const paragraphs: string[] = [];
  const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let pMatch: RegExpExecArray | null;

  while ((pMatch = pRegex.exec(docXmlString)) !== null) {
    const pBody = pMatch[1];
    const withBreaks = pBody
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');

    const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let tMatch: RegExpExecArray | null;
    const parts: string[] = [];
    while ((tMatch = tRegex.exec(withBreaks)) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    const line = parts.join('').trim();
    if (line) {
      paragraphs.push(line);
    }
  }

  return paragraphs.join('\n\n').trim();
}

function decodePdfLiteralString(str: string): string {
  return str
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function extractTextFromPdfBuffer(buf: Buffer): string {
  const latin1 = buf.toString('latin1');
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  const extractedChunks: string[] = [];

  while ((match = streamRegex.exec(latin1)) !== null) {
    const rawStreamBytes = Buffer.from(match[1], 'latin1');
    let decodedStream = '';
    try {
      decodedStream = zlib.inflateSync(rawStreamBytes).toString('latin1');
    } catch {
      try {
        decodedStream = zlib.inflateRawSync(rawStreamBytes).toString('latin1');
      } catch {
        decodedStream = match[1];
      }
    }

    if (!decodedStream.includes('BT') && !decodedStream.includes('Tj') && !decodedStream.includes('TJ')) {
      continue;
    }

    // Match (text) Tj or [(text) -12 (more)] TJ
    const tjArrayRegex = /\[((?:[^[\]]|\([^)]*\))*)\]\s*TJ/g;
    let arrMatch: RegExpExecArray | null;
    const streamParts: string[] = [];

    while ((arrMatch = tjArrayRegex.exec(decodedStream)) !== null) {
      const inner = arrMatch[1];
      const strRegex = /\(((?:\\.|[^\\)])*)\)/g;
      let sMatch: RegExpExecArray | null;
      const wordParts: string[] = [];
      while ((sMatch = strRegex.exec(inner)) !== null) {
        wordParts.push(decodePdfLiteralString(sMatch[1]));
      }
      if (wordParts.length > 0) {
        streamParts.push(wordParts.join(''));
      }
    }

    const singleTjRegex = /\(((?:\\.|[^\\)])*)\)\s*(?:Tj|'|")/g;
    let singleMatch: RegExpExecArray | null;
    while ((singleMatch = singleTjRegex.exec(decodedStream)) !== null) {
      streamParts.push(decodePdfLiteralString(singleMatch[1]));
    }

    if (streamParts.length > 0) {
      extractedChunks.push(streamParts.join(' '));
    }
  }

  return extractedChunks
    .join('\n')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function extractPdfTextWithGeminiFallback(buf: Buffer): Promise<string> {
  const localExtracted = extractTextFromPdfBuffer(buf);
  if (localExtracted.length >= 40) {
    return localExtracted;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey && apiKey !== 'MY_GEMINI_API_KEY') {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    const candidateModels = [
      'gemini-3-flash-preview',
      'gemini-3.1-flash-lite-preview',
      'gemini-2.5-flash',
    ];

    for (const model of candidateModels) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'application/pdf',
                    data: buf.toString('base64'),
                  },
                },
                {
                  text: 'Extract and return the full text and markdown instructions from this PDF document verbatim without summarizing or omitting any rules.',
                },
              ],
            },
          ],
          config:
            model === 'gemini-3-flash-preview'
              ? {
                  thinkingConfig: {
                    thinkingLevel: ThinkingLevel.HIGH,
                  },
                }
              : undefined,
        });
        const text = (response.text ?? '').trim();
        if (text) return text;
      } catch (err) {
        console.warn(`PDF extraction fallback failed on ${model}:`, err instanceof Error ? err.message : err);
      }
    }
  }

  if (localExtracted) return localExtracted;
  throw new Error('Could not extract readable text from this PDF file.');
}

export async function POST(req: NextRequest) {
  let uploadIdToCleanup: string | null = null;
  try {
    const contentType = req.headers.get('content-type') || '';
    let fileName = '';
    let buf: Buffer;

    if (contentType.includes('application/json')) {
      const body = await req.json().catch(() => null);
      const uploadId = typeof body?.uploadId === 'string' ? body.uploadId.trim() : '';
      if (!uploadId) {
        return NextResponse.json(
          { success: false, error: 'Missing uploadId for agent file parsing.' },
          { status: 400 }
        );
      }
      uploadIdToCleanup = uploadId;
      const session = await resolveLocalUploadSession(uploadId);
      if (!session) {
        return NextResponse.json(
          { success: false, error: 'Uploaded file session not found or expired.' },
          { status: 404 }
        );
      }
      fileName = session.fileName;
      buf = await fs.readFile(session.filePath);
    } else {
      const formData = await req.formData();
      const uploaded = formData.get('file');

      if (!uploaded || !(uploaded instanceof File)) {
        return NextResponse.json(
          { success: false, error: 'No file provided.' },
          { status: 400 }
        );
      }
      fileName = uploaded.name;
      const arrayBuf = await uploaded.arrayBuffer();
      buf = Buffer.from(arrayBuf);
    }

    const ext = getFileExtension(fileName);
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return NextResponse.json(
        {
          success: false,
          error: `Unsupported file type "${ext || fileName}". Inside agent.md, only .txt, .md, .docx, .pdf, or .html files are allowed.`,
        },
        { status: 400 }
      );
    }

    let extractedText = '';

    if (ext === '.txt' || ext === '.md') {
      extractedText = buf.toString('utf-8').replace(/^\uFEFF/, '').trim();
    } else if (ext === '.html') {
      extractedText = parseHtmlToCleanMarkdown(buf.toString('utf-8'));
    } else if (ext === '.docx') {
      extractedText = extractDocxTextFromZipBuffer(buf);
    } else if (ext === '.pdf') {
      extractedText = await extractPdfTextWithGeminiFallback(buf);
    }

    if (!extractedText) {
      return NextResponse.json(
        {
          success: false,
          error: `The uploaded ${ext} file did not contain any readable text.`,
        },
        { status: 422 }
      );
    }

    return NextResponse.json({
      success: true,
      fileName,
      extension: ext,
      content: extractedText,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to parse agent file.';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  } finally {
    if (uploadIdToCleanup) {
      await cleanupLocalUploadSession(uploadIdToCleanup);
    }
  }
}
