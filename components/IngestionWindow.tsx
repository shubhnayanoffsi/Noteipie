'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Upload, Clipboard, Check, Loader2, Youtube } from 'lucide-react';

interface IngestionWindowProps {
  onProcessYouTube: (url: string) => void;
  onUploadFile: (file: File) => void;
  isProcessing: boolean;
  activeSourceType?: 'youtube' | 'file' | null;
}

export function IngestionWindow({
  onProcessYouTube,
  onUploadFile,
  isProcessing,
  activeSourceType,
}: IngestionWindowProps) {
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const [pasteSuccess, setPasteSuccess] = useState(false);
  const [pasteHint, setPasteHint] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const pasteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (pasteTimerRef.current) clearTimeout(pasteTimerRef.current);
    };
  }, []);

  const scheduleClearPasteState = (ms: number) => {
    if (pasteTimerRef.current) clearTimeout(pasteTimerRef.current);
    pasteTimerRef.current = setTimeout(() => {
      setPasteSuccess(false);
      setPasteHint(null);
    }, ms);
  };

  const handleYouTubeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!youtubeUrl.trim() || isProcessing) return;
    setPasteHint(null);
    onProcessYouTube(youtubeUrl.trim());
  };

  const handlePasteClipboard = async () => {
    setPasteHint(null);
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setYoutubeUrl(text.trim());
        setPasteSuccess(true);
        scheduleClearPasteState(1400);
      } else {
        urlInputRef.current?.focus();
        setPasteHint('Your clipboard is empty.');
        scheduleClearPasteState(3000);
      }
    } catch {
      urlInputRef.current?.focus();
      setPasteHint('Clipboard access is blocked here. Press Ctrl+V or Cmd+V in the box.');
      scheduleClearPasteState(4000);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      onUploadFile(files[0]);
      e.target.value = '';
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isProcessing) setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (!isProcessing && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadFile(e.dataTransfer.files[0]);
    }
  };

  const isFetchingYouTube = isProcessing && activeSourceType === 'youtube';

  return (
    <div className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] border-t-4 border-t-[var(--accent-solid)] rounded-xl p-6 sm:p-8 flex flex-col gap-6 shadow-sm">
      <div className="flex items-center gap-2.5">
        <span className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[var(--accent)] inline-flex items-center justify-center shrink-0">
          <Youtube className="w-4 h-4" />
        </span>
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Source intake</h2>
          <p className="text-xs text-[var(--text-muted)]">
            YouTube lecture URL or local media / document upload
          </p>
        </div>
      </div>

      <form onSubmit={handleYouTubeSubmit} className="space-y-2.5">
        <label
          htmlFor="youtube-url-input"
          className="block text-[13px] font-medium text-[var(--text-secondary)]"
        >
          YouTube Lecture URL
        </label>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <input
              ref={urlInputRef}
              id="youtube-url-input"
              type="text"
              value={youtubeUrl}
              onChange={(e) => {
                setYoutubeUrl(e.target.value);
                if (pasteHint) setPasteHint(null);
              }}
              placeholder="https://www.youtube.com/watch?v=..."
              disabled={isProcessing}
              className="w-full h-11 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg pl-4 pr-11 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] disabled:opacity-50 transition-colors"
            />
            <button
              type="button"
              onClick={handlePasteClipboard}
              disabled={isProcessing}
              title="Paste from clipboard"
              aria-label="Paste from clipboard"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] rounded-md hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-40"
            >
              {pasteSuccess ? (
                <Check className="w-4 h-4 text-[var(--accent)]" />
              ) : (
                <Clipboard className="w-4 h-4" />
              )}
            </button>
          </div>

          <button
            type="submit"
            disabled={!youtubeUrl.trim() || isProcessing}
            className="h-11 px-6 bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-muted)] text-[var(--accent-fg)] font-semibold text-sm rounded-lg transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            {isFetchingYouTube ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Processing</span>
              </>
            ) : (
              <span>Generate notes</span>
            )}
          </button>
        </div>

        {pasteHint && (
          <p className="text-xs text-[var(--amber)]" role="status">
            {pasteHint}
          </p>
        )}
      </form>

      <div className="flex items-center gap-3">
        <div className="flex-1 h-px bg-[var(--border-subtle)]" />
        <span className="text-xs font-medium text-[var(--text-muted)]">
          or upload local media
        </span>
        <div className="flex-1 h-px bg-[var(--border-subtle)]" />
      </div>

      <div>
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={handleFileChange}
          accept="video/*,audio/*,.mp4,.webm,.mov,.mkv,.avi,.mp3,.wav,.m4a,image/*,.pdf,.txt,.md,.markdown,.csv,.json"
        />

        <div
          role="button"
          tabIndex={isProcessing ? -1 : 0}
          aria-disabled={isProcessing}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => !isProcessing && fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !isProcessing) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`group rounded-lg border border-dashed px-6 py-8 text-center flex flex-col items-center justify-center gap-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            isProcessing
              ? 'opacity-50 cursor-not-allowed border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
              : isDragOver
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] cursor-pointer'
              : 'border-[var(--border-strong)] hover:border-[var(--accent)] bg-[var(--bg-subtle)]/55 hover:bg-[var(--bg-subtle)] cursor-pointer'
          }`}
        >
          <span className="w-10 h-10 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] inline-flex items-center justify-center">
            <Upload
              className={`w-4 h-4 transition-colors ${
                isDragOver
                  ? 'text-[var(--accent)]'
                  : 'text-[var(--text-muted)] group-hover:text-[var(--accent)]'
              }`}
            />
          </span>

          <div className="space-y-1">
            <p className="text-sm font-medium text-[var(--text-primary)]">
              Select video (.mp4, .webm, .mov) or audio (.mp3, .wav, .m4a)
            </p>
            <p className="text-xs text-[var(--text-muted)]">
              Drag and drop a media or document file here, or choose from your device
            </p>
          </div>

          <button
            type="button"
            disabled={isProcessing}
            onClick={(e) => {
              e.stopPropagation();
              if (!isProcessing) fileInputRef.current?.click();
            }}
            className="h-9 px-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent-border)] hover:text-[var(--accent)] text-xs font-semibold text-[var(--text-primary)] transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Browse File</span>
          </button>
        </div>
      </div>
    </div>
  );
}