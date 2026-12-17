import { membershipConfig, type MembershipConfig } from './config';
import { D1MembershipRepository, type D1DatabaseLike } from './d1Repository';
import { readEnv, type AppEnv } from './env';
import { HttpError } from './errors';
import {
  MemoryObjectStore,
  R2ObjectStore,
  UnavailableObjectStore,
  type ObjectStore,
  type R2BucketLike,
} from './objects';
import type { DatabaseKind } from './policy';
import { MemoryRepository, type MembershipRepository } from './repository';

export interface RequestContext {
  env: AppEnv;
  repo: MembershipRepository;
  objects: ObjectStore;
  config: MembershipConfig;
  database: DatabaseKind;
  fetchImpl: typeof fetch;
  now: () => number;
}

export function createMemoryContext(options?: {
  env?: object;
  config?: MembershipConfig;
  now?: () => number;
  fetchImpl?: typeof fetch;
}): RequestContext & { repo: MemoryRepository; objects: MemoryObjectStore } {
  return {
    env: readEnv(options?.env ?? {}),
    repo: new MemoryRepository(),
    objects: new MemoryObjectStore(),
    config: options?.config ?? membershipConfig,
    database: 'memory',
    fetchImpl: options?.fetchImpl ?? fetch,
    now: options?.now ?? (() => Date.now()),
  };
}

export function createWorkerContext(
  source: object,
  bindings: { db?: D1DatabaseLike; receipts?: R2BucketLike },
): RequestContext {
  return {
    env: readEnv(source),
    repo: bindings.db ? new D1MembershipRepository(bindings.db) : unavailableRepository(),
    objects: bindings.receipts ? new R2ObjectStore(bindings.receipts) : new UnavailableObjectStore(),
    config: membershipConfig,
    database: bindings.db ? 'd1' : 'unavailable',
    fetchImpl: fetch,
    now: () => Date.now(),
  };
}

function unavailableRepository(): MembershipRepository {
  const fail = () => {
    throw new HttpError(503, 'database_unavailable', '資料庫尚未設定。');
  };
  return new Proxy({} as MembershipRepository, {
    get(_target, property) {
      if (property === 'then') return undefined;
      return fail;
    },
  });
}
