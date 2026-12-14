import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { calculatePosition, claimTooltip, releaseTooltip, TooltipBubble, type TooltipPosition } from './Tooltip';

const HELP_SELECTOR = 'input, textarea, select, [role="combobox"], summary, [title], [data-help], button[aria-label], a[aria-label], [role="button"][aria-label]';
const EXPLICIT_TOOLTIP = '[data-cg-tooltip], [role="tooltip"]';
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement;

interface Help {
  target: HTMLElement;
  label: string;
  description: string;
}

const cleanText = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim() ?? '';
const joinText = (parts: string[]) => [...new Set(parts.filter(Boolean))].join('；');

// 只读说明节点的文字，跳过控件正文，避免 textarea、选项或可编辑内容泄露。
function descriptionText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node instanceof Element && node.matches(
    'input, textarea, select, option, [role="combobox"], [role="listbox"], script, style, [contenteditable]:not([contenteditable="false"]), [data-cg-tooltip], [role="tooltip"]',
  )) return '';
  return cleanText(Array.from(node.childNodes, descriptionText).join(' '));
}

function referencedText(target: HTMLElement, attribute: string): string {
  return joinText((target.getAttribute(attribute)?.split(/\s+/) ?? []).map(id => {
    const node = document.getElementById(id);
    return node ? descriptionText(node) : '';
  }));
}

function readHelp(target: HTMLElement): Help {
  const isField = target.matches('input, textarea, select, [role="combobox"]');
  const field = target.closest('.field');
  const control = isField ? target as Field : null;
  const labels = control ? Array.from(control.labels ?? [], descriptionText) : [];
  const nearbyLabel = control && !labels.some(Boolean)
    ? Array.from(field?.querySelectorAll('label') ?? []).find(label =>
      label.closest('.field') === field && (!label.control || label.control === control))
    : null;
  const labelText = joinText(labels) || (nearbyLabel ? descriptionText(nearbyLabel) : '')
    || referencedText(target, 'aria-labelledby') || cleanText(target.getAttribute('aria-label'));
  const title = cleanText(target.getAttribute('title'));
  const help = cleanText(target.getAttribute('data-help'));
  const placeholder = control ? cleanText(control.getAttribute('placeholder')) : '';
  const hint = control ? joinText(Array.from(field?.querySelectorAll('.hint') ?? [])
    .filter(node => node.closest('.field') === field).map(descriptionText)) : '';
  const label = labelText || (target.matches('summary') ? descriptionText(target) : '')
    || placeholder || title || (control ? '此设置项' : help || '功能说明');
  const parts = [help, referencedText(target, 'aria-describedby'), hint, title];

  if (target.matches('summary')) {
    const expanded = target.closest('details')?.open ?? false;
    parts.unshift(`点击${expanded ? '收起' : '展开'}“${label}”的详细内容`);
  } else if (control) {
    const type = control instanceof HTMLInputElement ? control.type : '';
    const action = control instanceof HTMLSelectElement || control.matches('[role="combobox"]') || type === 'radio' ? '选择'
      : type === 'checkbox' ? '勾选或取消' : type === 'file' ? '选择文件用于' : '填写';
    parts.unshift(`${action}“${label}”`);
    if (placeholder && placeholder !== label) parts.push(`填写提示：${placeholder}`);
    if (control.hasAttribute('required') || control.getAttribute('aria-required') === 'true') parts.push('必填项');
    if (control.matches(':disabled')) parts.push('当前不可编辑');
    if (control.matches('[readonly]')) parts.push('只读内容');
    if (type === 'password') parts.push('输入内容以密码形式隐藏');
    if (type === 'email') parts.push('请输入有效的邮箱地址');
    if (type === 'url') parts.push('请输入完整的网址');
    if (type === 'number' || type === 'range') parts.push('请输入数值');
    for (const [attribute, explanation] of [
      ['min', '最小值'], ['max', '最大值'], ['step', '步长'],
      ['minlength', '最少字符数'], ['maxlength', '最多字符数'],
      ['pattern', '格式要求'], ['accept', '允许的文件类型'],
    ]) {
      const constraint = control.getAttribute(attribute);
      if (constraint) parts.push(`${explanation}：${constraint}`);
    }
    if (control.matches('select[multiple], input[type="file"][multiple]')) parts.push('可多选');
  }
  return { target, label, description: joinText(parts.filter(part => part !== label)) || label };
}

function available(target: HTMLElement): boolean {
  if (target.matches('#chatInput, .inline-message-editor textarea')) return false;
  return target.isConnected && !target.closest(
    `${EXPLICIT_TOOLTIP}, [hidden], [inert], [aria-hidden="true"], dialog:not([open]), [data-state="closed"]`,
  ) && target.getClientRects().length > 0
    && !['hidden', 'collapse'].includes(window.getComputedStyle(target).visibility);
}

