export interface OrcaFilesSaveAsOptions {
  filename: string;
  content: string;
  mimeType?: string;
  encoding?: 'utf8' | 'base64';
}

interface OrcaWindowFiles {
  orca?: {
    files?: {
      saveAs?: (options: OrcaFilesSaveAsOptions) => Promise<unknown>;
    };
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function downloadBlob(filename: string, data: Blob): void {
  const url = URL.createObjectURL(data);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Defer revocation so the click-driven download has started first.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Export a file via Orca's `orca.files.saveAs` host API when present.
 * Returns false if the host API is unavailable or rejects, so callers can fall back cleanly.
 */
export async function exportWithOrcaSaveAs(filename: string, data: Blob): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const saveAs = (window as unknown as OrcaWindowFiles).orca?.files?.saveAs;
  if (typeof saveAs !== 'function') return false;
  try {
    const isText =
      data.type.startsWith('text/') ||
      data.type === 'application/json' ||
      filename.endsWith('.json');
    if (isText) {
      await saveAs({
        filename,
        content: await data.text(),
        mimeType: data.type || 'application/json',
        encoding: 'utf8',
      });
    } else {
      const bytes = new Uint8Array(await data.arrayBuffer());
      await saveAs({
        filename,
        content: bytesToBase64(bytes),
        mimeType: data.type || 'application/octet-stream',
        encoding: 'base64',
      });
    }
    return true;
  } catch {
    return false;
  }
}
