'use client';

import React, { useState, useRef, useEffect, useSyncExternalStore } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { Menu, LogIn, LogOut, Sun, Moon, BookOpen } from 'lucide-react';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { IngestionWindow } from '@/components/IngestionWindow';
import { ProcessingPipeline, PipelineStep } from '@/components/ProcessingPipeline';
import { SettingsDrawer } from '@/components/SettingsDrawer';
import { NotesLibrary } from '@/components/NotesLibrary';
import { FramesGallery, type KeptFrameItem } from '@/components/FramesGallery';
import {
  FileViewer,
  type UploadedFileData,
  type CapturedPreviewFrame,
} from '@/components/FileViewer';
import {
  auth,
  testConnection,
  signInWithGoogle,
  signOutUser,
  loadUserSettings,
  saveUserSettings,
  listUserNotes,
  saveUserNote,
  deleteUserNote,
  DEFAULT_USER_SETTINGS,
  type UserSettingsData,
  type StudyNoteRecord,
} from '@/lib/firebase';
import { loadStoredCustomFont, resolveNoteFontFamily } from '@/lib/custom-fonts';

interface RemoteJobState {
  jobId: string;
  videoId: string;
  status:
    | 'queued'
    | 'validating'
    | 'fetching_metadata'
    | 'extracting_frames'
    | 'processing_batches'
    | 'refining_notes'
    | 'cleaning_temp'
    | 'completed'
    | 'error';
  progressPercent: number;
  totalFrames: number;
  extractedFrames: number;
  keptFrames?: number;
  deletedFrames?: number;
  keptFramesList?: KeptFrameItem[];
  totalBatches: number;
  completedBatches: number;
  tempCleaned: boolean;
  error: string | null;
  metadata: {
    title: string;
    channelTitle: string;
    durationFormatted: string;
    hasTranscript: boolean;
    transcriptCount: number;
  } | null;
  finalNote: {
    title: string;
    videoId: string;
    videoUrl: string;
    channelTitle: string;
    durationFormatted: string;
    contentMarkdown: string;
    batchCount: number;
    totalFrames: number;
    createdAtIso: string;
  } | null;
}

const INITIAL_YOUTUBE_STEPS: PipelineStep[] = [
  { id: 'step-1', title: 'Validate URL', status: 'idle' },
  { id: 'step-2', title: 'Fetch transcript & video frames', status: 'idle' },
  { id: 'step-3', title: 'Filter unique frames', status: 'idle' },
  { id: 'step-4', title: 'Process multimodal batches', status: 'idle' },
  { id: 'step-5', title: 'Refine final notes', status: 'idle' },
  { id: 'step-6', title: 'Save to Library & clean temp files', status: 'idle' },
];

const INITIAL_LOCAL_VIDEO_STEPS: PipelineStep[] = [
  { id: 'step-1', title: 'Upload & validate media', status: 'idle' },
  { id: 'step-2', title: 'Transcribe audio track', status: 'idle' },
  { id: 'step-3', title: 'Extract & filter 15s frames', status: 'idle' },
  { id: 'step-4', title: 'Process multimodal batches', status: 'idle' },
  { id: 'step-5', title: 'Refine final notes', status: 'idle' },
  { id: 'step-6', title: 'Save to Library & clean temp files', status: 'idle' },
];

const INITIAL_FILE_STEPS: PipelineStep[] = [
  { id: 'step-1', title: 'Validate file', status: 'idle' },
  { id: 'step-2', title: 'Read content', status: 'idle' },
  { id: 'step-3', title: 'Synthesize study notes', status: 'idle' },
  { id: 'step-4', title: 'Save to Library', status: 'idle' },
];

const UPLOAD_CHUNK_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB slices to stay safely below proxy body limits for 2-4 GB+ files

const LOCAL_SETTINGS_KEY = 'mediapipeline_local_settings_v1';
const THEME_STORAGE_KEY = 'mediapipeline_ui_theme_v2';

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

async function parseJsonResponse<T = Record<string, unknown>>(
  res: Response,
  fallbackError: string
): Promise<T> {
  const rawText = await res.text().catch(() => '');
  const trimmed = rawText.trim();
  if (trimmed) {
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      // Response was HTML (e.g., <!doctype html>) or non-JSON
    }
  }
  const statusMsg =
    res.status === 413
      ? 'Upload chunk exceeded proxy request limit (HTTP 413).'
      : `${fallbackError}${res.status ? ` (HTTP ${res.status})` : ''}`;
  return {
    success: false,
    error: statusMsg,
  } as unknown as T;
}

