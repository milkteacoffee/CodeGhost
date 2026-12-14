import type { LocalComponent } from './localComponentConfiguration';

const FRONTEND = /node|npm|pnpm|yarn|typescript|javascript|eslint|vue|svelte/;
const BACKEND = /python|java|cargo|rust|dotnet|\.net|csharp|clang|gcc|g\+\+|golang|gopls|\bgo\b/;
export const COMPONENT_GROUPS = [
  { id: 'frontend', label: '前端环境' },
  { id: 'backend', label: '后端 / 编译环境' },
  { id: 'tools', label: '项目辅助工具' },
] as const;

export function localComponentGroup(component: Pick<LocalComponent, 'id' | 'name'>): string {
  const value = `${component.id} ${component.name}`.toLowerCase();
  return FRONTEND.test(value) ? 'frontend' : BACKEND.test(value) ? 'backend' : 'tools';
}

export function componentStatusBadge(status: string): { label: string; available: boolean } {
  if (status.startsWith('已接入命令解析')) return { label: '已接入', available: true };
  if (status.startsWith('已自动配置')) return { label: '已配置', available: true };
  if (status.includes('已停用')) return { label: '已停用', available: false };
  return { label: status.split(' · ')[0], available: false };
}
