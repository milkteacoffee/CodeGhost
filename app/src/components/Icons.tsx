// ══════════════════════════════════════════════════
// CodeGhost · 统一功能图标，品牌保持官网原版
// 功能采用 Lucide，供应商品牌雪碧图与官网产品标志保持独立
// ══════════════════════════════════════════════════

import { Play, Pause, ShieldCheck, Route, CalendarClock, History, ChartNoAxesCombined, Clock3, Globe2, Info, Terminal, Workflow, ServerCog, BrainCircuit, Ghost, Folder, MessageSquare, Library, SlidersHorizontal, GitBranch, Settings2, UserRound, Cpu, MonitorCog, MemoryStick, Plus, Search, BriefcaseBusiness, Copy, Quote, PanelRight, Monitor, AppWindow, PanelLeft, Minus, Square, PanelsTopLeft, X, Paperclip, AtSign, Slash, Mic, Lightbulb, ArrowUp, SquareStop, ChevronDown, ChevronRight, FileText, Image, Pencil, Share2, Ellipsis, Cloud, Check, Eye, Trash2, Archive, FolderInput, KeyRound, Zap, RotateCw, Undo2, type LucideIcon } from 'lucide-react';

import { ArrowLeft, Blocks, Palette } from 'lucide-react';
const FUNCTION_ICONS: Record<string, LucideIcon> = {
  'i-arrow-left': ArrowLeft,
  'i-palette': Palette,
  'i-blocks': Blocks,
  'i-official-direct': ShieldCheck,
  'i-relay-route': Route,
  'i-calendar': CalendarClock,
  'i-history': History,
  'i-chart': ChartNoAxesCombined,
  'i-clock': Clock3,
  'i-play': Play,
  'i-pause': Pause,
  'i-globe': Globe2,
  'i-info': Info,
  'i-terminal': Terminal,
  'i-process': Workflow,
  'i-service-check': ServerCog,
  'i-neuron': BrainCircuit,
  'i-ghost-mark': Ghost,
  'i-folder': Folder,
  'i-chat': MessageSquare,
  'i-library': Library,
  'i-sliders': SlidersHorizontal,
  'i-branch': GitBranch,
  'i-gear': Settings2,
  'i-user': UserRound,
  'i-cpu': Cpu,
  'i-gpu': MonitorCog,
  'i-mem': MemoryStick,
  'i-plus': Plus,
  'i-search': Search,
  'i-toolbox': BriefcaseBusiness,
  'i-copy': Copy,
  'i-quote': Quote,
  'i-panel-right': PanelRight,
  'i-desktop': Monitor,
  'i-window-float': AppWindow,
  'i-panel-left': PanelLeft,
  'i-win-minimize': Minus,
  'i-win-maximize': Square,
  'i-win-restore': PanelsTopLeft,
  'i-win-close': X,
  'i-clip': Paperclip,
  'i-at': AtSign,
  'i-slash': Slash,
  'i-mic': Mic,
  'i-bulb': Lightbulb,
  'i-send': ArrowUp,
  'i-stop': SquareStop,
  'i-chev-d': ChevronDown,
  'i-chev-r': ChevronRight,
  'i-doc': FileText,
  'i-image': Image,
  'i-edit': Pencil,
  'i-share': Share2,
  'i-more': Ellipsis,
  'i-x': X,
  'i-cloud': Cloud,
  'i-check': Check,
  'i-eye': Eye,
  'i-trash': Trash2,
  'i-archive': Archive,
  'i-move': FolderInput,
  'i-key': KeyRound,
  'i-zap': Zap,
  'i-refresh': RotateCw,
  'i-undo': Undo2,
};