export function FunctionHelp() {
  const id = useId();
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [help, setHelp] = useState<Help | null>(null);
  const [position, setPosition] = useState<TooltipPosition | null>(null);

  useEffect(() => {
    let target: HTMLElement | null = null;
    let timer: number | null = null;
    let observer: MutationObserver | null = null;
    let opened = false;
    let describedBy: string | null = null;
    let temporaryDescription: string | null = null;
    const titles = new Map<HTMLElement, string>();

    const hide = (render = true) => {
      releaseTooltip(hide);
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      observer?.disconnect();
      observer = null;
      if (target && temporaryDescription !== null) {
        const current = target.getAttribute('aria-describedby');
        if (current === temporaryDescription) {
          if (describedBy === null) target.removeAttribute('aria-describedby');
          else target.setAttribute('aria-describedby', describedBy);
        } else if (current?.split(/\s+/).includes(id)) {
          const remaining = current.split(/\s+/).filter(token => token && token !== id).join(' ');
          if (remaining) target.setAttribute('aria-describedby', remaining);
          else target.removeAttribute('aria-describedby');
        }
      }
      for (const [node, title] of titles) {
        if (!node.hasAttribute('title')) node.setAttribute('title', title);
      }
      titles.clear();
      target = null;
      opened = false;
      describedBy = null;
      temporaryDescription = null;
      if (render) {
        setHelp(null);
        setPosition(null);
      }
    };

    const findTarget = (source: EventTarget | null): HTMLElement | null => {
      const node = source instanceof Element ? source : source instanceof Node ? source.parentElement : null;
      if (!node || node.closest(EXPLICIT_TOOLTIP)) return null;
      let candidate = node.closest<HTMLElement>(HELP_SELECTOR);
      // title 已临时移除时，仍识别原来命中的节点。
      if (target?.contains(node) && (!candidate || candidate.contains(target))) candidate = target;
      if (!candidate || candidate.matches('input[type="hidden"]')) return null;
      return candidate;
    };

    const show = (next: HTMLElement, instant: boolean) => {
      if (next === target && (opened || !instant)) return;
      hide();
      if (!available(next)) return;
      const content = readHelp(next);
      claimTooltip(hide);
      target = next;
      // 同时移除祖先继承的 title，只处理当前触发器的祖先链。
      for (let node: HTMLElement | null = next; node; node = node.parentElement) {
        const title = node.getAttribute('title');
        if (title !== null) {
          titles.set(node, title);
          node.removeAttribute('title');
        }
      }
      const open = () => {
        timer = null;
        if (!target || !available(target)) { hide(); return; }
        describedBy = target.getAttribute('aria-describedby');
        temporaryDescription = [describedBy, id].filter(Boolean).join(' ');
        target.setAttribute('aria-describedby', temporaryDescription);
        opened = true;
        setHelp(content);
        observer = new MutationObserver(() => {
          if (target && !available(target)) hide();
        });
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['hidden', 'inert', 'aria-hidden', 'open', 'class', 'style', 'data-state', 'data-cg-tooltip'],
        });
      };
      if (instant) open();
      else timer = window.setTimeout(open, 220);
    };

    const onMouseOver = (event: MouseEvent) => {
      const next = findTarget(event.target);
      if (next) show(next, false);
      else hide();
    };
    const onMouseOut = (event: MouseEvent) => {
      if (target && event.target instanceof Node && target.contains(event.target)
        && findTarget(event.relatedTarget) !== target) hide();
    };
    const onFocus = (event: FocusEvent) => {
      const next = findTarget(event.target);
      if (next) show(next, true);
      else hide();
    };
    const onBlur = (event: FocusEvent) => {
      if (target && event.target instanceof Node && target.contains(event.target)) hide();
    };
    const dismiss = () => hide();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    const onContainerClose = (event: Event) => {
      if (target && event.target instanceof Element && event.target.contains(target)) hide();
    };

    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mouseout', onMouseOut, true);
    document.addEventListener('focusin', onFocus, true);
    document.addEventListener('focusout', onBlur, true);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('click', dismiss, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('close', onContainerClose, true);
    document.addEventListener('cancel', onContainerClose, true);
    document.addEventListener('toggle', onContainerClose, true);
    window.addEventListener('blur', dismiss);
    return () => {
      hide(false);
      document.removeEventListener('mouseover', onMouseOver, true);
      document.removeEventListener('mouseout', onMouseOut, true);
      document.removeEventListener('focusin', onFocus, true);
      document.removeEventListener('focusout', onBlur, true);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('click', dismiss, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('close', onContainerClose, true);
      document.removeEventListener('cancel', onContainerClose, true);
      document.removeEventListener('toggle', onContainerClose, true);
      window.removeEventListener('blur', dismiss);
    };
  }, [id]);

  useLayoutEffect(() => {
    if (!help) return;
    const updatePosition = () => {
      if (!tooltipRef.current || !help.target.isConnected) return;
      setPosition(calculatePosition(help.target.getBoundingClientRect(), tooltipRef.current.getBoundingClientRect(), 'top'));
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [help]);

  return help && createPortal(
    <TooltipBubble ref={tooltipRef} id={id} label={help.label} description={help.description} position={position} />,
    document.getElementById('app') ?? document.body,
  );
}
