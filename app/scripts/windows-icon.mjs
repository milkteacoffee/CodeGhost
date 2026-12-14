import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex');

function requireIcon(condition, message) {
  if (!condition) throw new Error('Windows icon verification: ' + message);
}

function region(bytes, offset, length) {
  requireIcon(Number.isSafeInteger(offset) && Number.isSafeInteger(length)
    && offset >= 0 && length >= 0 && offset + length <= bytes.length, 'truncated or invalid resource');
  return bytes.subarray(offset, offset + length);
}

function iconFrames(bytes) {
  const header = region(bytes, 0, 6);
  const count = header.readUInt16LE(4);
  requireIcon(header.readUInt16LE(0) === 0 && header.readUInt16LE(2) === 1
    && count > 0 && count <= 64, 'invalid ICO header');
  const frames = Array.from({ length: count }, (_, index) => {
    const entry = region(bytes, 6 + index * 16, 16);
    const length = entry.readUInt32LE(8);
    const offset = entry.readUInt32LE(12);
    requireIcon(length > 0 && offset >= 6 + count * 16 && entry[3] === 0
      && entry.readUInt16LE(4) <= 1, 'invalid ICO frame');
    const descriptor = Buffer.from(entry.subarray(0, 12));
    descriptor.writeUInt16LE(1, 4);
    return { entry: descriptor, bytes: region(bytes, offset, length) };
  });
  requireIcon(frames.some(frame => frame.entry[0] === 16 && frame.entry[1] === 16)
    && frames.some(frame => frame.entry[0] === 32 && frame.entry[1] === 32), 'ICO needs small and taskbar sizes');
  return frames;
}

function peResources(bytes) {
  requireIcon(region(bytes, 0, 64).toString('ascii', 0, 2) === 'MZ', 'not a PE executable');
  const ntOffset = bytes.readUInt32LE(0x3c);
  const nt = region(bytes, ntOffset, 24);
  requireIcon(nt.readUInt32LE(0) === 0x4550 && nt.readUInt16LE(4) === 0x8664, 'not an x64 PE');
  const sectionCount = nt.readUInt16LE(6);
  const optionalLength = nt.readUInt16LE(20);
  const optional = region(bytes, ntOffset + 24, optionalLength);
  requireIcon(sectionCount > 0 && sectionCount <= 96 && optionalLength >= 136
    && optional.readUInt16LE(0) === 0x20b && optional.readUInt32LE(108) >= 3, 'invalid PE headers');
  const sections = Array.from({ length: sectionCount }, (_, index) => {
    const section = region(bytes, ntOffset + 24 + optionalLength + index * 40, 40);
    return { rva: section.readUInt32LE(12), raw: section.readUInt32LE(20), length: section.readUInt32LE(16) };
  });
  const fromRva = (rva, length) => {
    const section = sections.find(value => rva >= value.rva && rva - value.rva + length <= value.length);
    requireIcon(section, 'resource outside PE section');
    return region(bytes, section.raw + rva - section.rva, length);
  };
  const resourceRva = optional.readUInt32LE(128);
  const resourceLength = optional.readUInt32LE(132);
  requireIcon(resourceRva > 0 && resourceLength >= 16 && resourceLength <= 32_000_000, 'missing resource directory');
  const resources = fromRva(resourceRva, resourceLength);
  const entries = offset => {
    const directory = region(resources, offset, 16);
    const count = directory.readUInt16LE(12) + directory.readUInt16LE(14);
    requireIcon(count > 0 && count <= 4096, 'invalid resource directory');
    return Array.from({ length: count }, (_, index) => {
      const entry = region(resources, offset + 16 + index * 8, 8);
      return { id: entry.readUInt32LE(0), target: entry.readUInt32LE(4) & 0x7fffffff,
        directory: (entry.readUInt32LE(4) & 0x80000000) !== 0 };
    });
  };
  const directoryEntry = (offset, id) => {
    const matches = entries(offset).filter(entry => entry.id === id);
    requireIcon(matches.length === 1 && matches[0].directory, 'missing or invalid resource ' + id);
    return matches[0].target;
  };
  const languages = (type, id) => entries(directoryEntry(directoryEntry(0, type), id));
  const data = entry => {
    requireIcon(!entry.directory, 'resource language must contain data');
    const descriptor = region(resources, entry.target, 16);
    const length = descriptor.readUInt32LE(4);
    requireIcon(length > 0 && length <= resourceLength, 'invalid resource data size');
    return fromRva(descriptor.readUInt32LE(0), length);
  };
  return { languages, data };
}

export function verifyWindowsIcon(executable, ico, resourceId) {
  requireIcon(Number.isInteger(resourceId) && resourceId > 0 && resourceId <= 65535, 'invalid icon resource ID');
  const frames = iconFrames(ico);
  const resources = peResources(executable);
  const groups = resources.languages(14, resourceId);
  for (const language of groups) {
    const group = resources.data(language);
    const header = region(group, 0, 6);
    requireIcon(header.readUInt16LE(0) === 0 && header.readUInt16LE(2) === 1
      && header.readUInt16LE(4) === frames.length && group.length === 6 + frames.length * 14, 'invalid icon group');
    for (const [index, frame] of frames.entries()) {
      const entry = region(group, 6 + index * 14, 14);
      requireIcon(entry.subarray(0, 12).equals(frame.entry), 'icon frame dimensions or size changed');
      const images = resources.languages(3, entry.readUInt16LE(12));
      const image = images.find(value => value.id === language.id) ?? images.find(value => value.id === 0);
      requireIcon(image, 'missing icon frame language');
      requireIcon(resources.data(image).equals(frame.bytes), 'embedded icon pixels differ from this build');
    }
  }
  return { status: 'passed', resourceId, languages: groups.length, icoSha256: fingerprint(ico),
    frames: frames.map(frame => ({ width: frame.entry[0] || 256, height: frame.entry[1] || 256,
      bytes: frame.bytes.length, sha256: fingerprint(frame.bytes) })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [executable, ico, resourceId, ...extra] = process.argv.slice(2);
    requireIcon(executable && ico && resourceId && extra.length === 0, 'usage: windows-icon.mjs built-exe fresh-ico resource-id');
    console.log(JSON.stringify(verifyWindowsIcon(await readFile(executable), await readFile(ico), Number(resourceId))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
