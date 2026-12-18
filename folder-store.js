// Хранение выбранных пользователем папок (File System Access API) в IndexedDB.
// Сам браузер не сообщает полный путь — только имя папки и разрешение на чтение.
const DB_NAME = 'zakupki-cloud-folders';
const STORE = 'folders';

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadFolderHandle(kind) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(kind);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

export async function saveFolderHandle(kind, handle) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(handle, kind);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function ensureFolderPermission(handle, interactive = false) {
  if (!handle) return false;
  let permission = await handle.queryPermission({ mode: 'read' });
  if (permission === 'granted') return true;
  if (!interactive) return false;
  permission = await handle.requestPermission({ mode: 'read' });
  return permission === 'granted';
}

export async function listFolderFiles(handle, extensions) {
  const files = [];
  for await (const entry of handle.values()) {
    if (entry.kind !== 'file') continue;
    const lower = entry.name.toLowerCase();
    if (lower.startsWith('~$') || lower.startsWith('.')) continue;
    if (!extensions.some((extension) => lower.endsWith(extension))) continue;
    files.push(await entry.getFile());
  }
  return files.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}
