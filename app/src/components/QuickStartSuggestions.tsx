import { ChartColumn, FileSearch, FolderTree, Gamepad2, GitPullRequest, Images, ListChecks, Monitor, Play, type LucideIcon } from 'lucide-react';
import type { QUICK_STARTS } from '../api/quickStarts';
import { Tooltip } from './Tooltip';

const icons: Record<string, LucideIcon> = {
  '做一个待办清单': ListChecks, '表格变图表': ChartColumn, '做一个小游戏': Gamepad2,
  '做一个个人主页': Monitor, '照片改名小工具': Images, '文件整理预览': FolderTree,
  '了解这个项目': FileSearch, '检查最近改动': GitPullRequest, '梳理启动步骤': Play,
};

const hints: Record<string, string> = {
  '做一个待办清单': '刷新网页也能保留进度',
  '表格变图表': '用本地 CSV 生成柱状图',
  '文件整理预览': '先看分类建议，保留原文件',
  '了解这个项目': '快速找到入口和关键模块',
  '检查最近改动': '找出问题并核对测试',
  '梳理启动步骤': '检查本机环境和启动命令',
};

export function QuickStartSuggestions({ items, disabled, onSelect, hidden = false }: {
  hidden?: boolean;
  items: typeof QUICK_STARTS;
  disabled: boolean;
  onSelect: (item: typeof QUICK_STARTS[number]) => void;
}) {
  return <div className="quick-start-suggestions flex flex-wrap justify-center gap-2" role="group" aria-hidden={hidden || undefined} inert={hidden} aria-label="需求示例，选择后填入草稿">
    <span className="quick-start-caption" aria-hidden="true">填入示例</span>
    {items.map(item => {
      const Icon = icons[item.label] ?? FileSearch;
      return <Tooltip key={item.label} label={item.label} description={'仅填入草稿，不自动执行。' + item.desc} placement="top">
      <button type="button" className="rounded-lg px-3 py-2 text-xs transition-colors duration-200" disabled={disabled} onClick={() => onSelect(item)}>
        <Icon size={16} aria-hidden="true" /><span>{item.label}</span>
        {hints[item.label] && <span className="quick-start-hint" aria-hidden="true">{hints[item.label]}</span>}
      </button>
    </Tooltip>;
    })}
  </div>;
}
