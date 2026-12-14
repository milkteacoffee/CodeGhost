import * as fs from 'node:fs';
import path from 'node:path';
import { ensure, sha, spec } from './schema.mjs';
export function safePath(input, directory = false) {
  ensure(typeof input === 'string' && path.isAbsolute(input) && !input.includes('\0'),'Absolute local path required');
  if (process.platform === 'win32') ensure(/^[a-zA-Z]:[\\/]/.test(input) && !input.slice(2).includes(':'),'Local drive only, no device/ADS paths');
  const normalized = path.resolve(input); const parsed = path.parse(normalized); let current = parsed.root;
  for (const part of normalized.slice(parsed.root.length).split(path.sep).filter(Boolean)) { current = path.join(current,part); const metadata = fs.lstatSync(current); ensure(!metadata.isSymbolicLink(),'No links'); }
  const metadata = fs.statSync(normalized); ensure(directory ? metadata.isDirectory() : metadata.isFile() && metadata.nlink === 1,'Regular single-link file or directory required');
  const real = fs.realpathSync.native(normalized); ensure(real.toLowerCase() === normalized.toLowerCase(),'Reparse/path alias rejected');
  return {path:normalized,metadata};
}
export function readSafe(input, limit) {
  const before = safePath(input); ensure(before.metadata.size <= limit,'File byte limit');
  const descriptor = fs.openSync(before.path,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const pinned = fs.fstatSync(descriptor); ensure(pinned.ino === before.metadata.ino && pinned.dev === before.metadata.dev && pinned.size === before.metadata.size,'Source changed before read');
    const bytes = Buffer.alloc(pinned.size + 1); let length = 0; let count;
    do { count = fs.readSync(descriptor,bytes,length,bytes.length - length,null); length += count; } while (count && length < bytes.length);
    const after = fs.fstatSync(descriptor); const pathAfter = safePath(input).metadata;
    ensure(length === pinned.size && after.size === pinned.size && after.mtimeMs === pinned.mtimeMs && pathAfter.ino === pinned.ino && pathAfter.dev === pinned.dev,'Source changed during read');
    return bytes.subarray(0,length);
  } finally { fs.closeSync(descriptor); }
}
export function resolveBlobs(packageItem, sampleDirectory, check) {
  const result = new Map();
  const directory = sampleDirectory ? safePath(sampleDirectory,true).path : undefined;
  for (const blob of packageItem.blobs) {
    check(); const bytes = blob.content === null ? (ensure(directory,'Missing data: supply explicitly authorized --samples directory'),readSafe(path.join(directory,blob.name),spec.fileBytes)) : Buffer.from(blob.content);
    ensure(bytes.length === blob.bytes && sha(bytes) === blob.sha256,'Sample/expectation identity mismatch'); result.set(blob.sha256,bytes);
  }
  return result;
}
function verifyOutput(descriptor, bytes) {
  const before = fs.fstatSync(descriptor);
  ensure(before.size === bytes.length,'Output readback size mismatch');
  const readback = Buffer.alloc(bytes.length + 1);
  const length = fs.readSync(descriptor,readback,0,readback.length,0);
  const after = fs.fstatSync(descriptor);
  ensure(length === bytes.length && readback.subarray(0,length).equals(bytes)
    && after.size === before.size && after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs,
    'Output readback mismatch');
  return after;
}
function checkAuthorizedDirectory(directory, expected, name) {
  const current = safePath(directory,true).metadata;
  ensure(expected.ino === current.ino && expected.dev === current.dev,
    'Output directory identity changed since authorization; select a new empty directory');
  const entries = fs.readdirSync(directory);
  ensure(name === undefined ? entries.length === 0 : entries.length === 1 && entries[0] === name,
    name === undefined
      ? 'Output directory must be empty'
      : 'Output directory contents changed; select a new empty directory');
}
export function writeNew(directory, name, bytes, authorizedDirectory) {
  ensure(/^[a-zA-Z0-9_.-]+$/.test(name) && !name.includes('..'),'Output name'); const before = safePath(directory,true);
  if (authorizedDirectory) checkAuthorizedDirectory(before.path,authorizedDirectory);
  const target = path.join(before.path,name); let descriptor; let own = false; let identity;
  try {
    descriptor = fs.openSync(target,'wx+'); own = true; identity = fs.fstatSync(descriptor);
    const after = safePath(directory,true); ensure(before.metadata.ino === after.metadata.ino && before.metadata.dev === after.metadata.dev,'Output directory changed');
    if (authorizedDirectory) checkAuthorizedDirectory(before.path,authorizedDirectory,name);
    fs.writeFileSync(descriptor,bytes); fs.fsyncSync(descriptor);
    const verified = verifyOutput(descriptor,bytes);
    const finalDirectory = safePath(directory,true).metadata; const finalFile = safePath(target).metadata;
    ensure(before.metadata.ino === finalDirectory.ino && before.metadata.dev === finalDirectory.dev && identity.ino === finalFile.ino && identity.dev === finalFile.dev,'Output identity changed');
    ensure(finalFile.size === verified.size && finalFile.mtimeMs === verified.mtimeMs
      && finalFile.ctimeMs === verified.ctimeMs,'Output changed after readback');
    if (authorizedDirectory) checkAuthorizedDirectory(before.path,authorizedDirectory,name);
    return {path:target,sha256:sha(bytes),bytes:bytes.length,identity};
  } catch (error) {
    if (descriptor !== undefined) { fs.closeSync(descriptor); descriptor = undefined; }
    if (own) {
      try {
        const cleanupDirectory = safePath(directory,true).metadata; const cleanupFile = safePath(target).metadata;
        ensure(identity && before.metadata.ino === cleanupDirectory.ino && before.metadata.dev === cleanupDirectory.dev && identity.ino === cleanupFile.ino && identity.dev === cleanupFile.dev,'Cleanup identity changed; do not delete replacement');
        fs.unlinkSync(target);
      } catch (cleanupError) { throw new AggregateError([error,cleanupError],'Output failed and cleanup incomplete; inspect authorized directory'); }
    }
    throw error;
  } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}
