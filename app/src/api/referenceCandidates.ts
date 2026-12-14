import type { Message } from '../data/types';
import { searchFiles, type FileInfo } from './indexer';

const CANDIDATE_LIMIT = 20;
const RECENT_SEARCH_LIMIT = 5;
const RECENT_MESSAGE_LIMIT = 40;

export function recentFileReferences(messages: Message[]): string[] {
  const paths = new Set<string>();
  for (const message of messages.slice(-RECENT_MESSAGE_LIMIT).reverse()) {
    if (message.t !== 'user') { continue; }
    for (const match of (message.text ?? '').matchAll(/(?:^|\s)@([^\s@]+)/g)) {
      paths.add(match[1].replace(/\\/g, '/'));
      if (paths.size >= RECENT_SEARCH_LIMIT) { return [...paths]; }
    }
  }
  return [...paths];
}

export async function listInitialCandidates(
  workspacePath: string,
  maxResults = CANDIDATE_LIMIT,
  options: { recentPaths?: string[]; search?: typeof searchFiles } = {},
): Promise<FileInfo[]> {
  if (!workspacePath.trim() || !Number.isFinite(maxResults) || maxResults <= 0) { return []; }
  const limit = Math.min(CANDIDATE_LIMIT, Math.floor(maxResults));
  const search = options.search ?? searchFiles;
  const recent = [...new Set(options.recentPaths ?? [])].slice(0, RECENT_SEARCH_LIMIT);
  const matches = await Promise.all(recent.map(async reference => {
    const normalized = reference.replace(/\\/g, '/');
    const files = await search(workspacePath, normalized.split('/').at(-1) ?? reference, limit);
    return files.filter(file => file.relative_path.replace(/\\/g, '/') === normalized);
  }));
  const initial = await search(workspacePath, '', limit + 1);
  const candidates = new Map<string, FileInfo>();
  for (const file of [...matches.flat(), ...initial]) {
    if (file.relative_path && !candidates.has(file.path)) {
      candidates.set(file.path, file);
    }
    if (candidates.size >= limit) { break; }
  }
  return [...candidates.values()];
}
