import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  getDocs,
  serverTimestamp,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  DEFAULT_MULTIMODAL_AGENT_MD,
  DEFAULT_REFINEMENT_AGENT_MD,
} from './agent-defaults';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionChecked = false;
export async function testConnection(): Promise<void> {
  if (connectionChecked || typeof window === 'undefined') return;
  connectionChecked = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

const ensuredUserDocs = new Set<string>();
const inFlightUserDocs = new Map<string, Promise<void>>();

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  await ensureUserRootDocument(result.user.uid);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  ensuredUserDocs.clear();
  inFlightUserDocs.clear();
  await signOut(auth);
}

export async function ensureUserRootDocument(uid: string): Promise<void> {
  if (ensuredUserDocs.has(uid)) {
    return;
  }

  const existingPromise = inFlightUserDocs.get(uid);
  if (existingPromise) {
    return existingPromise;
  }

  const userPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  const task = (async () => {
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        ensuredUserDocs.add(uid);
        return;
      }

      try {
        await setDoc(ref, {
          ownerUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        ensuredUserDocs.add(uid);
      } catch (writeError) {
        // Handle cross-tab race where another tab created the root doc between getDoc and setDoc
        const verifySnap = await getDoc(ref).catch(() => null);
        if (verifySnap?.exists()) {
          ensuredUserDocs.add(uid);
          return;
        }
        throw writeError;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, userPath);
    } finally {
      inFlightUserDocs.delete(uid);
    }
  })();

  inFlightUserDocs.set(uid, task);
  return task;
}

export interface UserSettingsData {
  multimodalAgentMd: string;
  refinementAgentMd: string;
  selectedFontId: string;
  customFontName: string;
  youtubeApiKey: string;
  multimodalBaseUrl: string;
  multimodalApiKey: string;
  multimodalModel: string;
}

export const DEFAULT_USER_SETTINGS: UserSettingsData = {
  multimodalAgentMd: DEFAULT_MULTIMODAL_AGENT_MD,
  refinementAgentMd: DEFAULT_REFINEMENT_AGENT_MD,
  selectedFontId: 'kalam',
  customFontName: '',
  youtubeApiKey: '',
  multimodalBaseUrl: '',
  multimodalApiKey: '',
  multimodalModel: '',
};

const VALID_ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;

function sanitizeId(raw: string, fallback: string, maxLen: number): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, maxLen);
  return cleaned && VALID_ID_PATTERN.test(cleaned) ? cleaned : fallback;
}

