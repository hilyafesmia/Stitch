import type { Api, ProgressMessage, Request, Response } from '../worker/protocol';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

/** Promise-based bridge to the engine worker. Cancel = terminate and start a fresh worker. */
export class StitchClient {
  private worker!: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  onProgress: (p: ProgressMessage) => void = () => {};

  constructor() {
    this.start();
  }

  private start(): void {
    this.worker = new Worker(new URL('../worker/worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<Response | ProgressMessage>) => {
      const m = e.data;
      if ('type' in m) {
        this.onProgress(m);
        return;
      }
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else p.reject(new Error(m.error));
    };
    this.worker.onerror = (e) => {
      for (const p of this.pending.values()) p.reject(new Error(e.message || 'The worker stopped'));
      this.pending.clear();
    };
  }

  call<K extends keyof Api>(method: K, ...args: Parameters<Api[K]>): ReturnType<Api[K]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, method, args } satisfies Request);
    }) as ReturnType<Api[K]>;
  }

  cancel(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('Cancelled'));
    this.pending.clear();
    this.start();
  }
}

/** Features the app needs; without them it shows a plain sentence instead of a broken page. */
export function missingFeatures(): string[] {
  const missing: string[] = [];
  if (typeof OffscreenCanvas === 'undefined') missing.push('OffscreenCanvas');
  if (typeof CompressionStream === 'undefined') missing.push('CompressionStream');
  if (typeof createImageBitmap === 'undefined') missing.push('createImageBitmap');
  if (typeof Worker === 'undefined') missing.push('Web Workers');
  return missing;
}

/** Share sheet on phones (Save Image goes to Photos), download everywhere else. */
export async function deliver(blob: Blob, filename: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], filename, { type: blob.type });
  const coarse = matchMedia('(pointer: coarse)').matches;
  if (coarse && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'downloaded';
}

export function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
