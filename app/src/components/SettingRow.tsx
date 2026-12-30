import type { ReactNode } from 'react';
import {
  Accessibility, AudioLines, Blend, CaseSensitive, ChevronsUpDown, ClipboardCheck, CodeXml, Contrast,
  CopyMinus, FileCode2, FileLock2, FolderLock, Gauge, Ghost, GripVertical, KeyRound, Languages, LetterText,
  ListFilter, MessageSquare, Monitor, MonitorCog, MousePointerClick, Palette, PencilRuler, Radius,
  RefreshCw, Rows3, ScanText, ServerCog, ShieldCheck, SlidersHorizontal, Sparkles, SquareTerminal, Type,
  Waypoints, type LucideIcon,
} from 'lucide-react';
import './settings-architecture.css';
import './settings-foundation.css';

const rowGlyphs = new Map<string, LucideIcon>([
  ['界面模式', Monitor], ['强调色', Palette], ['界面字号', CaseSensitive], ['界面字体', Type],
  ['代码字体', CodeXml], ['代码块主题', FileCode2], ['阅读行距', ChevronsUpDown], ['界面密度', Rows3],
  ['组件圆角', Radius], ['滚动条', GripVertical], ['毛玻璃效果', Blend], ['减弱动态效果', Accessibility], ['高对比度', Contrast],
  ['启用编码精灵', Ghost], ['精灵动画', Sparkles], ['语言风格', Languages], ['回复语气', MessageSquare],
  ['输出风格', LetterText], ['增强方式与模型', PencilRuler], ['用此模型增强提示词', Sparkles], ['识别方式', AudioLines],
  ['文件工具访问范围', FolderLock], ['允许 Agent 截屏并模拟鼠标键盘', MousePointerClick], ['命令隔离', ShieldCheck],
  ['检索算法', ListFilter], ['智能上下文去重', CopyMinus], ['相关度阈值', Gauge], ['旧编码源码', ScanText],
  ['模型仅连接本机', FileLock2], ['服务地址', ServerCog], ['API Key（可选）', KeyRound],
  ['保存与更新', RefreshCw], ['界面设置', MonitorCog], ['修改后自动验证', ClipboardCheck],
  ['界面语言', Languages], ['IDEA 插件', Waypoints], ['本地运行时', SquareTerminal],
]);

function rowIcon(title: ReactNode) {
  const Glyph = (typeof title === 'string' ? rowGlyphs.get(title) : undefined) ?? SlidersHorizontal;
  return <Glyph size={16} strokeWidth={1.65} />;
}

/** 设置页共用横向卡片，描述与操作在桌面宽度内自然分配空间。 */
export function SettingRow({ title, description, children }: { title: ReactNode; description?: ReactNode; children: ReactNode }) {
  return <div className="setting-card-row cg-setting-row">
    <span className="cg-setting-glyph" aria-hidden="true">{rowIcon(title)}</span>
    <div className="setting-card-copy"><strong>{title}</strong>{description && <p>{description}</p>}</div>
    <div className="setting-card-actions">{children}</div>
  </div>;
}
