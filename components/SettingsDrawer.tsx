'use client';

import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  Check,
  Copy,
  Trash2,
  Key,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Loader2,
  FileText,
  Type,
  Upload,
  RotateCcw,
  Server,
} from 'lucide-react';
import {
  BUILT_IN_NOTE_FONTS,
  CUSTOM_FONT_ID,
  saveCustomFontFile,
  clearStoredCustomFont,
  resolveNoteFontFamily,
} from '@/lib/custom-fonts';
import {
  DEFAULT_MULTIMODAL_AGENT_MD,
  DEFAULT_REFINEMENT_AGENT_MD,
} from '@/lib/agent-defaults';
import type { UserSettingsData } from '@/lib/firebase';

export interface YouTubeKeyVerificationState {
  status: 'idle' | 'checking' | 'verified' | 'invalid' | 'server_env' | 'missing';
  message: string;
}

interface SettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  apiKey: string;
  onSaveApiKey: (key: string) => void;
  settings: UserSettingsData;
  onSaveSettings: (next: UserSettingsData) => Promise<void>;
  customFontLoaded: boolean;
  onCustomFontLoadedChange: (loaded: boolean) => void;
  isSignedIn: boolean;
}

type SettingsTab = 'api' | 'multimodal-agent' | 'refinement-agent' | 'fonts';

function VerificationBanner({
  tone,
  title,
  message,
  spinning,
}: {
  tone: 'ok' | 'err' | 'checking' | 'neutral';
  title: string;
  message: string;
  spinning?: boolean;
}) {
  const toneClass =
    tone === 'ok'
      ? 'bg-[var(--success-bg)] border-[var(--success-border)] text-[var(--success)]'
      : tone === 'err'
      ? 'bg-[var(--danger-bg)] border-[var(--danger-border)] text-[var(--danger)]'
      : tone === 'checking'
      ? 'bg-[var(--amber-bg)] border-[var(--amber-border)] text-[var(--amber)]'
      : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-secondary)]';

  return (
    <div className={`p-3.5 rounded-lg border text-xs flex items-start gap-2.5 ${toneClass}`}>
      {spinning ? (
        <Loader2 className="w-4 h-4 animate-spin shrink-0 mt-0.5" />
      ) : tone === 'ok' ? (
        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
      ) : (
        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
      )}
      <div className="space-y-0.5 min-w-0">
        <p className="font-semibold">{title}</p>
        <p className="opacity-90 break-words">{message}</p>
      </div>
    </div>
  );
}

const ALLOWED_AGENT_EXTENSIONS = new Set(['.txt', '.md', '.docx', '.pdf', '.html']);

function getAgentFileExtension(filename: string): string {
  const lower = filename.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  return dotIdx >= 0 ? lower.slice(dotIdx) : '';
}

interface UploadedAgentFileMeta {
  name: string;
  extension: string;
  charCount: number;
  mode: 'replace' | 'append';
}

