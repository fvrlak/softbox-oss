/** Browser-only storage: image bytes never leave this device. */
const databaseName = "softbox-desktop";
const storeName = "wallpapers";
const imageKey = "custom";
export const customWallpaperId = "custom";
export const customWallpaperMaxBytes = 20 * 1024 * 1024;
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () =>
      reject(
        new Error(
          "Browser storage is unavailable. Allow site storage and try again.",
        ),
      );
    request.onblocked = () => {
      blocked = true;
      reject(
        new Error(
          "Close other Softbox tabs and try again to enable wallpaper storage.",
        ),
      );
    };
  });
}

async function transaction<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const request = action(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () =>
        reject(
          new Error(
            "Couldn't save the wallpaper in this browser. Free some browser storage and try again.",
          ),
        );
      tx.onerror = () => {
        /* Aborting rolls back the write and preserves the previous image. */
      };
    });
  } finally {
    db.close();
  }
}

export async function loadCustomWallpaper(): Promise<Blob | null> {
  const value = await transaction("readonly", (store) => store.get(imageKey));
  return value instanceof Blob && imageTypes.has(value.type) ? value : null;
}
export async function saveCustomWallpaper(blob: Blob): Promise<void> {
  await transaction("readwrite", (store) => store.put(blob, imageKey));
}
export async function deleteCustomWallpaper(): Promise<void> {
  await transaction("readwrite", (store) => store.delete(imageKey));
}

export async function prepareCustomWallpaper(file: File): Promise<Blob> {
  if (!imageTypes.has(file.type))
    throw new Error("Choose a JPG, PNG, or WebP image.");
  if (!file.size || file.size > customWallpaperMaxBytes)
    throw new Error("Choose an image smaller than 20 MB.");
  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () =>
        reject(
          new Error(
            "This image could not be opened. Try another JPG, PNG, or WebP file.",
          ),
        );
      image.src = source;
    });
    if (
      !image.naturalWidth ||
      !image.naturalHeight ||
      image.naturalWidth * image.naturalHeight > 64_000_000
    )
      throw new Error(
        "This image is too large to process. Choose an image under 64 megapixels.",
      );
    const scale = Math.min(
      1,
      2560 / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context)
      throw new Error("Image processing is unavailable in this browser.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.85),
    );
    if (!blob || blob.size > 8 * 1024 * 1024)
      throw new Error("This image could not be saved. Try a smaller image.");
    return blob;
  } finally {
    URL.revokeObjectURL(source);
  }
}
