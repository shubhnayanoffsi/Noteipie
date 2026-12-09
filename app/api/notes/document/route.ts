import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { runDocumentNoteExtractionCall } from '@/lib/gemini-server';
import { DEFAULT_REFINEMENT_AGENT_MD } from '@/lib/agent-defaults';
import { resolveLocalUploadSession, cleanupLocalUploadSession } from '@/lib/youtube-sync';

export const runtime = 'nodejs';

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

function extractTextFromHtml(rawHtml: string): string {
  const stripped = rawHtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|tr|blockquote|ul|ol|table|h[1-6]|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeXmlEntities(stripped).replace(/\n{3,}/g, '\n\n').trim();
}

function extractTextFromDocxBuffer(buf: Buffer): string {
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return '';

  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let ptr = cdOffset;
  let docXmlString: string | null = null;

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

  if (!docXmlString) return '';
  const paragraphs: string[] = [];
  const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRegex.exec(docXmlString)) !== null) {
    const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let tMatch: RegExpExecArray | null;
    const parts: string[] = [];
    while ((tMatch = tRegex.exec(pMatch[1])) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    const line = parts.join('').trim();
    if (line) paragraphs.push(line);
  }
  return paragraphs.join('\n\n').trim();
}

export async function POST(req: NextRequest) {
  let uploadIdToCleanup: string | null = null;
  try {
    const contentType = req.headers.get('content-type') || '';

    let fileName = '';
    let mimeType = 'application/octet-stream';
    let buf: Buffer;
    let refinementAgentMd = DEFAULT_REFINEMENT_AGENT_MD;

    if (contentType.includes('application/json')) {
      const body = await req.json().catch(() => null);
      const uploadId = typeof body?.uploadId === 'string' ? body.uploadId.trim() : '';
      if (!uploadId) {
        return NextResponse.json(
          { success: false, error: 'Missing uploadId for document note generation.' },
          { status: 400 }
        );
      }
      uploadIdToCleanup = uploadId;
      const session = await resolveLocalUploadSession(uploadId);
      if (!session) {
        return NextResponse.json(
          { success: false, error: 'Uploaded document session not found or expired.' },
          { status: 404 }
        );
      }
      fileName = session.fileName;
      mimeType = session.mimeType || 'application/octet-stream';
      buf = await fs.readFile(session.filePath);
      if (typeof body?.refinementAgentMd === 'string' && body.refinementAgentMd.trim()) {
        refinementAgentMd = body.refinementAgentMd;
      }
    } else {
      const formData = await req.formData();
      const uploaded = formData.get('file');
      const refinementAgentMdRaw = formData.get('refinementAgentMd');

      if (!uploaded || !(uploaded instanceof File)) {
        return NextResponse.json(
          { success: false, error: 'No document or image file provided.' },
          { status: 400 }
        );
      }

      if (typeof refinementAgentMdRaw === 'string' && refinementAgentMdRaw.trim()) {
        refinementAgentMd = refinementAgentMdRaw;
      }

      fileName = uploaded.name;
      mimeType = uploaded.type || 'application/octet-stream';
      const arrayBuf = await uploaded.arrayBuffer();
      buf = Buffer.from(arrayBuf);
    }

    const ext = getFileExtension(fileName);
    let extractedText: string | undefined;
    let inlineBase64Data: string | undefined;

    if (
      ext === '.txt' ||
      ext === '.md' ||
      ext === '.markdown' ||
      ext === '.csv' ||
      ext === '.json' ||
      mimeType.startsWith('text/')
    ) {
      extractedText = buf.toString('utf-8').replace(/^\uFEFF/, '').trim();
    } else if (ext === '.html') {
      extractedText = extractTextFromHtml(buf.toString('utf-8'));
    } else if (ext === '.docx') {
      extractedText = extractTextFromDocxBuffer(buf);
    } else if (ext === '.pdf' || mimeType === 'application/pdf' || mimeType.startsWith('image/')) {
      inlineBase64Data = buf.toString('base64');
    } else {
      extractedText = buf
        .toString('utf-8')
        .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]/g, ' ')
        .trim();
    }

    const contentMarkdown = await runDocumentNoteExtractionCall({
      fileName,
      mimeType:
        ext === '.pdf'
          ? 'application/pdf'
          : mimeType.startsWith('image/')
          ? mimeType
          : 'text/plain',
      extractedText,
      inlineBase64Data,
      refinementAgentMd,
    });

    const cleanTitle = fileName.replace(/\.[^.]+$/, '') || fileName;
    const docId = `doc_${crypto.randomBytes(4).toString('hex')}`;

    const finalNote = {
      title: cleanTitle,
      videoId: docId,
      videoUrl: `local://${fileName}`,
      channelTitle: 'Document Upload',
      durationFormatted: ext ? ext.toUpperCase().replace('.', '') : 'DOC',
      contentMarkdown,
      batchCount: 1,
      totalFrames: 0,
      createdAtIso: new Date().toISOString(),
    };

    return NextResponse.json({
      success: true,
      finalNote,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to generate notes from document.';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  } finally {
    if (uploadIdToCleanup) {
      await cleanupLocalUploadSession(uploadIdToCleanup);
    }
  }
}