export async function loadUserSettings(uid: string): Promise<UserSettingsData> {
  await ensureUserRootDocument(uid);
  const path = `users/${uid}/settings/config`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'settings', 'config'));
    if (!snap.exists()) {
      return { ...DEFAULT_USER_SETTINGS };
    }
    const d = snap.data();
    return {
      multimodalAgentMd:
        typeof d.multimodalAgentMd === 'string'
          ? d.multimodalAgentMd
          : DEFAULT_MULTIMODAL_AGENT_MD,
      refinementAgentMd:
        typeof d.refinementAgentMd === 'string'
          ? d.refinementAgentMd
          : DEFAULT_REFINEMENT_AGENT_MD,
      selectedFontId:
        typeof d.selectedFontId === 'string' && d.selectedFontId
          ? d.selectedFontId
          : 'kalam',
      customFontName: typeof d.customFontName === 'string' ? d.customFontName : '',
      youtubeApiKey: typeof d.youtubeApiKey === 'string' ? d.youtubeApiKey : '',
      multimodalBaseUrl: typeof d.multimodalBaseUrl === 'string' ? d.multimodalBaseUrl : '',
      multimodalApiKey: typeof d.multimodalApiKey === 'string' ? d.multimodalApiKey : '',
      multimodalModel: typeof d.multimodalModel === 'string' ? d.multimodalModel : '',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveUserSettings(
  uid: string,
  settings: UserSettingsData
): Promise<void> {
  await ensureUserRootDocument(uid);
  const path = `users/${uid}/settings/config`;
  const ref = doc(db, 'users', uid, 'settings', 'config');

  const sanitized = {
    multimodalAgentMd: (settings.multimodalAgentMd || '').slice(0, 400000),
    refinementAgentMd: (settings.refinementAgentMd || '').slice(0, 400000),
    selectedFontId: sanitizeId(settings.selectedFontId || 'kalam', 'kalam', 64),
    customFontName: (settings.customFontName || '').slice(0, 120),
    youtubeApiKey: (settings.youtubeApiKey || '').trim().slice(0, 256),
    multimodalBaseUrl: (settings.multimodalBaseUrl || '').trim().slice(0, 500),
    multimodalApiKey: (settings.multimodalApiKey || '').trim().slice(0, 500),
    multimodalModel: (settings.multimodalModel || '').trim().slice(0, 200),
  };

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerUid: uid,
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export interface StudyNoteRecord {
  id: string;
  ownerUid: string;
  title: string;
  videoId: string;
  videoUrl: string;
  channelTitle: string;
  durationFormatted: string;
  contentMarkdown: string;
  batchCount: number;
  totalFrames: number;
  createdAtIso: string;
}

export async function listUserNotes(uid: string): Promise<StudyNoteRecord[]> {
  await ensureUserRootDocument(uid);
  const path = `users/${uid}/notes`;
  try {
    const q = query(
      collection(db, 'users', uid, 'notes'),
      where('ownerUid', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const ts = data.createdAt as Timestamp | undefined;
        return {
          id: d.id,
          ownerUid: String(data.ownerUid || uid),
          title: String(data.title || 'Untitled Note'),
          videoId: String(data.videoId || ''),
          videoUrl: String(data.videoUrl || ''),
          channelTitle: String(data.channelTitle || ''),
          durationFormatted: String(data.durationFormatted || ''),
          contentMarkdown: String(data.contentMarkdown || ''),
          batchCount: typeof data.batchCount === 'number' ? data.batchCount : 0,
          totalFrames: typeof data.totalFrames === 'number' ? data.totalFrames : 0,
          createdAtIso: ts?.toDate ? ts.toDate().toISOString() : new Date().toISOString(),
        };
      })
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveUserNote(
  uid: string,
  note: {
    id?: string;
    title: string;
    videoId: string;
    videoUrl: string;
    channelTitle: string;
    durationFormatted: string;
    contentMarkdown: string;
    batchCount: number;
    totalFrames: number;
  }
): Promise<StudyNoteRecord> {
  const noteId = sanitizeId(
    note.id || `note_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    `note_${Date.now()}`,
    64
  );
  const path = `users/${uid}/notes/${noteId}`;
  const ref = doc(db, 'users', uid, 'notes', noteId);

  const sanitizedVideoId = sanitizeId(note.videoId, 'video', 32);
  const mutableFields = {
    title: (note.title.trim() || 'Untitled Note').slice(0, 300),
    videoUrl: (
      note.videoUrl.trim() || `https://www.youtube.com/watch?v=${sanitizedVideoId}`
    ).slice(0, 500),
    channelTitle: (note.channelTitle || '').slice(0, 200),
    durationFormatted: (note.durationFormatted || '').slice(0, 32),
    contentMarkdown: (note.contentMarkdown.trim() || '# Notes').slice(0, 750000),
    batchCount: Math.max(0, Math.floor(note.batchCount || 0)),
    totalFrames: Math.max(0, Math.floor(note.totalFrames || 0)),
  };

  await ensureUserRootDocument(uid);
  try {
    const snap = await getDoc(ref);
    let createdAtIso = new Date().toISOString();
    let finalVideoId = sanitizedVideoId;

    if (snap.exists()) {
      const existingData = snap.data();
      const existingTs = existingData.createdAt as Timestamp | undefined;
      if (existingTs?.toDate) {
        createdAtIso = existingTs.toDate().toISOString();
      }
      if (typeof existingData.videoId === 'string' && existingData.videoId) {
        finalVideoId = existingData.videoId;
      }
      await updateDoc(ref, {
        ...mutableFields,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerUid: uid,
        videoId: sanitizedVideoId,
        ...mutableFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return {
      id: noteId,
      ownerUid: uid,
      title: mutableFields.title,
      videoId: finalVideoId,
      videoUrl: mutableFields.videoUrl,
      channelTitle: mutableFields.channelTitle,
      durationFormatted: mutableFields.durationFormatted,
      contentMarkdown: mutableFields.contentMarkdown,
      batchCount: mutableFields.batchCount,
      totalFrames: mutableFields.totalFrames,
      createdAtIso,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteUserNote(uid: string, noteId: string): Promise<void> {
  const cleanId = sanitizeId(noteId, '', 128);
  if (!cleanId) return;
  const path = `users/${uid}/notes/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'notes', cleanId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