async function uploadFileInChunks(params: {
  file: File;
  mimeType: string;
  signal: AbortSignal;
  isCurrentRun: () => boolean;
  onChunkUploaded?: (uploadedBytes: number, chunkIndex: number, totalChunks: number) => void;
}): Promise<string> {
  const totalChunks = Math.max(1, Math.ceil(params.file.size / UPLOAD_CHUNK_SIZE_BYTES));

  const initRes = await fetch('/api/upload/init', {
    method: 'POST',
    signal: params.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: params.file.name,
      fileSize: params.file.size,
      mimeType: params.mimeType,
      totalChunks,
    }),
  });
  const initData = await parseJsonResponse<{
    success?: boolean;
    uploadId?: string;
    error?: string;
  }>(initRes, 'Failed to initialize upload session.');

  if (!initRes.ok || !initData.success || !initData.uploadId) {
    throw new Error(initData.error || 'Failed to initialize upload session.');
  }

  const uploadId = initData.uploadId;

  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
    if (!params.isCurrentRun()) return uploadId;
    const start = chunkIndex * UPLOAD_CHUNK_SIZE_BYTES;
    const end = Math.min(params.file.size, start + UPLOAD_CHUNK_SIZE_BYTES);
    const chunkBlob = params.file.slice(start, end);

    let chunkOk = false;
    let lastChunkErr = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const chunkRes = await fetch('/api/upload/chunk', {
          method: 'POST',
          signal: params.signal,
          headers: {
            'Content-Type': 'application/octet-stream',
            'x-upload-id': uploadId,
            'x-chunk-index': String(chunkIndex),
            'x-total-chunks': String(totalChunks),
          },
          body: chunkBlob,
        });
        const chunkData = await parseJsonResponse<{
          success?: boolean;
          error?: string;
        }>(chunkRes, `Failed uploading chunk ${chunkIndex + 1} of ${totalChunks}.`);

        if (chunkRes.ok && chunkData.success) {
          chunkOk = true;
          break;
        }
        lastChunkErr =
          chunkData.error || `Failed uploading chunk ${chunkIndex + 1} of ${totalChunks}.`;
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        lastChunkErr =
          err instanceof Error
            ? err.message
            : `Failed uploading chunk ${chunkIndex + 1} of ${totalChunks}.`;
      }

      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }

    if (!chunkOk) {
      throw new Error(lastChunkErr);
    }

    params.onChunkUploaded?.(end, chunkIndex, totalChunks);
  }

  return uploadId;
}

function subscribeApiKey(callback: () => void) {
  window.addEventListener('storage', callback);
  window.addEventListener('youtube-api-key-updated', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('youtube-api-key-updated', callback);
  };
}

function getApiKeySnapshot() {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem('youtube_data_api_key') || '';
  } catch {
    return '';
  }
}

function getServerApiKeySnapshot() {
  return '';
}

function subscribeTheme(callback: () => void) {
  window.addEventListener('storage', callback);
  window.addEventListener('mediapipeline-theme-updated', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('mediapipeline-theme-updated', callback);
  };
}

