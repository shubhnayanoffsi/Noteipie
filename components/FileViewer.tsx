'use client';

import React, { useState } from 'react';
import {
  FileText,
  Image as ImageIcon,
  FileCode,
  Music,
  Video,
  Copy,
  Check,
  Download,
  ExternalLink,
} from 'lucide-react';

export interface CapturedPreviewFrame {
  timestamp: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface UploadedFileData {
  file: File;
  name: string;
  size: string;
  type: string;
  previewUrl?: string;
  textContent?: string;
  lineCount?: number;
  wordCount?: number;
  durationFormatted?: string;
  dimensions?: string;
  capturedFrames?: CapturedPreviewFrame[];
}

interface FileViewerProps {
  data: UploadedFileData;
}

export function FileViewer({ data }: FileViewerProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyText = async () => {
    if (!data.textContent) return;
    try {
      await navigator.clipboard.writeText(data.textContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleDownloadFile = () => {
    if (!data.previewUrl) return;
    const a = document.createElement('a');
    a.href = data.previewUrl;
    a.download = data.name;
    a.click();
  };

  const lowerName = data.name.toLowerCase();
  const isImage =
    data.type.startsWith('image/') ||
    lowerName.endsWith('.png') ||
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg') ||
    lowerName.endsWith('.webp');
  const isAudio =
    data.type.startsWith('audio/') ||
    lowerName.endsWith('.mp3') ||
    lowerName.endsWith('.wav') ||
    lowerName.endsWith('.m4a');
  const isVideo =
    data.type.startsWith('video/') ||
    lowerName.endsWith('.mp4') ||
    lowerName.endsWith('.webm') ||
    lowerName.endsWith('.mov');
  const isPdf = data.type === 'application/pdf' || lowerName.endsWith('.pdf');
  const isText =
    data.type.startsWith('text/') ||
    lowerName.endsWith('.txt') ||
    lowerName.endsWith('.md') ||
    lowerName.endsWith('.markdown') ||
    lowerName.endsWith('.json') ||
    lowerName.endsWith('.csv') ||
    lowerName.endsWith('.ts') ||
    lowerName.endsWith('.js');

  return (
    <div className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden shadow-sm">
      {/* Clean File Header */}
      <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] inline-flex items-center justify-center shrink-0">
            {isImage ? (
              <ImageIcon className="w-4 h-4" />
            ) : isAudio ? (
              <Music className="w-4 h-4" />
            ) : isVideo ? (
              <Video className="w-4 h-4" />
            ) : isText ? (
              <FileCode className="w-4 h-4" />
            ) : (
              <FileText className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[var(--text-primary)] truncate">
              {data.name}
            </h3>
            <div className="flex items-center flex-wrap gap-x-2 text-xs text-[var(--text-secondary)] mt-0.5">
              <span className="font-mono tabular-nums">{data.size}</span>
              <span aria-hidden="true">·</span>
              <span>{data.type || 'File'}</span>
              {data.durationFormatted && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{data.durationFormatted}</span>
                </>
              )}
              {data.dimensions && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{data.dimensions}</span>
                </>
              )}
              {data.lineCount !== undefined && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{data.lineCount} lines</span>
                </>
              )}
              {data.wordCount !== undefined && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{data.wordCount} words</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {data.textContent && (
            <button
              type="button"
              onClick={handleCopyText}
              className="h-9 px-3 bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] rounded-lg text-xs font-medium text-[var(--text-primary)] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span className="text-[var(--accent)]">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>Copy</span>
                </>
              )}
            </button>
          )}

          {data.previewUrl && (
            <button
              type="button"
              onClick={handleDownloadFile}
              className="h-9 px-3 bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] rounded-lg text-xs font-medium text-[var(--text-primary)] transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              <span>Download</span>
            </button>
          )}
        </div>
      </div>

      {/* Preview Body */}
      <div className="p-5 sm:p-6 space-y-5">
        {isImage && data.previewUrl && (
          <div className="rounded-lg overflow-hidden bg-[var(--bg-subtle)] border border-[var(--border-subtle)] flex items-center justify-center p-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={data.previewUrl}
              alt={data.name}
              className="max-h-96 w-auto object-contain rounded"
            />
          </div>
        )}

        {isAudio && data.previewUrl && (
          <div className="p-4 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg">
            <audio controls src={data.previewUrl} className="w-full" />
          </div>
        )}

        {isVideo && data.previewUrl && (
          <div className="space-y-4">
            <div className="rounded-lg overflow-hidden bg-black border border-[var(--border-subtle)]">
              <video controls src={data.previewUrl} className="w-full max-h-96 object-contain" />
            </div>

            {data.capturedFrames && data.capturedFrames.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                  <span className="font-medium">
                    Sampled native-resolution WebP frames (0.95 quality)
                  </span>
                  <span className="font-mono tabular-nums">
                    {data.capturedFrames.length} frames
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {data.capturedFrames.map((frame, idx) => (
                    <div
                      key={`${frame.timestamp}-${idx}`}
                      className="rounded-lg overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-subtle)]"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={frame.dataUrl}
                        alt={`Frame at ${frame.timestamp}`}
                        className="w-full h-24 object-cover"
                      />
                      <div className="px-2 py-1 text-[11px] font-mono tabular-nums text-[var(--text-secondary)] flex items-center justify-between">
                        <span>{frame.timestamp}</span>
                        <span>
                          {frame.width}×{frame.height}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {isPdf && data.previewUrl && (
          <div className="space-y-3">
            <div className="h-[420px] rounded-lg overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
              <iframe
                src={`${data.previewUrl}#toolbar=0`}
                title={data.name}
                className="w-full h-full border-0"
              />
            </div>
            <div className="flex justify-end">
              <a
                href={data.previewUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs text-[var(--accent)] hover:text-[var(--accent-hover)] transition-colors"
              >
                <span>Open PDF in new tab</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        )}

        {isText && data.textContent && (
          <div className="max-h-[420px] overflow-y-auto bg-[var(--code-bg)] border border-[var(--code-border)] rounded-lg p-4 font-mono text-xs text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap select-text">
            {data.textContent}
          </div>
        )}

        {!isImage && !isAudio && !isVideo && !isPdf && !isText && (
          <div className="py-10 px-4 text-center bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg space-y-1">
            <p className="text-sm font-medium text-[var(--text-primary)]">File loaded</p>
            <p className="text-xs text-[var(--text-secondary)]">
              {data.name} ({data.size})
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