function AgentPromptPanel({
  filename,
  targetLabel,
  description,
  placeholder,
  value,
  onChange,
  onReset,
  onSave,
  saving,
  savedLabel,
  isSignedIn,
}: {
  filename: string;
  targetLabel: string;
  description: string;
  placeholder: string;
  value: string;
  onChange: (next: string) => void;
  onReset: () => void;
  onSave: (overrideText?: string) => void;
  saving: boolean;
  savedLabel: string | null;
  isSignedIn: boolean;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadMode, setUploadMode] = useState<'replace' | 'append'>('replace');
  const [isParsingFile, setIsParsingFile] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [uploadedFiles, setUploadedFiles] = useState<UploadedAgentFileMeta[]>([]);

  const handleProcessAgentFile = async (file: File) => {
    setFileError(null);
    const ext = getAgentFileExtension(file.name);
    if (!ALLOWED_AGENT_EXTENSIONS.has(ext)) {
      setFileError(
        `Invalid file "${file.name}". Inside ${filename}, only .txt, .md, .docx, .pdf, or .html files are allowed.`
      );
      return;
    }

    setIsParsingFile(true);
    try {
      const CHUNK_LIMIT = 2 * 1024 * 1024;
      let res: Response;

      if (file.size > CHUNK_LIMIT) {
        const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_LIMIT));
        const initRes = await fetch('/api/upload/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: file.name,
            fileSize: file.size,
            mimeType: file.type || 'application/octet-stream',
            totalChunks,
          }),
        });
        const initText = await initRes.text().catch(() => '');
        let initData: { success?: boolean; uploadId?: string; error?: string } = {};
        try {
          initData = JSON.parse(initText);
        } catch {
          throw new Error(`Failed to initialize file upload (HTTP ${initRes.status}).`);
        }
        if (!initRes.ok || !initData.success || !initData.uploadId) {
          throw new Error(initData.error || 'Failed to initialize file upload.');
        }

        const uploadId = initData.uploadId;
        for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
          const start = chunkIndex * CHUNK_LIMIT;
          const end = Math.min(file.size, start + CHUNK_LIMIT);
          const chunkBlob = file.slice(start, end);
          const chunkRes = await fetch('/api/upload/chunk', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'x-upload-id': uploadId,
              'x-chunk-index': String(chunkIndex),
              'x-total-chunks': String(totalChunks),
            },
            body: chunkBlob,
          });
          const chunkText = await chunkRes.text().catch(() => '');
          let chunkData: { success?: boolean; error?: string } = {};
          try {
            chunkData = JSON.parse(chunkText);
          } catch {
            throw new Error(`Upload chunk ${chunkIndex + 1}/${totalChunks} failed (HTTP ${chunkRes.status}).`);
          }
          if (!chunkRes.ok || !chunkData.success) {
            throw new Error(chunkData.error || `Failed uploading chunk ${chunkIndex + 1}/${totalChunks}.`);
          }
        }

        res = await fetch('/api/agent-file/parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadId }),
        });
      } else {
        const formData = new FormData();
        formData.append('file', file);

        res = await fetch('/api/agent-file/parse', {
          method: 'POST',
          body: formData,
        });
      }

      const rawText = await res.text().catch(() => '');
      let data: { success?: boolean; content?: string; error?: string } = {};
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(
          res.status === 413
            ? `File "${file.name}" exceeded the server request size limit.`
            : `Could not parse server response for ${file.name} (HTTP ${res.status}).`
        );
      }

      if (!res.ok || !data.success || typeof data.content !== 'string') {
        throw new Error(
          data.error ||
            `Could not read ${file.name}. Only valid .txt, .md, .docx, .pdf, or .html files are supported.`
        );
      }

      const extracted = data.content.trim();
      const nextText =
        uploadMode === 'append' && value.trim()
          ? `${value.trim()}\n\n<!-- Imported from ${file.name} -->\n${extracted}`
          : extracted;

      onChange(nextText);
      setUploadedFiles((prev) =>
        uploadMode === 'replace'
          ? [{ name: file.name, extension: ext, charCount: extracted.length, mode: uploadMode }]
          : [
              ...prev,
              { name: file.name, extension: ext, charCount: extracted.length, mode: uploadMode },
            ]
      );
    } catch (err: unknown) {
      setFileError(err instanceof Error ? err.message : 'Failed to load agent file.');
    } finally {
      setIsParsingFile(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      void handleProcessAgentFile(file);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (isParsingFile || saving) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleProcessAgentFile(file);
    }
  };

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[var(--text-primary)] font-mono">{filename}</h3>
          <button
            type="button"
            disabled={saving || isParsingFile}
            onClick={() => {
              setUploadedFiles([]);
              setFileError(null);
              onReset();
            }}
            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset to default</span>
          </button>
        </div>
        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
          Connected to <span className="text-[var(--accent)] font-medium">{targetLabel}</span>.{' '}
          {description}
        </p>
      </div>

      {/* File Upload Area for agent.md (.txt, .md, .docx, .pdf, .html only) */}
      <div className="p-3.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <p className="text-xs font-semibold text-[var(--text-primary)]">
              Upload file as {filename}
            </p>
            <p className="text-[11px] text-[var(--text-muted)]">
              Allowed formats: <span className="font-mono">.txt, .md, .docx, .pdf, .html</span> only
            </p>
          </div>

          <div
            role="group"
            aria-label="File import mode"
            className="inline-flex items-center p-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px]"
          >
            <button
              type="button"
              onClick={() => setUploadMode('replace')}
              className={`px-2 py-1 rounded font-medium transition-colors cursor-pointer ${
                uploadMode === 'replace'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Replace text
            </button>
            <button
              type="button"
              onClick={() => setUploadMode('append')}
              className={`px-2 py-1 rounded font-medium transition-colors cursor-pointer ${
                uploadMode === 'append'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Append to text
            </button>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          accept=".txt,.md,.docx,.pdf,.html"
          onChange={handleFileInputChange}
        />

        <div
          role="button"
          tabIndex={isParsingFile || saving ? -1 : 0}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!isParsingFile && !saving) setIsDragOver(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setIsDragOver(false);
            }
          }}
          onDrop={handleDrop}
          onClick={() => !isParsingFile && !saving && fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !isParsingFile && !saving) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`rounded-lg border border-dashed px-4 py-3.5 text-center flex flex-col sm:flex-row items-center justify-between gap-2.5 transition-colors ${
            isParsingFile || saving
              ? 'opacity-50 cursor-not-allowed border-[var(--border-subtle)] bg-[var(--bg-surface)]/50'
              : isDragOver
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] cursor-pointer'
              : 'border-[var(--border-strong)] hover:border-[var(--accent)] bg-[var(--bg-surface)] cursor-pointer'
          }`}
        >
          <div className="flex items-center gap-2.5 text-left">
            {isParsingFile ? (
              <Loader2 className="w-4 h-4 text-[var(--accent)] animate-spin shrink-0" />
            ) : (
              <Upload className="w-4 h-4 text-[var(--accent)] shrink-0" />
            )}
            <div>
              <p className="text-xs font-medium text-[var(--text-primary)]">
                {isParsingFile
                  ? 'Extracting instructions from file...'
                  : 'Drop .txt, .md, .docx, .pdf, or .html file here'}
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                Loads into the editor below so you can update both files and text
              </p>
            </div>
          </div>

          <span className="h-8 px-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 shrink-0">
            <Upload className="w-3 h-3" />
            <span>Choose File</span>
          </span>
        </div>

        {uploadedFiles.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {uploadedFiles.map((uf, idx) => (
              <span
                key={`${uf.name}-${idx}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--bg-surface)] border border-[var(--accent-border)] text-[11px] text-[var(--text-primary)]"
              >
                <FileText className="w-3 h-3 text-[var(--accent)] shrink-0" />
                <span className="font-medium truncate max-w-[180px]">{uf.name}</span>
                <span className="font-mono text-[var(--text-muted)]">
                  ({uf.charCount.toLocaleString()} chars)
                </span>
              </span>
            ))}
            <button
              type="button"
              onClick={() => setUploadedFiles([])}
              className="text-[11px] text-[var(--text-muted)] hover:text-[var(--danger)] px-1.5 py-0.5 cursor-pointer"
            >
              Clear list
            </button>
          </div>
        )}

        {fileError && (
          <div
            role="alert"
            className="p-2.5 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] text-xs text-[var(--danger)] flex items-start gap-2"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{fileError}</span>
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <label className="block text-xs font-medium text-[var(--text-secondary)]">
          Edit {filename} text instructions
        </label>
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={15}
          spellCheck={false}
          placeholder={placeholder}
          className="w-full p-3.5 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] leading-relaxed focus:outline-none focus:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] resize-y"
        />
      </div>

      <div className="flex items-center justify-between text-xs text-[var(--text-muted)] font-mono tabular-nums">
        <span>{value.length.toLocaleString()} chars</span>
        <span>{isSignedIn ? 'Syncs to Firebase' : 'Saved locally (sign in to sync)'}</span>
      </div>

      <button
        type="button"
        disabled={saving || isParsingFile}
        onClick={() => onSave()}
        className="w-full h-10 px-4 bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] disabled:opacity-50 text-[var(--accent-fg)] font-semibold text-xs rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
      >
        {savedLabel ? (
          <>
            <Check className="w-3.5 h-3.5" />
            <span>{savedLabel}</span>
          </>
        ) : saving ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Saving</span>
          </>
        ) : (
          <span>Save {filename}</span>
        )}
      </button>
    </section>
  );
}

async function fetchVerificationState(keyToTest: string): Promise<YouTubeKeyVerificationState> {
  try {
    const res = await fetch('/api/youtube/verify-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: keyToTest }),
    });
    const rawText = await res.text().catch(() => '');
    const data = JSON.parse(rawText) as {
      verified?: boolean;
      source?: string;
      message?: string;
    };
    if (data.verified) {
      return {
        status: data.source === 'server_env' ? 'server_env' : 'verified',
        message: data.message || 'Verified with YouTube Data API v3.',
      };
    }
    if (data.source === 'none') {
      return {
        status: 'missing',
        message: data.message || 'No YouTube Data API key configured yet.',
      };
    }
    return {
      status: 'invalid',
      message: data.message || 'API key verification failed.',
    };
  } catch {
    return {
      status: 'invalid',
      message: 'Could not reach verification endpoint.',
    };
  }
}

function SettingsDrawerContent({
  onClose,
  apiKey,
  onSaveApiKey,
  settings,
  onSaveSettings,
  customFontLoaded,
  onCustomFontLoadedChange,
  isSignedIn,
}: Omit<SettingsDrawerProps, 'isOpen'>) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('api');

  const [inputKey, setInputKey] = useState(apiKey);
  const [copiedKey, setCopiedKey] = useState(false);
  const [ytVerifyNonce, setYtVerifyNonce] = useState(0);
  const [verifyState, setVerifyState] = useState<YouTubeKeyVerificationState>({
    status: 'checking',
    message: 'Checking YouTube API key...',
  });

  const [multimodalDraft, setMultimodalDraft] = useState(settings.multimodalAgentMd);
  const [refinementDraft, setRefinementDraft] = useState(settings.refinementAgentMd);
  const [multimodalBaseUrlDraft, setMultimodalBaseUrlDraft] = useState(
    settings.multimodalBaseUrl || ''
  );
  const [multimodalApiKeyDraft, setMultimodalApiKeyDraft] = useState(
    settings.multimodalApiKey || ''
  );
  const [multimodalModelDraft, setMultimodalModelDraft] = useState(
    settings.multimodalModel || ''
  );
  const [multimodalVerifyState, setMultimodalVerifyState] = useState<{
    status: 'idle' | 'checking' | 'verified' | 'invalid';
    message: string;
  }>({
    status: 'idle',
    message: settings.multimodalBaseUrl
      ? `Configured custom endpoint: ${settings.multimodalBaseUrl}`
      : 'Leave blank to use the built-in server Gemini pipeline.',
  });
  const [savingSettings, setSavingSettings] = useState(false);
  const [savedFlag, setSavedFlag] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fontUploadError, setFontUploadError] = useState<string | null>(null);

  const fontFileRef = useRef<HTMLInputElement>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedKeyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      if (copiedKeyTimerRef.current) clearTimeout(copiedKeyTimerRef.current);
    };
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    fetchVerificationState(apiKey).then((result) => {
      if (!cancelled) setVerifyState(result);
    });
    return () => {
      cancelled = true;
    };
  }, [apiKey, ytVerifyNonce]);

  const handlePersistSettings = async (
    patch: Partial<UserSettingsData>,
    label: string,
    confirmationText?: string
  ) => {
    setSavingSettings(true);
    setSaveError(null);
    try {
      await onSaveSettings({ ...settings, ...patch });
      setSavedFlag(label);
      setSavedMessage(confirmationText ?? null);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => {
        setSavedFlag(null);
        setSavedMessage(null);
      }, 2000);
      return true;
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save settings.');
      return false;
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveYouTubeKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = inputKey.trim();
    onSaveApiKey(cleaned);
    const ok = await handlePersistSettings({ youtubeApiKey: cleaned }, 'yt-api');
    if (ok) {
      setVerifyState({ status: 'checking', message: 'Checking YouTube API key...' });
      setYtVerifyNonce((n) => n + 1);
    }
  };

  const handleRemoveYouTubeKey = async () => {
    setInputKey('');
    onSaveApiKey('');
    setVerifyState({ status: 'checking', message: 'Checking YouTube API key...' });
    await handlePersistSettings({ youtubeApiKey: '' }, 'yt-api');
  };

  const handleCopySavedKey = async () => {
    if (!apiKey) return;
    try {
      await navigator.clipboard.writeText(apiKey);
      setCopiedKey(true);
      if (copiedKeyTimerRef.current) clearTimeout(copiedKeyTimerRef.current);
      copiedKeyTimerRef.current = setTimeout(() => setCopiedKey(false), 1500);
    } catch {
      setSaveError('Clipboard access is blocked here.');
    }
  };

  const handleSaveAndVerifyCustomMultimodal = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedBaseUrl = multimodalBaseUrlDraft.trim();
    const cleanedApiKey = multimodalApiKeyDraft.trim();
    const cleanedModel = multimodalModelDraft.trim();

    const savedOk = await handlePersistSettings(
      {
        multimodalBaseUrl: cleanedBaseUrl,
        multimodalApiKey: cleanedApiKey,
        multimodalModel: cleanedModel,
      },
      'custom-multimodal'
    );
    if (!savedOk) return;

    if (!cleanedBaseUrl) {
      setMultimodalVerifyState({
        status: 'idle',
        message: 'Custom endpoint cleared. Using built-in server Gemini pipeline.',
      });
      return;
    }

    setMultimodalVerifyState({
      status: 'checking',
      message: 'Verifying custom multimodal endpoint...',
    });

    try {
      const res = await fetch('/api/multimodal/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: cleanedBaseUrl,
          apiKey: cleanedApiKey,
          model: cleanedModel,
        }),
      });
      const rawText = await res.text().catch(() => '');
      const data = JSON.parse(rawText) as { verified?: boolean; message?: string };
      if (res.ok && data.verified) {
        setMultimodalVerifyState({
          status: 'verified',
          message: data.message || 'Custom multimodal endpoint verified.',
        });
      } else {
        setMultimodalVerifyState({
          status: 'invalid',
          message: data.message || 'Failed to verify custom multimodal endpoint.',
        });
      }
    } catch {
      setMultimodalVerifyState({
        status: 'invalid',
        message: 'Could not reach custom multimodal verification route.',
      });
    }
  };

  const handleResetAgent = async (kind: 'multimodal' | 'refinement') => {
    if (kind === 'multimodal') {
      setMultimodalDraft(DEFAULT_MULTIMODAL_AGENT_MD);
      await handlePersistSettings(
        { multimodalAgentMd: DEFAULT_MULTIMODAL_AGENT_MD },
        'multimodal',
        'Restored default and saved'
      );
      return;
    }
    setRefinementDraft(DEFAULT_REFINEMENT_AGENT_MD);
    await handlePersistSettings(
      { refinementAgentMd: DEFAULT_REFINEMENT_AGENT_MD },
      'refinement',
      'Restored default and saved'
    );
  };

  const handleSelectBuiltInFont = async (fontId: string) => {
    await handlePersistSettings({ selectedFontId: fontId }, 'font');
  };

  const handleCustomFontUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFontUploadError(null);
    try {
      const fontName = await saveCustomFontFile(file);
      onCustomFontLoadedChange(true);
      await handlePersistSettings(
        {
          selectedFontId: CUSTOM_FONT_ID,
          customFontName: fontName,
        },
        'font'
      );
    } catch (err: unknown) {
      setFontUploadError(
        err instanceof Error ? err.message : 'Invalid font file. Upload .ttf, .otf, .woff, or .woff2.'
      );
    }
  };

  const handleClearCustomFont = async () => {
    setFontUploadError(null);
    try {
      await clearStoredCustomFont();
      onCustomFontLoadedChange(false);
      await handlePersistSettings(
        {
          selectedFontId: 'kalam',
          customFontName: '',
        },
        'font'
      );
    } catch (err: unknown) {
      setFontUploadError(err instanceof Error ? err.message : 'Could not remove custom font.');
    }
  };

  const activePreviewFont = resolveNoteFontFamily(settings.selectedFontId, customFontLoaded);

  const ytBannerTone =
    verifyState.status === 'verified' || verifyState.status === 'server_env'
      ? 'ok'
      : verifyState.status === 'invalid'
      ? 'err'
      : verifyState.status === 'checking'
      ? 'checking'
      : 'neutral';

  const ytBannerTitle =
    verifyState.status === 'verified'
      ? 'YouTube Data API key approved'
      : verifyState.status === 'server_env'
      ? 'Server YouTube Data API active'
      : verifyState.status === 'checking'
      ? 'Checking YouTube API key...'
      : verifyState.status === 'invalid'
      ? 'Verification failed'
      : 'Not configured';

  return (
    <motion.aside
      initial={{ x: '100%' }}
      animate={{ x: 0 }}
      exit={{ x: '100%' }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      className="relative z-10 w-full max-w-lg h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] flex flex-col overflow-hidden shadow-2xl"
    >
      <div className="px-6 py-4 bg-[var(--bg-header)] text-[var(--text-header)] border-b border-[var(--border-header)] flex items-center justify-between shrink-0">
        <h2 className="font-display text-base font-semibold tracking-tight">Settings</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close settings"
          className="p-1.5 text-[var(--text-header-muted)] hover:text-[var(--text-header)] rounded-lg hover:bg-[var(--bg-header-hover)] transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="px-6 pt-4 pb-3 border-b border-[var(--border-subtle)] shrink-0">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg">
          {(
            [
              { id: 'api', label: 'APIs', icon: Key },
              { id: 'multimodal-agent', label: 'Batch Agent', icon: FileText },
              { id: 'refinement-agent', label: 'Refine Agent', icon: FileText },
              { id: 'fonts', label: 'Fonts', icon: Type },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`h-8 px-2 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-8">
        {saveError && (
          <div
            role="alert"
            className="p-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] text-xs text-[var(--danger)] flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{saveError}</span>
          </div>
        )}

        {activeTab === 'api' && (
          <>
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Server className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Gemini 4 Hydrogen (High Thinking)
                  </h3>
                </div>
                <span className="text-[11px] font-mono text-[var(--accent)]">
                  ThinkingLevel.HIGH
                </span>
              </div>

              <VerificationBanner
                tone="ok"
                title="Direct Hydrogen High-Thinking Pipeline Active"
                message="All 8-frame multimodal batches (0.95 WebP, ≥40% visual difference) and final note refinement passes are sent directly to gemini-4-hydrogen with HIGH thinking enabled."
              />
            </section>

            <section className="pt-6 border-t border-[var(--border-subtle)] space-y-5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  YouTube Data API v3
                </h3>
                <a
                  href="https://console.cloud.google.com/apis/library/youtube.googleapis.com"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-[var(--accent)] hover:text-[var(--accent-hover)] transition-colors"
                >
                  <span>Google Cloud</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              <VerificationBanner
                tone={ytBannerTone}
                title={ytBannerTitle}
                message={verifyState.message}
                spinning={verifyState.status === 'checking'}
              />

              <div className="space-y-2">
                <span className="block text-xs font-medium text-[var(--text-secondary)]">
                  Saved key
                </span>
                {apiKey ? (
                  <div className="flex items-center justify-between gap-2 px-3 py-2.5 bg-[var(--bg-subtle)] border border-[var(--accent-border)] rounded-lg">
                    <code className="text-xs font-mono text-[var(--accent)] break-all select-all flex-1">
                      {apiKey}
                    </code>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={handleCopySavedKey}
                        title="Copy saved key"
                        aria-label="Copy saved key"
                        className="p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] rounded-md hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        {copiedKey ? (
                          <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={handleRemoveYouTubeKey}
                        title="Remove saved key"
                        aria-label="Remove saved key"
                        className="p-1.5 text-[var(--text-muted)] hover:text-[var(--danger)] rounded-md hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="px-3 py-2.5 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg text-xs text-[var(--text-muted)]">
                    No browser YouTube Data API key saved.
                  </div>
                )}
              </div>

              <form onSubmit={handleSaveYouTubeKey} className="space-y-3">
                <div>
                  <label
                    htmlFor="settings-youtube-api-key"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                  >
                    Enter YouTube Data API key
                  </label>
                  <input
                    id="settings-youtube-api-key"
                    type="text"
                    value={inputKey}
                    onChange={(e) => setInputKey(e.target.value)}
                    placeholder="AIzaSy..."
                    spellCheck={false}
                    autoComplete="off"
                    className="w-full h-10 px-3 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] transition-colors"
                  />
                </div>

                <button
                  type="submit"
                  disabled={verifyState.status === 'checking' || savingSettings}
                  className="w-full h-10 px-4 bg-[var(--accent-solid)] hover:bg-[var(--accent-solid-hover)] disabled:opacity-50 text-[var(--accent-fg)] font-semibold text-xs rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {verifyState.status === 'checking' || savingSettings ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Verifying</span>
                    </>
                  ) : savedFlag === 'yt-api' ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Saved to {isSignedIn ? 'Firebase' : 'browser'}</span>
                    </>
                  ) : (
                    <span>Save and verify YouTube key</span>
                  )}
                </button>
              </form>
            </section>

            <section className="pt-6 border-t border-[var(--border-subtle)] space-y-4">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  Custom Multimodal Endpoint (Optional)
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  Optionally route 8-frame multimodal batch calls through an OpenAI-compatible vision endpoint or custom Gemini proxy.
                </p>
              </div>

              <VerificationBanner
                tone={
                  multimodalVerifyState.status === 'verified'
                    ? 'ok'
                    : multimodalVerifyState.status === 'invalid'
                    ? 'err'
                    : multimodalVerifyState.status === 'checking'
                    ? 'checking'
                    : 'neutral'
                }
                title={
                  multimodalVerifyState.status === 'verified'
                    ? 'Custom multimodal endpoint verified'
                    : multimodalVerifyState.status === 'invalid'
                    ? 'Custom endpoint verification failed'
                    : multimodalVerifyState.status === 'checking'
                    ? 'Checking custom endpoint...'
                    : settings.multimodalBaseUrl
                    ? 'Custom endpoint configured'
                    : 'Using default server Gemini pipeline'
                }
                message={multimodalVerifyState.message}
                spinning={multimodalVerifyState.status === 'checking'}
              />

              <form onSubmit={handleSaveAndVerifyCustomMultimodal} className="space-y-3">
                <div>
                  <label
                    htmlFor="settings-multimodal-base-url"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                  >
                    Endpoint Base URL
                  </label>
                  <input
                    id="settings-multimodal-base-url"
                    type="text"
                    value={multimodalBaseUrlDraft}
                    onChange={(e) => setMultimodalBaseUrlDraft(e.target.value)}
                    placeholder="https://api.openai.com/v1/chat/completions"
                    spellCheck={false}
                    autoComplete="off"
                    className="w-full h-10 px-3 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] transition-colors"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="settings-multimodal-model"
                      className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                    >
                      Model Name
                    </label>
                    <input
                      id="settings-multimodal-model"
                      type="text"
                      value={multimodalModelDraft}
                      onChange={(e) => setMultimodalModelDraft(e.target.value)}
                      placeholder="gpt-4o-mini / gemini-2.5-flash"
                      spellCheck={false}
                      autoComplete="off"
                      className="w-full h-10 px-3 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] transition-colors"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="settings-multimodal-api-key"
                      className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                    >
                      Bearer / API Key (Optional)
                    </label>
                    <input
                      id="settings-multimodal-api-key"
                      type="password"
                      value={multimodalApiKeyDraft}
                      onChange={(e) => setMultimodalApiKeyDraft(e.target.value)}
                      placeholder="sk-..."
                      spellCheck={false}
                      autoComplete="off"
                      className="w-full h-10 px-3 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-lg text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-[var(--bg-surface)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] transition-colors"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={multimodalVerifyState.status === 'checking' || savingSettings}
                  className="w-full h-10 px-4 bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] disabled:opacity-50 text-[var(--text-primary)] font-semibold text-xs rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {multimodalVerifyState.status === 'checking' || savingSettings ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Verifying endpoint</span>
                    </>
                  ) : savedFlag === 'custom-multimodal' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Saved custom endpoint</span>
                    </>
                  ) : (
                    <span>Save and verify custom endpoint</span>
                  )}
                </button>
              </form>
            </section>
          </>
        )}

        {activeTab === 'multimodal-agent' && (
          <AgentPromptPanel
            filename="multimodal-agent.md"
            targetLabel="Gemini 4 Hydrogen (High Thinking · Batch Stage)"
            description="Sent with every 8-frame and 2-minute transcript batch call. Upload a .txt, .md, .docx, .pdf, or .html file or edit the text directly."
            placeholder="Write your multimodal batch instructions here..."
            value={multimodalDraft}
            onChange={setMultimodalDraft}
            onReset={() => void handleResetAgent('multimodal')}
            onSave={(overrideText) =>
              void handlePersistSettings(
                { multimodalAgentMd: overrideText ?? multimodalDraft },
                'multimodal',
                'Saved multimodal-agent.md'
              )
            }
            saving={savingSettings}
            savedLabel={
              savedFlag === 'multimodal' ? savedMessage || 'Saved multimodal-agent.md' : null
            }
            isSignedIn={isSignedIn}
          />
        )}

        {activeTab === 'refinement-agent' && (
          <AgentPromptPanel
            filename="refinement-agent.md"
            targetLabel="Gemini 4 Hydrogen (High Thinking · Final Refinement Stage)"
            description="Sent with all combined batch outputs to build the final printable notes. Upload a .txt, .md, .docx, .pdf, or .html file or edit the text directly."
            placeholder="Write your final note refinement instructions here..."
            value={refinementDraft}
            onChange={setRefinementDraft}
            onReset={() => void handleResetAgent('refinement')}
            onSave={(overrideText) =>
              void handlePersistSettings(
                { refinementAgentMd: overrideText ?? refinementDraft },
                'refinement',
                'Saved refinement-agent.md'
              )
            }
            saving={savingSettings}
            savedLabel={
              savedFlag === 'refinement' ? savedMessage || 'Saved refinement-agent.md' : null
            }
            isSignedIn={isSignedIn}
          />
        )}

        {activeTab === 'fonts' && (
          <section className="space-y-5">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Note and PDF font
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Choose a font or upload your own (.ttf, .otf, .woff, .woff2). Applies to note viewing and PDF printing.
              </p>
            </div>

            <div
              className="p-4 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-primary)] space-y-1"
              style={{ fontFamily: activePreviewFont }}
            >
              <p className="text-base font-semibold">Lecture Study Notes Preview</p>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                Every 8 frames and 2 minutes of aligned transcript are synthesized into clear, printable handwriting notes.
              </p>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-medium text-[var(--text-secondary)]">
                Select font
              </span>
              <div className="space-y-1.5">
                {BUILT_IN_NOTE_FONTS.map((font) => {
                  const selected = settings.selectedFontId === font.id;
                  return (
                    <button
                      key={font.id}
                      type="button"
                      onClick={() => handleSelectBuiltInFont(font.id)}
                      className={`w-full px-3.5 py-2.5 rounded-lg border text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--accent-border)] text-[var(--text-primary)]'
                      }`}
                    >
                      <span className="text-sm truncate" style={{ fontFamily: font.cssFamily }}>
                        {font.label}
                      </span>
                      {selected && <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />}
                    </button>
                  );
                })}

                {customFontLoaded && settings.customFontName && (
                  <div
                    className={`w-full px-3.5 py-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                      settings.selectedFontId === CUSTOM_FONT_ID
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectBuiltInFont(CUSTOM_FONT_ID)}
                      className="flex-1 text-left text-sm truncate cursor-pointer"
                      style={{
                        fontFamily: resolveNoteFontFamily(CUSTOM_FONT_ID, true),
                      }}
                    >
                      {settings.customFontName} (Uploaded)
                    </button>
                    <button
                      type="button"
                      onClick={handleClearCustomFont}
                      title="Remove uploaded font"
                      aria-label="Remove uploaded font"
                      className="p-1 text-[var(--text-muted)] hover:text-[var(--danger)] transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <input
                ref={fontFileRef}
                type="file"
                className="hidden"
                accept=".ttf,.otf,.woff,.woff2"
                onChange={handleCustomFontUpload}
              />
              <button
                type="button"
                onClick={() => fontFileRef.current?.click()}
                className="w-full h-10 px-4 rounded-lg border border-dashed border-[var(--border-strong)] hover:border-[var(--accent)] bg-[var(--bg-subtle)] text-xs font-medium text-[var(--text-primary)] hover:text-[var(--accent)] transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>Upload custom font (.ttf, .otf, .woff, .woff2)</span>
              </button>
              {fontUploadError && <p className="text-xs text-[var(--danger)]">{fontUploadError}</p>}
              {savedFlag === 'font' && <p className="text-xs text-[var(--accent)]">Font updated.</p>}
            </div>
          </section>
        )}
      </div>
    </motion.aside>
  );
}

export function SettingsDrawer(props: SettingsDrawerProps) {
  const { isOpen, onClose, ...rest } = props;
  const syncKey = `${rest.isSignedIn ? 'auth' : 'local'}:${rest.apiKey}:${
    rest.settings.multimodalBaseUrl
  }:${rest.settings.multimodalModel}:${rest.settings.multimodalAgentMd.length}:${
    rest.settings.refinementAgentMd.length
  }`;

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex justify-end no-print">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-[var(--backdrop-bg)] backdrop-blur-xs"
            aria-hidden="true"
          />
          <SettingsDrawerContent key={syncKey} onClose={onClose} {...rest} />
        </div>
      )}
    </AnimatePresence>
  );
}