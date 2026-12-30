import { useId, useState, type ReactNode } from 'react';
import { I } from './Icons';
import {
  Accessibility, Activity, BadgeDollarSign, Blocks, BrainCircuit, ChevronRight, ClipboardCheck,
  Container, DatabaseBackup, FileCode2, FileSearch2, Globe, History, KeyRound, LayoutTemplate,
  Monitor, PanelsTopLeft, Route, ScanText, SearchSlash, ServerCog, ShieldCheck, SlidersHorizontal,
  Sparkles, SquareTerminal, SwatchBook, Type, Waypoints, type LucideIcon,
} from 'lucide-react';
import * as Accordion from '@radix-ui/react-accordion';
import './settings-standard.css';

// 只为设置组补图标。共用折叠组件的终端、任务说明等沿用调用方的原有图标。
const groupGlyphs = new Map<string, LucideIcon>([
  ['显示偏好', Monitor], ['排版与字体', Type], ['布局与密度', PanelsTopLeft], ['动效与无障碍', Accessibility],
  ['项目事实与历史', History], ['记忆辅助与迁移', DatabaseBackup], ['代码规范与常用方法', FileCode2],
  ['技能偏好', Blocks], ['复用回访', ClipboardCheck], ['执行边界', ShieldCheck], ['登录与费用说明', BadgeDollarSign],
  ['代码库索引', FileSearch2], ['索引范围与限制', ScanText], ['代码库体检', Activity],
  ['上下文引擎策略', BrainCircuit], ['上下文忽略规则', SearchSlash], ['语言服务器与 MCP', ServerCog],
  ['项目语言与验证命令', SquareTerminal], ['项目验证命令与支持范围', ClipboardCheck],
  ['Shell执行环境', SquareTerminal], ['配置本地容器（可选）', Container],
  ['自定义搜索供应商（高级）', Globe], ['自定义增强模板', LayoutTemplate],
  ['高级切换参数', Route], ['高级配置', SlidersHorizontal], ['管理此分组', KeyRound],
  ['模型能做什么', Blocks], ['其他输入与工具能力', Blocks], ['思考预算（可选）', BrainCircuit],
  ['此模型的已保存接口', Waypoints], ['连接选项', Waypoints], ['连接诊断与自动路由', Route],
  ['生成参数（可选）', SwatchBook], ['专用生成模型的协议覆盖（高级，可选）', Sparkles],
  ['Google显式缓存（可选）', DatabaseBackup], ['系统与工具模板', LayoutTemplate], ['缓存与费用（按模型）', BadgeDollarSign],
]);

function groupIcon(label: ReactNode, icon: ReactNode, className: string) {
  if (icon != null && typeof icon !== 'string') return icon;
  // 旧版多个记忆分组共用文档图标，优先采用各自的用途图标。
  const semantic = typeof label === 'string' ? groupGlyphs.get(label) : undefined;
  if (icon && !(icon === 'i-doc' && semantic)) return <I name={icon} size={16} />;
  const Glyph = semantic ?? (className.includes('mm-health-overview') ? Activity
    : className.includes('settings-disclosure-nested') ? ServerCog
    : className.includes('mm-connection-options') ? Waypoints
    : className.includes('project-language-status') ? undefined : SlidersHorizontal);
  return Glyph && <Glyph size={16} strokeWidth={1.65} />;
}

export function SettingsDisclosure({ label, summary, icon, actions, defaultOpen = false, open: controlledOpen, onOpenChange, className = '', children }: {
  label: ReactNode; summary?: ReactNode; icon?: string | ReactNode; actions?: ReactNode;
  defaultOpen?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; className?: string; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(defaultOpen);
  const id = useId();
  const triggerId = `settings-trigger-${id}`;
  const contentId = `settings-content-${id}`;
  const open = controlledOpen ?? expanded;
  const glyph = groupIcon(label, icon, className);
  return <Accordion.Root type="single" collapsible value={open ? 'content' : ''} onValueChange={value => {
    setExpanded(Boolean(value)); onOpenChange?.(Boolean(value));
  }} className={'settings-disclosure ' + className}>
    <Accordion.Item value="content">
      <header className="settings-disclosure-header">
      <Accordion.Header className="settings-disclosure-heading">
        <Accordion.Trigger id={triggerId} aria-controls={contentId} className="settings-disclosure-trigger">
          {glyph && <span className="cg-setting-glyph" aria-hidden="true">{glyph}</span>}
          <span>{label}</span>{summary != null && <small>{summary}</small>}
          <ChevronRight className="settings-disclosure-arrow" size={14} aria-hidden="true" />
        </Accordion.Trigger>
      </Accordion.Header>
      {actions && <div className="settings-disclosure-actions">{actions}</div>}
      </header>
      {/* 保留折叠中的表单草稿、异步状态和保存引用；隐藏内容退出键盘导航。 */}
      <Accordion.Content id={contentId} aria-labelledby={triggerId} forceMount hidden={!open} className="settings-disclosure-body">{children}</Accordion.Content>
    </Accordion.Item>
  </Accordion.Root>;
}
