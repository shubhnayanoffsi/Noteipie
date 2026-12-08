'use client';

export interface NoteFontOption {
  id: string;
  label: string;
  cssFamily: string;
  category: 'Handwriting' | 'Serif' | 'Sans' | 'Custom';
}

export const BUILT_IN_NOTE_FONTS: NoteFontOption[] = [
  {
    id: 'kalam',
    label: 'Kalam (Cursive Handwriting · Default)',
    cssFamily: 'var(--font-kalam), "Kalam", cursive',
    category: 'Handwriting',
  },
  {
    id: 'caveat',
    label: 'Caveat (Flowing Cursive)',
    cssFamily: 'var(--font-caveat), "Caveat", cursive',
    category: 'Handwriting',
  },
  {
    id: 'patrick-hand',
    label: 'Patrick Hand (Neat Notebook)',
    cssFamily: 'var(--font-patrick-hand), "Patrick Hand", cursive',
    category: 'Handwriting',
  },
  {
    id: 'lora',
    label: 'Lora (Editorial Serif)',
    cssFamily: 'var(--font-lora), "Lora", Georgia, serif',
    category: 'Serif',
  },
  {
    id: 'plus-jakarta',
    label: 'Plus Jakarta Sans (Clean Sans)',
    cssFamily: 'var(--font-jakarta), var(--font-ui-sans), system-ui, sans-serif',
    category: 'Sans',
  },
];

export const CUSTOM_FONT_ID = 'custom-uploaded';
export const CUSTOM_FONT_FAMILY_NAME = 'MediaPipelineCustomFont';

const IDB_NAME = 'mediapipeline-fonts-db';
const IDB_STORE = 'fonts';
const IDB_KEY = 'active-custom-font';

interface StoredCustomFont {
  name: string;
  buffer: ArrayBuffer;
  uploadedAt: number;
}

function openFontDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function registerCustomFontFromBuffer(buffer: ArrayBuffer): Promise<void> {
  const fontFace = new FontFace(CUSTOM_FONT_FAMILY_NAME, buffer);
  const loaded = await fontFace.load();
  // Remove any previous custom font instance before adding the new one
  document.fonts.forEach((existing) => {
    if (existing.family === CUSTOM_FONT_FAMILY_NAME) {
      document.fonts.delete(existing);
    }
  });
  document.fonts.add(loaded);
}

export async function saveCustomFontFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  await registerCustomFontFromBuffer(buffer);
  const cleanName = file.name.replace(/\.(ttf|otf|woff2?|eot)$/i, '').slice(0, 120) || 'Custom Font';

  const db = await openFontDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    const record: StoredCustomFont = {
      name: cleanName,
      buffer,
      uploadedAt: Date.now(),
    };
    store.put(record, IDB_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return cleanName;
}

export async function loadStoredCustomFont(): Promise<string | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return null;
  try {
    const db = await openFontDb();
    const record = await new Promise<StoredCustomFont | undefined>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result as StoredCustomFont | undefined);
      req.onerror = () => reject(req.error);
    });
    if (!record?.buffer) return null;
    await registerCustomFontFromBuffer(record.buffer);
    return record.name;
  } catch {
    return null;
  }
}

export async function clearStoredCustomFont(): Promise<void> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return;
  try {
    const db = await openFontDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore cleanup errors
  }
}

export function resolveNoteFontFamily(selectedFontId: string, customFontLoaded: boolean): string {
  if (selectedFontId === CUSTOM_FONT_ID && customFontLoaded) {
    return `"${CUSTOM_FONT_FAMILY_NAME}", var(--font-kalam), cursive`;
  }
  const found = BUILT_IN_NOTE_FONTS.find((f) => f.id === selectedFontId);
  return found ? found.cssFamily : BUILT_IN_NOTE_FONTS[0].cssFamily;
}
