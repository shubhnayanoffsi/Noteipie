'use client';

import React, { useState, useRef, useEffect } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowLeft,
  Printer,
  Trash2,
  Copy,
  Check,
  ExternalLink,
  BookOpen,
  LogIn,
  Search,
  X,
  AlertCircle,
} from 'lucide-react';
import type { StudyNoteRecord } from '@/lib/firebase';

interface NotesLibraryProps {
  notes: StudyNoteRecord[];
  selectedNoteId: string | null;
  onSelectNote: (noteId: string | null) => void;
  onDeleteNote: (noteId: string) => Promise<void>;
  noteFontFamily: string;
  isSignedIn: boolean;
  authReady?: boolean;
  isLoadingNotes: boolean;
  onSignIn: () => Promise<void>;
}

function formatShortDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

function DeleteConfirmControls({
  noteId,
  noteTitle,
  isConfirming,
  isDeleting,
  compact,
  onAskConfirm,
  onCancel,
  onConfirm,
}: {
  noteId: string;
  noteTitle: string;
  isConfirming: boolean;
  isDeleting: boolean;
  compact?: boolean;
  onAskConfirm: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (isConfirming) {
    return (
      <div className="inline-flex items-center gap-1.5">
        <button
          type="button"
          disabled={isDeleting}
          onClick={onConfirm}
          className={`${compact ? 'h-8 px-2.5' : 'h-9 px-3'} rounded-lg bg-[var(--danger)] text-white font-semibold text-xs cursor-pointer disabled:opacity-50`}
        >
          {isDeleting ? 'Deleting...' : compact ? 'Delete' : 'Confirm delete'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className={`${compact ? 'h-8 px-2' : 'h-9 px-2.5'} rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer`}
        >
          Cancel
        </button>
      </div>
    );
  }

  if (compact) {
    return (
      <button
        type="button"
        onClick={onAskConfirm}
        aria-label={`Delete ${noteTitle}`}
        title="Delete note"
        className="h-8 w-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--danger-border)] text-[var(--text-muted)] hover:text-[var(--danger)] inline-flex items-center justify-center transition-colors cursor-pointer"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onAskConfirm}
      className="h-9 px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--danger-border)] hover:text-[var(--danger)] text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
    >
      <Trash2 className="w-3.5 h-3.5" />
      <span>Delete</span>
    </button>
  );
}

export function NotesLibrary({
  notes,
  selectedNoteId,
  onSelectNote,
  onDeleteNote,
  noteFontFamily,
  isSignedIn,
  authReady = true,
  isLoadingNotes,
  onSignIn,
}: NotesLibraryProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const selectedNote = notes.find((n) => n.id === selectedNoteId) ?? null;

  const filteredNotes = notes.filter((n) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return n.title.toLowerCase().includes(q) || n.channelTitle.toLowerCase().includes(q);
  });

  const handleConfirmDelete = async (noteId: string) => {
    setDeletingId(noteId);
    setActionError(null);
    try {
      await onDeleteNote(noteId);
      if (selectedNoteId === noteId) {
        onSelectNote(null);
      }
      setConfirmDeleteId(null);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete note.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleCopyMarkdown = async (content: string) => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    try {
      await navigator.clipboard.writeText(content);
      setCopyStatus('copied');
      copyTimerRef.current = setTimeout(() => setCopyStatus('idle'), 1600);
    } catch {
      setCopyStatus('failed');
      copyTimerRef.current = setTimeout(() => setCopyStatus('idle'), 2600);
    }
  };

  const handlePrintPdf = () => {
    window.print();
  };

  if (selectedNote) {
    return (
      <div className="space-y-5">
        <div className="no-print max-w-[74ch] mx-auto flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setConfirmDeleteId(null);
              setActionError(null);
              onSelectNote(null);
            }}
            className="h-9 px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Library</span>
          </button>

          <div className="flex items-center flex-wrap gap-2">
            <button
              type="button"
              onClick={() => handleCopyMarkdown(selectedNote.contentMarkdown)}
              className="h-9 px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copyStatus === 'copied' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span className="text-[var(--accent)]">Copied</span>
                </>
              ) : copyStatus === 'failed' ? (
                <>
                  <AlertCircle className="w-3.5 h-3.5 text-[var(--danger)]" />
                  <span className="text-[var(--danger)]">Clipboard blocked</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handlePrintPdf}
              className="h-9 px-4 rounded-lg bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-[var(--accent-fg)] font-semibold text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print / Save PDF</span>
            </button>

            <DeleteConfirmControls
              noteId={selectedNote.id}
              noteTitle={selectedNote.title}
              isConfirming={confirmDeleteId === selectedNote.id}
              isDeleting={deletingId === selectedNote.id}
              onAskConfirm={() => setConfirmDeleteId(selectedNote.id)}
              onCancel={() => setConfirmDeleteId(null)}
              onConfirm={() => void handleConfirmDelete(selectedNote.id)}
            />
          </div>
        </div>

        {actionError && (
          <div
            role="alert"
            className="no-print max-w-[74ch] mx-auto p-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] text-xs text-[var(--danger)] flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{actionError}</span>
          </div>
        )}

        <article
          className="printable-note-sheet max-w-[74ch] mx-auto w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-7 sm:p-12 text-[var(--text-primary)]"
          style={{ fontFamily: noteFontFamily }}
        >
          <header className="pb-6 mb-7 border-b border-[var(--border-subtle)] space-y-2.5">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-snug">
              {selectedNote.title}
            </h1>
            <div className="note-print-meta flex items-center flex-wrap gap-x-2.5 gap-y-1 text-xs text-[var(--text-secondary)] font-sans">
              {selectedNote.channelTitle && <span>{selectedNote.channelTitle}</span>}
              {selectedNote.durationFormatted && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{selectedNote.durationFormatted}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{formatShortDate(selectedNote.createdAtIso)}</span>
              {selectedNote.batchCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {selectedNote.batchCount} batches ({selectedNote.totalFrames} frames)
                  </span>
                </>
              )}
              {selectedNote.videoUrl && (
                <>
                  <span aria-hidden="true" className="no-print">
                    ·
                  </span>
                  <a
                    href={selectedNote.videoUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="no-print inline-flex items-center gap-1 text-[var(--accent)] hover:text-[var(--accent-hover)]"
                  >
                    <span>Source</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </>
              )}
            </div>
          </header>

          <div className="note-prose text-base sm:text-[17px] leading-relaxed">
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={{
                table: ({ children, ...props }) => (
                  <div className="note-table-wrap">
                    <table {...props}>{children}</table>
                  </div>
                ),
              }}
            >
              {selectedNote.contentMarkdown}
            </Markdown>
          </div>
        </article>
      </div>
    );
  }

  return (
    <div className="w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h1 className="text-base font-semibold text-[var(--text-primary)]">Notes Library</h1>
          <span className="text-xs font-mono tabular-nums text-[var(--text-muted)]">
            {notes.length}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {notes.length > 0 && (
            <div className="relative flex-1 sm:w-64">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                aria-label="Search notes"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search notes..."
                className="w-full h-9 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg pl-8 pr-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-[var(--bg-surface)] focus:border-[var(--accent)] transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] rounded cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {authReady && !isSignedIn && (
            <button
              type="button"
              onClick={onSignIn}
              className="h-9 px-3.5 rounded-lg bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] text-[var(--accent-fg)] font-semibold text-xs inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign in to sync</span>
            </button>
          )}
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="p-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] text-xs text-[var(--danger)] flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{actionError}</span>
        </div>
      )}

      {isLoadingNotes ? (
        <div className="py-12 text-center text-xs text-[var(--text-muted)]">Loading notes...</div>
      ) : filteredNotes.length === 0 ? (
        <div className="py-12 px-4 text-center border border-dashed border-[var(--border-subtle)] rounded-lg bg-[var(--bg-subtle)]/50 space-y-2">
          <BookOpen className="w-5 h-5 text-[var(--text-muted)] mx-auto" />
          <p className="text-sm font-medium text-[var(--text-primary)]">
            {notes.length === 0 ? 'No saved notes yet' : 'No matching notes'}
          </p>
          <p className="text-xs text-[var(--text-secondary)]">
            {notes.length === 0
              ? 'Process a YouTube video in Workspace to generate printable study notes here.'
              : `No notes match "${searchQuery}".`}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
          {filteredNotes.map((note) => (
            <li
              key={note.id}
              className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 group"
            >
              <button
                type="button"
                onClick={() => {
                  setActionError(null);
                  onSelectNote(note.id);
                }}
                className="flex-1 min-w-0 text-left space-y-1 cursor-pointer"
              >
                <p className="text-sm font-medium text-[var(--text-primary)] group-hover:text-[var(--accent)] transition-colors truncate">
                  {note.title}
                </p>
                <div className="flex items-center flex-wrap gap-x-2 text-xs text-[var(--text-muted)]">
                  {note.channelTitle && <span>{note.channelTitle}</span>}
                  {note.durationFormatted && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{note.durationFormatted}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{formatShortDate(note.createdAtIso)}</span>
                </div>
              </button>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setActionError(null);
                    onSelectNote(note.id);
                  }}
                  className="h-8 px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent-border)] text-xs font-medium text-[var(--text-primary)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                >
                  Open
                </button>

                <DeleteConfirmControls
                  noteId={note.id}
                  noteTitle={note.title}
                  isConfirming={confirmDeleteId === note.id}
                  isDeleting={deletingId === note.id}
                  compact
                  onAskConfirm={() => setConfirmDeleteId(note.id)}
                  onCancel={() => setConfirmDeleteId(null)}
                  onConfirm={() => void handleConfirmDelete(note.id)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}