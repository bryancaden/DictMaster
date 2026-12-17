import { HttpError } from './errors';

export interface StoredObject {
  body: Uint8Array;
  contentType: string;
}

export interface ObjectStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
}

export interface ObjectState {
  objects: Array<{ key: string; contentType: string; base64: string }>;
}

export class MemoryObjectStore implements ObjectStore {
  private objects = new Map<string, StoredObject>();

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    this.objects.set(key, { body: new Uint8Array(body), contentType });
  }

  async get(key: string): Promise<StoredObject | null> {
    const found = this.objects.get(key);
    if (!found) return null;
    return { body: new Uint8Array(found.body), contentType: found.contentType };
  }

  exportState(): ObjectState {
    return {
      objects: [...this.objects.entries()].map(([key, value]) => ({
        key,
        contentType: value.contentType,
        base64: bytesToBase64(value.body),
      })),
    };
  }

  loadState(state: ObjectState): void {
    this.objects = new Map(
      state.objects.map((item) => [
        item.key,
        { body: base64ToBytes(item.base64), contentType: item.contentType },
      ]),
    );
  }
}

export class UnavailableObjectStore implements ObjectStore {
  async put(): Promise<void> {
    throw new HttpError(503, 'storage_unconfigured', '收據儲存空間尚未設定。');
  }

  async get(): Promise<StoredObject | null> {
    throw new HttpError(503, 'storage_unconfigured', '收據儲存空間尚未設定。');
  }
}

export interface R2PutOptions {
  httpMetadata?: { contentType?: string };
}

export interface R2ObjectBody {
  arrayBuffer(): Promise<ArrayBuffer>;
  httpMetadata?: { contentType?: string };
}

export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | Uint8Array, options?: R2PutOptions): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
}

/** Private R2 binding. Objects are never given a public URL. */
export class R2ObjectStore implements ObjectStore {
  constructor(private readonly bucket: R2BucketLike) {}

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.bucket.put(key, body, { httpMetadata: { contentType } });
  }

  async get(key: string): Promise<StoredObject | null> {
    const object = await this.bucket.get(key);
    if (!object) return null;
    const buffer = await object.arrayBuffer();
    return {
      body: new Uint8Array(buffer),
      contentType: object.httpMetadata?.contentType || 'application/octet-stream',
    };
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