function getThemeSnapshot(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function getServerThemeSnapshot(): 'light' | 'dark' {
  return 'light';
}

function readLocalSettings(): UserSettingsData {
  if (typeof window === 'undefined') return { ...DEFAULT_USER_SETTINGS };
  try {
    const raw = localStorage.getItem(LOCAL_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_USER_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<UserSettingsData>;
    return {
      multimodalAgentMd:
        typeof parsed.multimodalAgentMd === 'string'
          ? parsed.multimodalAgentMd
          : DEFAULT_USER_SETTINGS.multimodalAgentMd,
      refinementAgentMd:
        typeof parsed.refinementAgentMd === 'string'
          ? parsed.refinementAgentMd
          : DEFAULT_USER_SETTINGS.refinementAgentMd,
      selectedFontId:
        typeof parsed.selectedFontId === 'string' && parsed.selectedFontId
          ? parsed.selectedFontId
          : DEFAULT_USER_SETTINGS.selectedFontId,
      customFontName: typeof parsed.customFontName === 'string' ? parsed.customFontName : '',
      youtubeApiKey:
        typeof parsed.youtubeApiKey === 'string'
          ? parsed.youtubeApiKey
          : localStorage.getItem('youtube_data_api_key') || '',
      multimodalBaseUrl:
        typeof parsed.multimodalBaseUrl === 'string' ? parsed.multimodalBaseUrl : '',
      multimodalApiKey:
        typeof parsed.multimodalApiKey === 'string' ? parsed.multimodalApiKey : '',
      multimodalModel:
        typeof parsed.multimodalModel === 'string' ? parsed.multimodalModel : '',
    };
  } catch {
    return { ...DEFAULT_USER_SETTINGS };
  }
}

function mapJobToSteps(job: RemoteJobState, isLocalVideo = false): PipelineStep[] {
  const isErr = job.status === 'error';
  const meta = job.metadata;
  const hasUrlValid =
    Boolean(job.videoId) ||
    Boolean(meta) ||
    !['queued', 'validating', 'error'].includes(job.status);

  const framesDone =
    (job.totalFrames > 0 || job.tempCleaned) &&
    (job.extractedFrames >= job.totalFrames || job.tempCleaned) &&
    ['processing_batches', 'refining_notes', 'cleaning_temp', 'completed'].includes(job.status);

  const batchesDone =
    job.totalBatches > 0 &&
    job.completedBatches >= job.totalBatches &&
    (['refining_notes', 'cleaning_temp', 'completed'].includes(job.status) ||
      Boolean(job.finalNote));

  const refineDone = Boolean(job.finalNote) || ['cleaning_temp', 'completed'].includes(job.status);

  const s1Failed = isErr && !hasUrlValid;
  const s2Failed = isErr && hasUrlValid && !meta;
  const s3Failed = isErr && Boolean(meta) && job.totalBatches === 0 && !framesDone;
  const s4Failed = isErr && job.totalBatches > 0 && !batchesDone;
  const s5Failed = isErr && batchesDone && !job.finalNote;
  const s6Failed = isErr && Boolean(job.finalNote);

  return [
    {
      id: 'step-1',
      title: isLocalVideo ? 'Upload & validate media' : 'Validate URL',
      status: s1Failed
        ? 'failed'
        : hasUrlValid
        ? 'completed'
        : job.status === 'queued' || job.status === 'validating'
        ? 'in_progress'
        : 'idle',
      detail: job.videoId
        ? isLocalVideo
          ? `Uploaded: ${job.videoId}`
          : `ID: ${job.videoId}`
        : undefined,
    },
    {
      id: 'step-2',
      title: isLocalVideo ? 'Transcribe audio track' : 'Fetch transcript & video frames',
      status: s2Failed
        ? 'failed'
        : meta
        ? 'completed'
        : job.status === 'fetching_metadata'
        ? 'in_progress'
        : 'idle',
      detail: meta
        ? `${meta.title} · ${
            meta.hasTranscript
              ? `${meta.transcriptCount} cues`
              : isLocalVideo
              ? 'No speech cues detected'
              : 'No transcript available'
          }`
        : undefined,
    },
    {
      id: 'step-3',
      title: isLocalVideo ? 'Extract & filter 15s frames' : 'Filter unique frames',
      status: s3Failed
        ? 'failed'
        : framesDone || (isErr && job.totalBatches > 0)
        ? 'completed'
        : job.status === 'extracting_frames'
        ? 'in_progress'
        : 'idle',
      detail:
        job.totalFrames > 0
          ? typeof job.keptFrames === 'number' && typeof job.deletedFrames === 'number'
            ? `${job.extractedFrames}/${job.totalFrames} scanned · ${job.keptFrames} kept · ${job.deletedFrames} deleted`
            : `${job.extractedFrames} / ${job.totalFrames} frames`
          : undefined,
    },
    {
      id: 'step-4',
      title: 'Process multimodal batches',
      status: s4Failed
        ? 'failed'
        : batchesDone
        ? 'completed'
        : job.status === 'processing_batches'
        ? 'in_progress'
        : 'idle',
      detail:
        job.totalBatches > 0 ? `Batch ${job.completedBatches} / ${job.totalBatches}` : undefined,
    },
    {
      id: 'step-5',
      title: 'Refine final notes',
      status: s5Failed
        ? 'failed'
        : refineDone
        ? 'completed'
        : job.status === 'refining_notes'
        ? 'in_progress'
        : 'idle',
      detail: job.finalNote ? 'Notes ready' : undefined,
    },
    {
      id: 'step-6',
      title: 'Save to Library & clean temp files',
      status: s6Failed
        ? 'failed'
        : job.status === 'completed'
        ? 'completed'
        : job.status === 'cleaning_temp'
        ? 'in_progress'
        : 'idle',
      detail: job.tempCleaned ? 'Temp disk files cleaned · Kept frames ready in Frames tab' : undefined,
    },
  ];
}

function MediaPipelineApp() {
  const apiKey = useSyncExternalStore(subscribeApiKey, getApiKeySnapshot, getServerApiKeySnapshot);
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getServerThemeSnapshot);

  const [activeView, setActiveView] = useState<'workspace' | 'library' | 'frames'>('workspace');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [settings, setSettings] = useState<UserSettingsData>(() => readLocalSettings());
  const [customFontLoaded, setCustomFontLoaded] = useState(false);

  const [notes, setNotes] = useState<StudyNoteRecord[]>([]);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [latestCompletedNoteId, setLatestCompletedNoteId] = useState<string | null>(null);

  const [keptFramesList, setKeptFramesList] = useState<KeptFrameItem[]>([]);
  const [totalScannedFrames, setTotalScannedFrames] = useState(0);
  const [deletedFramesCount, setDeletedFramesCount] = useState(0);
  const [isExtractingFrames, setIsExtractingFrames] = useState(false);

  const [activeSourceType, setActiveSourceType] = useState<'youtube' | 'file' | null>(null);
  const [activeSourceName, setActiveSourceName] = useState('');
  const [uploadedFileData, setUploadedFileData] = useState<UploadedFileData | null>(null);
  const [pipelineSteps, setPipelineSteps] = useState<PipelineStep[]>(INITIAL_YOUTUBE_STEPS);
  const [overallStatus, setOverallStatus] = useState<'idle' | 'processing' | 'completed' | 'error'>(
    'idle'
  );
  const [progressOverride, setProgressOverride] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const activeRunIdRef = useRef(0);
  const activeAuthReqRef = useRef(0);
  const userRef = useRef<User | null>(null);

  const revokePreviewUrl = () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  };

  const clearActiveRun = () => {
    activeRunIdRef.current += 1;
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  };

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.dataset.theme = 'dark';
    } else {
      delete document.documentElement.dataset.theme;
    }
  }, [theme]);

  useEffect(() => {
    void testConnection();
    loadStoredCustomFont().then((name) => {
      if (name) setCustomFontLoaded(true);
    });
    return () => {
      clearActiveRun();
      revokePreviewUrl();
    };
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      const reqId = ++activeAuthReqRef.current;
      userRef.current = nextUser;
      setUser(nextUser);
      setAuthReady(true);
      setAuthError(null);

      if (!nextUser) {
        setIsLoadingNotes(false);
        return;
      }

      setIsLoadingNotes(true);
      Promise.all([loadUserSettings(nextUser.uid), listUserNotes(nextUser.uid)])
        .then(([cloudSettings, cloudNotes]) => {
          if (reqId !== activeAuthReqRef.current || userRef.current?.uid !== nextUser.uid) {
            return;
          }
          setSettings(cloudSettings);
          try {
            localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(cloudSettings));
            if (cloudSettings.youtubeApiKey) {
              localStorage.setItem('youtube_data_api_key', cloudSettings.youtubeApiKey);
              window.dispatchEvent(new Event('youtube-api-key-updated'));
            }
          } catch {
            // Storage quota unavailable
          }
          setNotes((prevLocal) => {
            const existingIds = new Set(cloudNotes.map((n) => n.id));
            const unsynced = prevLocal.filter(
              (n) => n.ownerUid === 'local' && !existingIds.has(n.id)
            );
            return [...unsynced, ...cloudNotes];
          });
        })
        .catch((err: unknown) => {
          if (reqId !== activeAuthReqRef.current) return;
          setAuthError(err instanceof Error ? err.message : 'Failed to load Firebase data.');
        })
        .finally(() => {
          if (reqId === activeAuthReqRef.current) {
            setIsLoadingNotes(false);
          }
        });
    });

    return () => unsubscribe();
  }, []);

  const handleToggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
      window.dispatchEvent(new Event('mediapipeline-theme-updated'));
    } catch {
      // Storage unavailable
    }
  };

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in cancelled or failed.');
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    try {
      await signOutUser();
      setNotes([]);
      setSelectedNoteId(null);
      setLatestCompletedNoteId(null);
      setSettings(readLocalSettings());
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Failed to sign out.');
    }
  };

  const handleSaveApiKey = (newKey: string) => {
    if (typeof window === 'undefined') return;
    try {
      if (newKey) {
        localStorage.setItem('youtube_data_api_key', newKey);
      } else {
        localStorage.removeItem('youtube_data_api_key');
      }
      window.dispatchEvent(new Event('youtube-api-key-updated'));
    } catch {
      // Storage unavailable
    }
  };

  const handleSaveSettings = async (nextSettings: UserSettingsData) => {
    setSettings(nextSettings);
    try {
      localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(nextSettings));
    } catch {
      // Storage unavailable
    }
    if (nextSettings.youtubeApiKey !== apiKey) {
      handleSaveApiKey(nextSettings.youtubeApiKey);
    }
    if (userRef.current) {
      await saveUserSettings(userRef.current.uid, nextSettings);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    const target = notes.find((n) => n.id === noteId);
    if (userRef.current && target && target.ownerUid !== 'local') {
      await deleteUserNote(userRef.current.uid, noteId);
    }
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
    if (selectedNoteId === noteId) {
      setSelectedNoteId(null);
    }
    if (latestCompletedNoteId === noteId) {
      setLatestCompletedNoteId(null);
    }
  };

  const handleProcessYouTube = async (url: string) => {
    clearActiveRun();
    revokePreviewUrl();
    setUploadedFileData(null);
    const runId = activeRunIdRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setActiveSourceType('youtube');
    setActiveSourceName(url);
    setOverallStatus('processing');
    setProgressOverride(4);
    setErrorMessage(null);
    setLatestCompletedNoteId(null);
    setKeptFramesList([]);
    setTotalScannedFrames(0);
    setDeletedFramesCount(0);
    setIsExtractingFrames(false);

    setPipelineSteps(
      INITIAL_YOUTUBE_STEPS.map((s, i) => ({
        ...s,
        status: i === 0 ? 'in_progress' : 'idle',
        detail: undefined,
      }))
    );

    try {
      const response = await fetch('/api/youtube', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { 'x-youtube-api-key': apiKey } : {}),
        },
        body: JSON.stringify({
          url,
          apiKey,
          multimodalAgentMd: settings.multimodalAgentMd,
          refinementAgentMd: settings.refinementAgentMd,
          multimodalBaseUrl: settings.multimodalBaseUrl,
          multimodalApiKey: settings.multimodalApiKey,
          multimodalModel: settings.multimodalModel,
        }),
      });

      const data = await parseJsonResponse<{
        success?: boolean;
        jobId?: string;
        job?: RemoteJobState;
        error?: string;
      }>(response, 'Failed to start YouTube note pipeline.');
      if (runId !== activeRunIdRef.current) return;

      if (!response.ok || !data.success || !data.jobId) {
        throw new Error(data.error || 'Failed to start YouTube note pipeline.');
      }

      const jobId: string = data.jobId;
      if (data.job) {
        setPipelineSteps(mapJobToSteps(data.job));
        setProgressOverride(data.job.progressPercent ?? 6);
      }

      let finalized = false;
      const pollOnce = async () => {
        if (finalized || runId !== activeRunIdRef.current) return;
        try {
          const res = await fetch(`/api/youtube/jobs/${encodeURIComponent(jobId)}`, {
            cache: 'no-store',
            signal: controller.signal,
          });
          if (!res.ok || runId !== activeRunIdRef.current) return;
          const payload = await parseJsonResponse<{ job?: RemoteJobState }>(
            res,
            'Failed to poll YouTube job status.'
          );
          const job: RemoteJobState | undefined = payload?.job;
          if (!job || finalized || runId !== activeRunIdRef.current) return;

          setPipelineSteps(mapJobToSteps(job, false));
          setProgressOverride(job.progressPercent);
          if (job.metadata?.title) {
            setActiveSourceName(job.metadata.title);
          }

          if (job.status === 'completed' && job.finalNote) {
            finalized = true;
            if (pollTimerRef.current) {
              clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }

            // Preserve kept frames upon 100% completion so users can inspect & download them in the Frames tab
            setIsExtractingFrames(false);
            setTotalScannedFrames(job.extractedFrames || 0);
            setDeletedFramesCount(job.deletedFrames || 0);
            if (Array.isArray(job.keptFramesList)) {
              setKeptFramesList(job.keptFramesList);
            }

            const localFallback: StudyNoteRecord = {
              id: `note_${job.jobId}`,
              ownerUid: 'local',
              ...job.finalNote,
            };

            let savedRecord: StudyNoteRecord = localFallback;
            if (userRef.current) {
              try {
                savedRecord = await saveUserNote(userRef.current.uid, {
                  id: `note_${job.jobId}`,
                  ...job.finalNote,
                });
              } catch (saveErr: unknown) {
                if (runId !== activeRunIdRef.current) return;
                setAuthError(
                  saveErr instanceof Error
                    ? `Notes saved locally because cloud sync failed: ${saveErr.message}`
                    : 'Notes saved locally because cloud sync failed.'
                );
              }
            }

            if (runId !== activeRunIdRef.current) return;
            setNotes((prev) => [savedRecord, ...prev.filter((n) => n.id !== savedRecord.id)]);
            setLatestCompletedNoteId(savedRecord.id);
            setOverallStatus('completed');
            setProgressOverride(100);
          } else if (job.status === 'error') {
            finalized = true;
            if (pollTimerRef.current) {
              clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setKeptFramesList([]);
            setTotalScannedFrames(0);
            setDeletedFramesCount(0);
            setIsExtractingFrames(false);
            setOverallStatus('error');
            setErrorMessage(job.error || 'Note generation failed.');
          } else {
            // While FFmpeg filter & pipeline are running (before 100%), show all kept frames inside Kept Frames
            setIsExtractingFrames(job.status === 'extracting_frames');
            setTotalScannedFrames(job.extractedFrames || 0);
            setDeletedFramesCount(job.deletedFrames || 0);
            if (Array.isArray(job.keptFramesList)) {
              setKeptFramesList(job.keptFramesList);
            }
          }
        } catch {
          // Keep polling on transient network or abort errors
        }
      };

      void pollOnce();
      pollTimerRef.current = setInterval(() => {
        void pollOnce();
      }, 600);
    } catch (err: unknown) {
      if (runId !== activeRunIdRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;

      clearActiveRun();
      const message = err instanceof Error ? err.message : 'Processing failed.';
      setPipelineSteps((prev) =>
        prev.map((step) => (step.status === 'in_progress' ? { ...step, status: 'failed' } : step))
      );
      setOverallStatus('error');
      setErrorMessage(message);
    }
  };

  const handleUploadFile = async (file: File) => {
    clearActiveRun();
    revokePreviewUrl();
    const runId = activeRunIdRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setActiveSourceType('file');
    setActiveSourceName(file.name);
    setUploadedFileData(null);
    setOverallStatus('processing');
    setProgressOverride(2);
    setErrorMessage(null);
    setLatestCompletedNoteId(null);
    setKeptFramesList([]);
    setTotalScannedFrames(0);
    setDeletedFramesCount(0);
    setIsExtractingFrames(false);

    const sizeFormatted = formatFileSize(file.size);
    const lowerName = file.name.toLowerCase();
    const isVideo =
      file.type.startsWith('video/') ||
      lowerName.endsWith('.mp4') ||
      lowerName.endsWith('.webm') ||
      lowerName.endsWith('.mov') ||
      lowerName.endsWith('.mkv') ||
      lowerName.endsWith('.avi');
    const isAudio =
      file.type.startsWith('audio/') ||
      lowerName.endsWith('.mp3') ||
      lowerName.endsWith('.wav') ||
      lowerName.endsWith('.m4a');
    const isText =
      file.type.startsWith('text/') ||
      lowerName.endsWith('.txt') ||
      lowerName.endsWith('.md') ||
      lowerName.endsWith('.markdown') ||
      lowerName.endsWith('.json') ||
      lowerName.endsWith('.csv');

    // If user uploads a video or audio lecture, run the full Chunked Upload (supports 2-4 GB+) +
    // Faster-Whisper transcription + Automated 15s FFmpeg frame filter + Multimodal Batch + Refine Notes pipeline
    if (isVideo || isAudio) {
      const previewUrl = URL.createObjectURL(file);
      previewUrlRef.current = previewUrl;

      setUploadedFileData({
        file,
        name: file.name,
        size: sizeFormatted,
        type: file.type || (isVideo ? 'video/mp4' : 'audio/mpeg'),
        previewUrl,
      });

      const initialVideoSteps: PipelineStep[] = INITIAL_LOCAL_VIDEO_STEPS.map((s, idx) => ({
        ...s,
        status: idx === 0 ? 'in_progress' : 'idle',
        detail: idx === 0 ? `Preparing chunked stream (${sizeFormatted})...` : undefined,
      }));
      setPipelineSteps(initialVideoSteps);

      try {
        const uploadId = await uploadFileInChunks({
          file,
          mimeType: file.type || (isVideo ? 'video/mp4' : 'audio/mpeg'),
          signal: controller.signal,
          isCurrentRun: () => runId === activeRunIdRef.current,
          onChunkUploaded: (uploadedBytes, chunkIndex, totalChunks) => {
            if (runId !== activeRunIdRef.current) return;
            const uploadFraction = file.size > 0 ? uploadedBytes / file.size : 1;
            const stepProgress = 2 + Math.round(uploadFraction * 8);
            setProgressOverride(stepProgress);
            setPipelineSteps((prev) =>
              prev.map((step, i) =>
                i === 0
                  ? {
                      ...step,
                      status: 'in_progress',
                      detail: `Streaming ${formatFileSize(uploadedBytes)} / ${sizeFormatted} (chunk ${
                        chunkIndex + 1
                      }/${totalChunks})`,
                    }
                  : step
              )
            );
          },
        });
        if (runId !== activeRunIdRef.current) return;

        const startRes = await fetch('/api/upload/start', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uploadId,
            multimodalAgentMd: settings.multimodalAgentMd,
            refinementAgentMd: settings.refinementAgentMd,
            multimodalBaseUrl: settings.multimodalBaseUrl,
            multimodalApiKey: settings.multimodalApiKey,
            multimodalModel: settings.multimodalModel,
          }),
        });
        const startData = await parseJsonResponse<{
          success?: boolean;
          jobId?: string;
          job?: RemoteJobState;
          error?: string;
        }>(startRes, 'Failed to start Faster-Whisper video pipeline.');
        if (runId !== activeRunIdRef.current) return;
        if (!startRes.ok || !startData.success || !startData.jobId) {
          throw new Error(startData.error || 'Failed to start Faster-Whisper video pipeline.');
        }

        const jobId: string = startData.jobId;
        if (startData.job) {
          setPipelineSteps(mapJobToSteps(startData.job, true));
          setProgressOverride(startData.job.progressPercent ?? 12);
        }

        let finalized = false;
        const pollLocalJobOnce = async () => {
          if (finalized || runId !== activeRunIdRef.current) return;
          try {
            const res = await fetch(`/api/youtube/jobs/${encodeURIComponent(jobId)}`, {
              cache: 'no-store',
              signal: controller.signal,
            });
            if (!res.ok || runId !== activeRunIdRef.current) return;
            const payload = await parseJsonResponse<{ job?: RemoteJobState }>(
              res,
              'Failed to poll video job status.'
            );
            const job: RemoteJobState | undefined = payload?.job;
            if (!job || finalized || runId !== activeRunIdRef.current) return;

            setPipelineSteps(mapJobToSteps(job, true));
            setProgressOverride(job.progressPercent);
            if (job.metadata?.durationFormatted) {
              setUploadedFileData((prev) =>
                prev
                  ? {
                      ...prev,
                      durationFormatted: job.metadata?.durationFormatted || prev.durationFormatted,
                    }
                  : prev
              );
            }

            if (job.status === 'completed' && job.finalNote) {
              finalized = true;
              if (pollTimerRef.current) {
                clearInterval(pollTimerRef.current);
                pollTimerRef.current = null;
              }

              // Preserve kept frames upon 100% completion so users can view/download them in the Frames tab
              setIsExtractingFrames(false);
              setTotalScannedFrames(job.extractedFrames || 0);
              setDeletedFramesCount(job.deletedFrames || 0);
              if (Array.isArray(job.keptFramesList)) {
                setKeptFramesList(job.keptFramesList);
              }

              const localFallback: StudyNoteRecord = {
                id: `note_${job.jobId}`,
                ownerUid: 'local',
                ...job.finalNote,
              };

              let savedRecord: StudyNoteRecord = localFallback;
              if (userRef.current) {
                try {
                  savedRecord = await saveUserNote(userRef.current.uid, {
                    id: `note_${job.jobId}`,
                    ...job.finalNote,
                  });
                } catch (saveErr: unknown) {
                  if (runId !== activeRunIdRef.current) return;
                  setAuthError(
                    saveErr instanceof Error
                      ? `Notes saved locally because cloud sync failed: ${saveErr.message}`
                      : 'Notes saved locally because cloud sync failed.'
                  );
                }
              }

              if (runId !== activeRunIdRef.current) return;
              setNotes((prev) => [savedRecord, ...prev.filter((n) => n.id !== savedRecord.id)]);
              setLatestCompletedNoteId(savedRecord.id);
              setOverallStatus('completed');
              setProgressOverride(100);
            } else if (job.status === 'error') {
              finalized = true;
              if (pollTimerRef.current) {
                clearInterval(pollTimerRef.current);
                pollTimerRef.current = null;
              }
              setKeptFramesList([]);
              setTotalScannedFrames(0);
              setDeletedFramesCount(0);
              setIsExtractingFrames(false);
              setOverallStatus('error');
              setErrorMessage(job.error || 'Local video processing failed.');
            } else {
              // While FFmpeg filter & pipeline are active (before 100%), display kept frames in Kept Frames tab
              setIsExtractingFrames(job.status === 'extracting_frames');
              setTotalScannedFrames(job.extractedFrames || 0);
              setDeletedFramesCount(job.deletedFrames || 0);
              if (Array.isArray(job.keptFramesList)) {
                setKeptFramesList(job.keptFramesList);
              }
            }
          } catch {
            // Keep polling on transient network errors
          }
        };

        void pollLocalJobOnce();
        pollTimerRef.current = setInterval(() => {
          void pollLocalJobOnce();
        }, 450);
      } catch (err: unknown) {
        if (runId !== activeRunIdRef.current) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;

        clearActiveRun();
        const message = err instanceof Error ? err.message : 'Video upload failed.';
        setPipelineSteps((prev) =>
          prev.map((step) => (step.status === 'in_progress' ? { ...step, status: 'failed' } : step))
        );
        setOverallStatus('error');
        setErrorMessage(message);
      }
      return;
    }

    // Non-video/audio files (documents/images)
    const steps: PipelineStep[] = INITIAL_FILE_STEPS.map((s) => ({
      ...s,
      status: 'idle',
      detail: undefined,
    }));
    steps[0].status = 'in_progress';
    setPipelineSteps([...steps]);

    try {
      steps[0].status = 'completed';
      steps[0].detail = `${sizeFormatted} · ${file.type || 'file'}`;
      steps[1].status = 'in_progress';
      setPipelineSteps([...steps]);
      setProgressOverride(40);

      const previewUrl = URL.createObjectURL(file);
      previewUrlRef.current = previewUrl;

      let textContent: string | undefined;
      let lineCount: number | undefined;
      let wordCount: number | undefined;
      let durationFormatted: string | undefined;
      let dimensions: string | undefined;
      let capturedFrames: CapturedPreviewFrame[] | undefined;

      if (isText) {
        textContent = await file.text();
        if (runId !== activeRunIdRef.current) return;
        lineCount = textContent.split(/\r\n|\r|\n/).length;
        wordCount = textContent.trim().split(/\s+/).filter(Boolean).length;
      }

      steps[1].status = 'completed';
      steps[1].detail = isText ? `${lineCount ?? 0} lines read` : 'Binary buffer ready';
      steps[2].status = 'in_progress';
      setPipelineSteps([...steps]);
      setProgressOverride(70);

      const structureDetail = isText
        ? `${lineCount ?? 0} lines · ${wordCount ?? 0} words`
        : file.type || 'Loaded';

      steps[2].status = 'in_progress';
      steps[2].detail = `Generating study notes (${structureDetail})...`;
      setPipelineSteps([...steps]);

      setUploadedFileData({
        file,
        name: file.name,
        size: sizeFormatted,
        type: file.type || 'file',
        previewUrl,
        textContent,
        lineCount,
        wordCount,
        durationFormatted,
        dimensions,
        capturedFrames,
      });

      let docRes: Response;
      if (file.size > UPLOAD_CHUNK_SIZE_BYTES) {
        const uploadId = await uploadFileInChunks({
          file,
          mimeType: file.type || 'application/octet-stream',
          signal: controller.signal,
          isCurrentRun: () => runId === activeRunIdRef.current,
          onChunkUploaded: (uploadedBytes, chunkIndex, totalChunks) => {
            if (runId !== activeRunIdRef.current) return;
            steps[2].detail = `Uploading ${formatFileSize(uploadedBytes)} / ${sizeFormatted} (chunk ${
              chunkIndex + 1
            }/${totalChunks})...`;
            setPipelineSteps([...steps]);
          },
        });
        if (runId !== activeRunIdRef.current) return;

        steps[2].detail = `Synthesizing study notes (${structureDetail})...`;
        setPipelineSteps([...steps]);

        docRes = await fetch('/api/notes/document', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uploadId,
            refinementAgentMd: settings.refinementAgentMd,
          }),
        });
      } else {
        const docFormData = new FormData();
        docFormData.append('file', file);
        docFormData.append('refinementAgentMd', settings.refinementAgentMd);

        docRes = await fetch('/api/notes/document', {
          method: 'POST',
          signal: controller.signal,
          body: docFormData,
        });
      }

      const docData = await parseJsonResponse<{
        success?: boolean;
        finalNote?: RemoteJobState['finalNote'];
        error?: string;
      }>(docRes, 'Failed to generate notes from uploaded file.');
      if (runId !== activeRunIdRef.current) return;
      if (!docRes.ok || !docData.success || !docData.finalNote) {
        throw new Error(docData.error || 'Failed to generate notes from uploaded file.');
      }

      steps[2].status = 'completed';
      steps[2].detail = 'Study notes synthesized';
      steps[3].status = 'in_progress';
      steps[3].detail = 'Saving to Library...';
      setPipelineSteps([...steps]);
      setProgressOverride(92);

      const docNoteId = `note_${docData.finalNote.videoId}`;
      const localFallback: StudyNoteRecord = {
        id: docNoteId,
        ownerUid: 'local',
        ...docData.finalNote,
      };

      let savedRecord: StudyNoteRecord = localFallback;
      if (userRef.current) {
        try {
          savedRecord = await saveUserNote(userRef.current.uid, {
            id: docNoteId,
            ...docData.finalNote,
          });
        } catch (saveErr: unknown) {
          if (runId !== activeRunIdRef.current) return;
          setAuthError(
            saveErr instanceof Error
              ? `Notes saved locally because cloud sync failed: ${saveErr.message}`
              : 'Notes saved locally because cloud sync failed.'
          );
        }
      }

      if (runId !== activeRunIdRef.current) return;
      steps[3].status = 'completed';
      steps[3].detail = 'Saved to Library';
      setPipelineSteps([...steps]);

      setNotes((prev) => [savedRecord, ...prev.filter((n) => n.id !== savedRecord.id)]);
      setLatestCompletedNoteId(savedRecord.id);
      setProgressOverride(100);
      setOverallStatus('completed');
    } catch (err: unknown) {
      if (runId !== activeRunIdRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const message = err instanceof Error ? err.message : 'File upload failed.';
      steps.forEach((s) => {
        if (s.status === 'in_progress') s.status = 'failed';
      });
      setPipelineSteps([...steps]);
      setOverallStatus('error');
      setErrorMessage(message);
    }
  };

  const handleResetPipeline = () => {
    clearActiveRun();
    revokePreviewUrl();
    setUploadedFileData(null);
    setActiveSourceType(null);
    setActiveSourceName('');
    setPipelineSteps(
      INITIAL_YOUTUBE_STEPS.map((s) => ({ ...s, status: 'idle', detail: undefined }))
    );
    setOverallStatus('idle');
    setProgressOverride(null);
    setErrorMessage(null);
    setLatestCompletedNoteId(null);
    setKeptFramesList([]);
    setTotalScannedFrames(0);
    setDeletedFramesCount(0);
    setIsExtractingFrames(false);
  };

  const noteFontFamily = resolveNoteFontFamily(settings.selectedFontId, customFontLoaded);

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      <header className="no-print bg-[var(--bg-header)] text-[var(--text-header)] border-b border-[var(--border-header)]">
        <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-4 sm:gap-7 min-w-0">
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="w-8 h-8 rounded-lg bg-[var(--bg-header-subtle)] border border-[var(--border-header)] text-[var(--amber)] inline-flex items-center justify-center">
                <BookOpen className="w-4 h-4" />
              </span>
              <span className="font-display text-base font-semibold tracking-tight text-[var(--text-header)]">
                MediaPipeline
              </span>
            </div>

            <nav
              aria-label="Primary views"
              className="inline-flex items-center p-1 bg-[var(--bg-header-subtle)] border border-[var(--border-header)] rounded-lg"
            >
              <button
                type="button"
                onClick={() => setActiveView('workspace')}
                className={`h-8 px-3.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  activeView === 'workspace'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-header-muted)] hover:text-[var(--text-header)]'
                }`}
              >
                Workspace
              </button>
              <button
                type="button"
                onClick={() => setActiveView('library')}
                className={`h-8 px-3.5 rounded-md text-xs font-semibold whitespace-nowrap inline-flex items-center gap-2 transition-colors cursor-pointer ${
                  activeView === 'library'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-header-muted)] hover:text-[var(--text-header)]'
                }`}
              >
                <span>Library</span>
                <span
                  className={`font-mono text-[11px] tabular-nums px-1.5 py-0.5 rounded ${
                    activeView === 'library'
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-white/10 text-[var(--amber)]'
                  }`}
                >
                  {notes.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveView('frames')}
                className={`h-8 px-3.5 rounded-md text-xs font-semibold whitespace-nowrap inline-flex items-center gap-2 transition-colors cursor-pointer ${
                  activeView === 'frames'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-header-muted)] hover:text-[var(--text-header)]'
                }`}
              >
                <span>Frames</span>
                <span
                  className={`font-mono text-[11px] tabular-nums px-1.5 py-0.5 rounded ${
                    activeView === 'frames'
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'bg-white/10 text-[var(--amber)]'
                  }`}
                >
                  {keptFramesList.length}
                </span>
              </button>
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleToggleTheme}
              aria-label={
                theme === 'dark' ? 'Switch to daylight light theme' : 'Switch to nocturne dark theme'
              }
              title={
                theme === 'dark' ? 'Switch to daylight light theme' : 'Switch to nocturne dark theme'
              }
              className="h-9 px-2.5 sm:px-3 rounded-lg border border-[var(--border-header)] bg-[var(--bg-header-subtle)] hover:bg-[var(--bg-header-hover)] text-xs font-medium text-[var(--text-header)] transition-colors inline-flex items-center gap-1.5 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--amber)]"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-[var(--amber)]" />
                  <span className="hidden sm:inline">Day</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-[var(--amber)]" />
                  <span className="hidden sm:inline">Night</span>
                </>
              )}
            </button>

            {authReady &&
              (user ? (
                <button
                  type="button"
                  onClick={handleSignOut}
                  title={`Signed in as ${user.email || 'Google User'}, click to sign out`}
                  className="h-9 px-3 rounded-lg border border-[var(--border-header)] bg-[var(--bg-header-subtle)] hover:bg-[var(--bg-header-hover)] text-xs font-medium text-[var(--text-header)] inline-flex items-center gap-2 whitespace-nowrap transition-colors cursor-pointer"
                >
                  <span className="max-w-[130px] truncate hidden sm:inline">
                    {user.displayName || user.email}
                  </span>
                  <LogOut className="w-3.5 h-3.5 text-[var(--text-header-muted)]" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="h-9 px-3 rounded-lg border border-[var(--border-header)] bg-[var(--bg-header-subtle)] hover:bg-[var(--bg-header-hover)] text-xs font-medium text-[var(--text-header)] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5 text-[var(--amber)]" />
                  <span>Sign in</span>
                </button>
              ))}

            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              aria-label="Open settings"
              title="Settings"
              className="w-9 h-9 rounded-lg border border-[var(--border-header)] bg-[var(--bg-header-subtle)] hover:bg-[var(--bg-header-hover)] text-[var(--text-header)] transition-colors inline-flex items-center justify-center shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--amber)]"
            >
              <Menu className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
        {authError && (
          <div className="no-print mb-6 px-4 py-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] text-xs text-[var(--danger)]">
            {authError}
          </div>
        )}

        {activeView === 'workspace' ? (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-4 border-b border-[var(--border-subtle)]">
              <div className="space-y-1">
                <h1 className="font-display text-2xl sm:text-[28px] font-semibold tracking-tight text-[var(--text-primary)]">
                  Turn lectures into study notes
                </h1>
                <p className="text-sm text-[var(--text-secondary)]">
                  Paste a YouTube lecture URL or upload a local lecture video or document to generate structured, printable study notes.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <section id="ingestion" className="lg:col-span-7 space-y-6">
                <IngestionWindow
                  onProcessYouTube={handleProcessYouTube}
                  onUploadFile={handleUploadFile}
                  isProcessing={overallStatus === 'processing'}
                  activeSourceType={activeSourceType}
                />

                {uploadedFileData && <FileViewer data={uploadedFileData} />}
              </section>

              <section id="pipeline" className="lg:col-span-5">
                <ProcessingPipeline
                  steps={pipelineSteps}
                  overallStatus={overallStatus}
                  progressOverride={progressOverride}
                  sourceName={activeSourceName}
                  errorMessage={errorMessage}
                  onReset={handleResetPipeline}
                  completedActionLabel={
                    latestCompletedNoteId ? 'Open notes in Library' : undefined
                  }
                  onCompletedAction={
                    latestCompletedNoteId
                      ? () => {
                          setSelectedNoteId(latestCompletedNoteId);
                          setActiveView('library');
                        }
                      : undefined
                  }
                />
              </section>
            </div>
          </div>
        ) : activeView === 'library' ? (
          <NotesLibrary
            notes={notes}
            selectedNoteId={selectedNoteId}
            onSelectNote={setSelectedNoteId}
            onDeleteNote={handleDeleteNote}
            noteFontFamily={noteFontFamily}
            isSignedIn={!!user}
            authReady={authReady}
            isLoadingNotes={isLoadingNotes}
            onSignIn={handleSignIn}
          />
        ) : (
          <FramesGallery
            frames={keptFramesList}
            sourceName={activeSourceName}
            totalScanned={totalScannedFrames}
            deletedCount={deletedFramesCount}
            isExtracting={isExtractingFrames}
            onGoToWorkspace={() => setActiveView('workspace')}
          />
        )}
      </main>

      <SettingsDrawer
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        apiKey={apiKey}
        onSaveApiKey={handleSaveApiKey}
        settings={settings}
        onSaveSettings={handleSaveSettings}
        customFontLoaded={customFontLoaded}
        onCustomFontLoadedChange={setCustomFontLoaded}
        isSignedIn={!!user}
      />
    </div>
  );
}

export default function Home() {
  return (
    <ErrorBoundary>
      <MediaPipelineApp />
    </ErrorBoundary>
  );
}