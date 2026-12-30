import { appendLocalFileReference } from './localFileBrowser';

export interface ProjectLocation { path: string; line?: number }
export interface ProjectSelection { binding: string; locations: ProjectLocation[]; accepted?: boolean }
export const PROJECT_SELECTION_EVENT = 'codeghost:project-selection';
export const MAX_PROJECT_LOCATIONS = 12;

/** 搜索预览可能含项目源码。只有用户点选的相对位置可以进入草稿。 */
export function projectLocation({ path, line }: ProjectLocation) {
  if (typeof path !== 'string') return '';
  const relative = path.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!relative || /[:\r\n\0]/.test(relative) || relative.split('/').some(part => !part || part === '.' || part === '..')) return '';
  if (line !== undefined && (!Number.isSafeInteger(line) || line < 1)) return '';
  const location = (relative.includes('/') ? relative : './' + relative) + (line ? ':' + line : '');
  return location.length <= 4096 ? location : '';
}

export function applyProjectSelection(draft: string, selection: ProjectSelection, binding: string) {
  if (binding !== selection.binding || !Array.isArray(selection.locations) || !selection.locations.length || selection.locations.length > MAX_PROJECT_LOCATIONS) return;
  const paths = selection.locations.map(item => item && projectLocation(item));
  if (paths.some(path => !path)) return;
  return paths.reduce(appendLocalFileReference, draft);
}
