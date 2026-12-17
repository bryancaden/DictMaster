import fs from 'node:fs/promises';
import path from 'node:path';
import { createMemoryContext, type RequestContext } from './context';
import { MemoryObjectStore } from './objects';
import { MemoryRepository } from './repository';

const dataDir = path.resolve(process.cwd(), '.data');
const dbFile = path.join(dataDir, 'membership.json');
const objectFile = path.join(dataDir, 'receipts.json');

let contextPromise: Promise<RequestContext> | null = null;

/**
 * Local `npm run dev` fallback. Wrangler is not required.
 * State lives in gitignored `.data/` and is not a production database.
 * `wrangler dev` can use a local D1 instead; see docs/CLOUDFLARE_MEMBERSHIP.md.
 */
export function getLocalRequestContext(): Promise<RequestContext> {
  if (!contextPromise) contextPromise = loadLocalContext();
  return contextPromise;
}

async function loadLocalContext(): Promise<RequestContext> {
  const ctx = createMemoryContext({ env: process.env });
  try {
    const raw = await fs.readFile(dbFile, 'utf8');
    ctx.repo.loadState(JSON.parse(raw));
  } catch {
    /* first run */
  }
  try {
    const raw = await fs.readFile(objectFile, 'utf8');
    ctx.objects.loadState(JSON.parse(raw));
  } catch {
    /* first run */
  }
  return ctx;
}

export async function persistLocalContext(): Promise<void> {
  const ctx = await getLocalRequestContext();
  if (!(ctx.repo instanceof MemoryRepository) || !(ctx.objects instanceof MemoryObjectStore)) return;
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(dbFile, JSON.stringify(ctx.repo.exportState()));
  await fs.writeFile(objectFile, JSON.stringify(ctx.objects.exportState()));
}