const ICONS = `
  <symbol id="pv-anthropic" viewBox="0 0 24 24">
    <rect x="3" y="3" width="18" height="18" rx="6" fill="none" stroke="currentColor" stroke-width="1.8"/>
    <path d="M9 8h4.5c1.9 0 3.5 1.6 3.5 3.5S15.4 15 13.5 15H9V8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M9 11.5h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
  </symbol>
  <symbol id="pv-openai" viewBox="0 0 24 24">
    <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 19.134a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.071.071 0 0 1-.033.054L9.8 20.395A4.495 4.495 0 0 1 3.6 19.134zm-1.14-8.041a4.485 4.485 0 0 1 2.377-1.978v.159l-4.779 2.758a.766.766 0 0 1-.78 0L1.544 9.716V7.384a.07.07 0 0 1 .03-.054l4.81-2.775zM20.1 6.763a4.484 4.484 0 0 0-2.123-1.921l-.005-.142a4.485 4.485 0 0 0-2.124 1.92l-5.84 3.37a.77.77 0 0 1-.771 0L4.464 6.214V3.882a.07.07 0 0 1 .033-.054l4.81-2.775a4.504 4.504 0 0 1 6.063 1.637 4.47 4.47 0 0 1 .535 3.014zm2.262 3.827l-4.82 2.774a.77.77 0 0 1-.771 0l-5.83-3.365a.071.071 0 0 1-.038-.052V6.209a.07.07 0 0 1 .033-.054l4.82-2.774a.77.77 0 0 1 .779 0l5.831 3.364a.071.071 0 0 1 .038.052v2.732a.07.07 0 0 1-.033.054z" fill="currentColor"/>
  </symbol>
  <symbol id="pv-gemini" viewBox="0 0 24 24">
    <defs><linearGradient id="gemini-brand-gradient" x1="2" y1="4" x2="22" y2="20" gradientUnits="userSpaceOnUse">
      <stop stop-color="#4285F4"/><stop offset="0.5" stop-color="#8E75D8"/><stop offset="1" stop-color="#D96570"/>
    </linearGradient></defs>
    <path d="M12 1C13.2 7.8 16.2 10.8 23 12C16.2 13.2 13.2 16.2 12 23C10.8 16.2 7.8 13.2 1 12C7.8 10.8 10.8 7.8 12 1Z" fill="url(#gemini-brand-gradient)"/>
  </symbol>
  <symbol id="pv-deepseek" viewBox="0 0 24 24">
    <path d="M19 10.5C19 7.5 16.5 5 13.5 5c-2 0-3.8 1-4.9 2.5C7.8 8.5 7.3 9.8 7.2 11.2c-.1 1 0 2 .4 2.9.3.8.9 1.5 1.6 2 .4.3.9.5 1.4.6h6c.9 0 1.7-.7 1.7-1.7v-.5c0-1.8-1.5-3.3-3.3-3.3H14c-1.4 0-2.5-1.1-2.5-2.5S12.6 6.2 14 6.2h2c1.7 0 3 1.5 3 3.3v1z" fill="currentColor"/>
    <path d="M7 16.5c-1.2 0-2-.8-2-1.8s.8-1.8 2-1.8v3.6z" fill="currentColor"/>
    <circle cx="17" cy="9" r=".9" fill="var(--canvas)"/>
    <path d="M12.5 5.5 13.5 3l1 3.5z" fill="currentColor"/>
  </symbol>
  <symbol id="pv-kimi" viewBox="0 0 24 24">
    <path d="M12 3a9 9 0 1 0 9 9c0 .3 0 .7-.1 1A7 7 0 0 1 12 8a7 7 0 0 1-7-7c0-.3 0-.7.1-1 .3.03.6 0 .9 0z" fill="currentColor"/>
  </symbol>
  <symbol id="pv-qwen" viewBox="0 0 24 24">
    <rect x="3" y="3" width="18" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.6"/>
    <path d="M8 12h8M12 8v8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
    <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.4"/>
  </symbol>
  <symbol id="pv-zhipu" viewBox="0 0 24 24">
    <circle cx="9" cy="12" r="6" fill="none" stroke="currentColor" stroke-width="1.6"/>
    <circle cx="15" cy="12" r="6" fill="none" stroke="currentColor" stroke-width="1.6"/>
    <ellipse cx="12" cy="12" rx="3" ry="6" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".5"/>
  </symbol>
  <symbol id="pv-doubao" viewBox="0 0 24 24">
    <rect x="4" y="8" width="16" height="10" rx="5" fill="none" stroke="currentColor" stroke-width="1.6"/>
    <path d="M8 13h3M15 13h1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="10.5" cy="13" r="1.5" fill="currentColor" opacity=".25"/>
  </symbol>
  <symbol id="pv-minimax" viewBox="0 0 24 24">
    <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.5"/>
    <circle cx="12" cy="12" r="5.5" fill="none" stroke="currentColor" stroke-width="1.3"/>
    <circle cx="12" cy="12" r="2" fill="currentColor" opacity=".35"/>
  </symbol>
  <symbol id="pv-relay" viewBox="0 0 24 24">
    <ellipse cx="12" cy="12" rx="9" ry="4" fill="none" stroke="currentColor" stroke-width="1.5"/>
    <ellipse cx="12" cy="12" rx="4" ry="9" fill="none" stroke="currentColor" stroke-width="1.5"/>
    <circle cx="12" cy="12" r="1.8" fill="currentColor"/>
  </symbol>
  <symbol id="pv-baidu" viewBox="0 0 24 24"><path d="M7.2 10.5c-1.7 0-3.2 1.5-3.2 3.4 0 1.9 1.2 3.3 2.8 3.3 1.5 0 2.6-1.1 3.1-2.7.5 1.6 1.6 2.7 3.1 2.7 1.6 0 2.8-1.4 2.8-3.3 0-1.9-1.5-3.4-3.2-3.4-.9 0-1.8.4-2.7 1.2-.9-.8-1.8-1.2-2.7-1.2ZM8.3 5.2c-1.2 0-2.1 1.2-2.1 2.7s.8 2.6 2 2.6 2.1-1.2 2.1-2.7-.8-2.6-2-2.6Zm7.4 0c-1.2 0-2 1.1-2 2.6s.9 2.7 2.1 2.7 2-1.1 2-2.6-.9-2.7-2.1-2.7Z" fill="currentColor"/></symbol>
  <symbol id="pv-hunyuan" viewBox="0 0 24 24"><path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="m8 12 2.6 2.7L16.5 9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="pv-spark" viewBox="0 0 24 24"><path d="M12 2.8 14 9l6.2 2-6.2 2-2 6.2-2-6.2-6.2-2 6.2-2 2-6.2Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="18.5" cy="5.5" r="1.3" fill="currentColor"/></symbol>
  <symbol id="pv-yi" viewBox="0 0 24 24"><path d="M5 6.5h14M7 10.5h10M9 14.5h6M11 18.5h2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></symbol>
  <symbol id="pv-baichuan" viewBox="0 0 24 24"><path d="M5 7c2.1-2.5 5.3-3.5 8-2.1 2.7 1.3 4.1 4.2 3.3 7.1-.8 2.9-3.5 4.9-6.5 4.7-2-.1-3.8-1.1-4.8-2.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M15.5 8.5 19 6l-.5 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="pv-siliconflow" viewBox="0 0 24 24"><path d="M5 8.5c0-2 1.6-3.5 3.5-3.5S12 6.5 12 8.5 10.4 12 8.5 12H7c-1.1 0-2 .9-2 2s.9 2 2 2h3.5c1.9 0 3.5 1.5 3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M19 5v14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></symbol>
  <symbol id="pv-modelscope" viewBox="0 0 24 24"><path d="M4 6h16v12H4z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7 15V9l5 4 5-4v6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
  <symbol id="pv-huggingface" viewBox="0 0 24 24"><path d="M5 10V7h3l1.5 2h5L16 7h3v3c1 .8 1.5 2 1.5 3.5A5.5 5.5 0 0 1 15 16h-6a5.5 5.5 0 0 1-5.5-5.5C3.5 12 4 10.8 5 10Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="8.5" cy="12" r=".9" fill="currentColor"/><circle cx="15.5" cy="12" r=".9" fill="currentColor"/><path d="M8 14.5c1.3 1 6.7 1 8 0" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></symbol>
`;

export function IconSprite() {
  return (
    <svg
      style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden', pointerEvents: 'none' }}
      aria-hidden="true"
      xmlns="http://www.w3.org/2000/svg"
      dangerouslySetInnerHTML={{ __html: ICONS }}
    />
  );
}

// 便捷图标组件：<I name="i-gear" size={14} />
export function I({ name, size = 14, className = '' }: { name: string; size?: number; className?: string }) {
  const w = `${size}px`;
  const Glyph = FUNCTION_ICONS[name];
  if (Glyph) return <Glyph className={`ic ${className}`} size={size} strokeWidth={1.5} style={{ width: w, height: w }} aria-hidden="true" />;
  if (name === 'i-logo') {
    return <img className={`ic codeghost-mark ${className}`} src={import.meta.env?.CODEGHOST_LOGO_SRC || '/icon-codeghost.svg'} alt="" aria-hidden="true" width={size} height={size} style={{ width: w, height: w }} />;
  }
  return (
    <svg
      className={`ic ${className}`}
      style={{ width: w, height: w }}
      aria-hidden="true"
    >
      <use href={`#${name}`} />
    </svg>
  );
}
