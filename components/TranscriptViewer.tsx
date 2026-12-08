'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import {
  Copy,
  Check,
  Download,
  Search,
  ExternalLink,
  Play,
  AlertCircle,
} from 'lucide-react';

export interface TranscriptItem {
  start: number;
  duration: number;
  timestamp: string;
  text: string;
}

export interface VideoData {
  videoId: string;
  title: string;
  channelTitle: string;
  duration?: string;
  thumbnail: string;
  hasTranscript: boolean;
  transcript: TranscriptItem[];
  fullTranscriptText: string;
  usedYouTubeApi: boolean;
  apiStatus?: string;
  transcriptLanguage?: string;
  transcriptMessage?: string | null;
}

interface TranscriptViewerProps {
  data: VideoData;
}

export function TranscriptViewer({ data }: TranscriptViewerProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [activeTimestamp, setActiveTimestamp] = useState<number | null>(null);

  const filteredTranscript = data.transcript.filter((item) =>
    item.text.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleCopyTranscript = async () => {
    try {
      await navigator.clipboard.writeText(data.fullTranscriptText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleDownloadTranscript = () => {
    const blob = new Blob([data.fullTranscriptText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${data.title.replace(/[^a-zA-Z0-9_-]/g, '_')}_transcript.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleTimestampClick = (startSec: number) => {
    setActiveTimestamp(startSec);
    setIsPlaying(true);
  };

  return (
    <div className="w-full bg-[#0F1219] border border-white/[0.08] rounded-xl overflow-hidden">
      {/* Video Summary Header */}
      <div className="p-6 flex flex-col md:flex-row gap-6 items-start">
        <div className="relative w-full md:w-72 aspect-video bg-black rounded-lg overflow-hidden shrink-0 border border-white/[0.08] group">
          {isPlaying ? (
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${data.videoId}?autoplay=1${
                activeTimestamp !== null ? `&start=${Math.floor(activeTimestamp)}` : ''
              }`}
              title={data.title}
              className="w-full h-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          ) : (
            <>
              <Image
                src={data.thumbnail}
                alt={data.title}
                fill
                className="object-cover"
                referrerPolicy="no-referrer"
              />
              <div className="absolute inset-0 bg-black/35 group-hover:bg-black/20 transition-colors flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => setIsPlaying(true)}
                  className="w-11 h-11 rounded-full bg-[#090B10]/85 hover:bg-cyan-400 text-white hover:text-slate-950 border border-white/20 flex items-center justify-center transition-colors cursor-pointer"
                  aria-label="Play video"
                >
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                </button>
              </div>
              {data.duration && (
                <span className="absolute bottom-2 right-2 px-1.5 py-0.5 bg-black/80 text-slate-100 text-[11px] font-mono tabular-nums rounded">
                  {data.duration}
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex-1 min-w-0 space-y-2.5">
          <h3 className="text-lg font-semibold text-slate-100 leading-snug tracking-tight">
            {data.title}
          </h3>

          {/* Clean unboxed metadata row */}
          <div className="flex items-center flex-wrap gap-x-2.5 gap-y-1 text-xs text-slate-400">
            <span className="text-slate-300 font-medium">{data.channelTitle}</span>
            {data.duration && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{data.duration}</span>
              </>
            )}
            {data.hasTranscript && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{data.transcript.length} lines</span>
              </>
            )}
            {data.transcriptLanguage && data.hasTranscript && (
              <>
                <span aria-hidden="true">·</span>
                <span>{data.transcriptLanguage}</span>
              </>
            )}
            {data.usedYouTubeApi && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-cyan-400">YouTube Data API</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-4 pt-1 text-xs">
            <a
              href={`https://www.youtube.com/watch?v=${data.videoId}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-cyan-400 hover:text-cyan-300 transition-colors"
            >
              <span>Open on YouTube</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>

            {isPlaying && (
              <button
                type="button"
                onClick={() => setIsPlaying(false)}
                className="text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
              >
                Show thumbnail
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Transcript Workspace */}
      <div className="border-t border-white/[0.08] p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h4 className="text-sm font-semibold text-slate-100">Transcript</h4>

          {data.hasTranscript && (
            <div className="flex items-center gap-2">
              <div className="relative flex-1 sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search transcript..."
                  className="w-full h-9 bg-[#090B10] border border-white/[0.1] rounded-lg pl-8 pr-3 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-400/70 transition-colors"
                />
              </div>

              <button
                type="button"
                onClick={handleCopyTranscript}
                className="h-9 px-3 bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] rounded-lg text-xs font-medium text-slate-200 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-cyan-400" />
                    <span className="text-cyan-400">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-slate-400" />
                    <span>Copy</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleDownloadTranscript}
                className="h-9 px-3 bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] rounded-lg text-xs font-medium text-slate-200 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-slate-400" />
                <span>Download</span>
              </button>
            </div>
          )}
        </div>

        {!data.hasTranscript ? (
          <div className="py-10 px-4 text-center flex flex-col items-center justify-center gap-2 bg-[#090B10]/60 rounded-lg border border-white/[0.06]">
            <AlertCircle className="w-5 h-5 text-slate-400" />
            <p className="text-sm font-medium text-slate-200">No transcript available</p>
            <p className="text-xs text-slate-500 max-w-sm">
              Captions or auto-generated transcripts are not available for this video.
            </p>
          </div>
        ) : (
          <div className="max-h-[420px] overflow-y-auto divide-y divide-white/[0.05] border border-white/[0.06] rounded-lg bg-[#090B10]/60">
            {filteredTranscript.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                No matches for &ldquo;{searchQuery}&rdquo;
              </div>
            ) : (
              filteredTranscript.map((segment, index) => {
                const isCurrent =
                  activeTimestamp !== null && Math.abs(activeTimestamp - segment.start) < 2;

                return (
                  <div
                    key={index}
                    className={`flex items-baseline gap-4 px-4 py-2.5 text-sm transition-colors ${
                      isCurrent
                        ? 'bg-cyan-400/[0.07] text-slate-100'
                        : 'hover:bg-white/[0.025] text-slate-300'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleTimestampClick(segment.start)}
                      className="shrink-0 font-mono text-xs tabular-nums text-cyan-400 hover:text-cyan-300 transition-colors cursor-pointer"
                      title="Jump to timestamp"
                    >
                      {segment.timestamp}
                    </button>
                    <span className="flex-1 leading-relaxed break-words">
                      {segment.text}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
