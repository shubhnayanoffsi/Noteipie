'use client';

import React, { useState } from 'react';
import {
  Film,
  CheckCircle2,
  Clock,
  Download,
  Maximize2,
  X,
  Sparkles,
  Trash2,
} from 'lucide-react';

export interface KeptFrameItem {
  frameIndex: number;
  startSec?: number;
  endSec?: number;
  timestamp: string;
  timeRange?: string;
  fileName: string;
  mimeType: 'image/webp';
  diffPercent: number;
  frameSource?: 'hd-video-stream' | 'storyboard-crop' | 'thumbnail-fallback' | 'local-video';
  dataUrl: string;
  width?: number;
  height?: number;
}

interface FramesGalleryProps {
  frames: KeptFrameItem[];
  sourceName: string;
  totalScanned: number;
  deletedCount: number;
  isExtracting: boolean;
  onGoToWorkspace: () => void;
}

export function FramesGallery({
  frames,
  sourceName,
  totalScanned,
  deletedCount,
  isExtracting,
  onGoToWorkspace,
}: FramesGalleryProps) {
  const [selectedFrame, setSelectedFrame] = useState<KeptFrameItem | null>(null);

  const handleDownloadFrame = (frame: KeptFrameItem) => {
    if (!frame.dataUrl) return;
    const link = document.createElement('a');
    link.href = frame.dataUrl;
    link.download = frame.fileName || `frame_${frame.timestamp.replace(/:/g, '-')}.webp`;
    link.click();
  };

  return (
    <div className="space-y-6">
      {/* Header & Summary */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-[var(--border-subtle)]">
        <div className="space-y-1 min-w-0">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-[var(--accent)]">
            <Film className="w-3.5 h-3.5" />
            <span>FFmpeg Visual Difference Filter (≥40% threshold · 0.95 WebP · Native Res)</span>
          </div>
          <h1 className="font-display text-2xl sm:text-[28px] font-semibold tracking-tight text-[var(--text-primary)] truncate">
            Kept Frames
          </h1>
          <p className="text-sm text-[var(--text-secondary)] truncate">
            {sourceName
              ? `Showing kept frames for: ${sourceName}`
              : 'Every frame that passes the ≥40% visual difference check is kept and displayed below.'}
          </p>
        </div>

        {/* Metrics Pills */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs flex items-center gap-2">
            <span className="text-[var(--text-secondary)]">Scanned:</span>
            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
              {Math.max(totalScanned, frames.length + deletedCount)}
            </span>
          </div>
          <div className="px-3 py-1.5 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-xs flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span className="text-[var(--accent)] font-medium">Kept:</span>
            <span className="font-mono font-semibold tabular-nums text-[var(--accent)]">
              {frames.length}
            </span>
          </div>
          <div className="px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs flex items-center gap-2">
            <Trash2 className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span className="text-[var(--text-secondary)]">Deleted (&lt;40% diff):</span>
            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
              {deletedCount}
            </span>
          </div>
        </div>
      </div>

      {isExtracting && (
        <div className="px-4 py-3 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-between gap-3 text-xs text-[var(--accent)]">
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-4 h-4 animate-pulse shrink-0" />
            <span className="font-medium">
              Extracting and comparing frames in real time — kept frames appear below as soon as they pass the ≥40% visual difference filter.
            </span>
          </div>
          <span className="font-mono font-semibold tabular-nums shrink-0">
            {frames.length} kept
          </span>
        </div>
      )}

      {/* Frames Grid or Empty State */}
      {frames.length === 0 ? (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-10 sm:p-14 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)] mx-auto flex items-center justify-center">
            <Film className="w-6 h-6" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              No kept frames active
            </h2>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              When you submit a YouTube lecture URL or select a local video in Browse File, every 15s frame kept by the FFmpeg filter (≥40% visual diff · 0.95 WebP) is shown here during processing and automatically resets when the Live Pipeline reaches 100%.
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={onGoToWorkspace}
              className="h-9 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              Go to Workspace
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {frames.map((frame, idx) => (
            <article
              key={`${frame.frameIndex}-${frame.timestamp}-${idx}`}
              className="group bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] rounded-xl overflow-hidden shadow-sm transition-all flex flex-col"
            >
              {/* Frame Image Preview */}
              <div className="relative aspect-video bg-black overflow-hidden">
                {frame.dataUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={frame.dataUrl}
                    alt={`Kept frame at ${frame.timestamp}`}
                    className="w-full h-full object-contain cursor-pointer transition-transform duration-200 group-hover:scale-[1.02]"
                    onClick={() => setSelectedFrame(frame)}
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-xs text-[var(--text-muted)]">
                    Frame @ {frame.timestamp}
                  </div>
                )}

                {/* Top-left Kept Badge */}
                <div className="absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-black/75 backdrop-blur-sm border border-white/15 text-[11px] font-semibold text-emerald-300">
                  <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                  <span>Kept #{idx + 1}</span>
                </div>

                {/* Top-right Timestamp Badge */}
                <div className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-black/75 backdrop-blur-sm border border-white/15 font-mono text-[11px] font-semibold tabular-nums text-amber-300">
                  <Clock className="w-3 h-3" />
                  <span>{frame.timestamp}</span>
                </div>

                {/* Bottom-right Expand Action */}
                {frame.dataUrl && (
                  <button
                    type="button"
                    onClick={() => setSelectedFrame(frame)}
                    title="Inspect native-resolution WebP frame"
                    className="absolute bottom-2.5 right-2.5 w-7 h-7 rounded-md bg-black/75 hover:bg-black text-white border border-white/15 inline-flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Frame Metadata Footer */}
              <div className="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      Frame #{frame.frameIndex + 1}
                    </span>
                    <span
                      className="px-2 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] font-mono text-[11px] font-semibold tabular-nums text-[var(--accent)]"
                      title="Visual difference from previous kept frame"
                    >
                      {idx === 0 && frame.diffPercent === 100
                        ? 'Baseline (100%)'
                        : `${frame.diffPercent}% diff`}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)] font-mono tabular-nums">
                    <span>{frame.timeRange || `Timestamp ${frame.timestamp}`}</span>
                    <span>
                      {frame.width && frame.height
                        ? `${frame.width}×${frame.height} · 0.95 WebP`
                        : '0.95 WebP'}
                    </span>
                  </div>

                  <p
                    className="text-[11px] font-mono text-[var(--text-muted)] truncate"
                    title={frame.fileName}
                  >
                    {frame.fileName}
                  </p>
                </div>

                <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    Kept (≥40% diff)
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDownloadFrame(frame)}
                    disabled={!frame.dataUrl}
                    className="h-7 px-2.5 rounded-md bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-3 h-3 text-[var(--text-muted)]" />
                    <span>Save WebP</span>
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Full-Resolution Frame Lightbox Modal */}
      {selectedFrame && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Kept frame at ${selectedFrame.timestamp}`}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6"
          onClick={() => setSelectedFrame(null)}
        >
          <div
            className="max-w-5xl w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="px-2 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent-border)] font-mono text-xs font-semibold text-[var(--accent)]">
                  {selectedFrame.timestamp}
                </span>
                <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                  {selectedFrame.fileName}
                </span>
                <span className="text-xs font-mono text-[var(--text-secondary)] hidden sm:inline">
                  ({selectedFrame.diffPercent}% visual diff · 0.95 WebP)
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadFrame(selectedFrame)}
                  className="h-8 px-3 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download WebP</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedFrame(null)}
                  aria-label="Close preview"
                  className="w-8 h-8 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-black overflow-auto flex items-center justify-center p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={selectedFrame.dataUrl}
                alt={`Kept frame at ${selectedFrame.timestamp}`}
                className="max-w-full max-h-[75vh] object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
