// ══════════════════════════════════════════════════
// 引用自动补全组件
// ══════════════════════════════════════════════════

import { useState, useEffect, useLayoutEffect } from 'react';
import { searchFiles, type FileInfo } from '../api/indexer';
import '../styles/ReferenceAutocomplete.css';
import { Tooltip } from './Tooltip';
import { listInitialCandidates } from '../api/referenceCandidates';
import { useAutocompletePosition } from './useAutocompletePosition';

const EMPTY_RECENT_PATHS: string[] = [];

export interface AutocompleteItem {
  type: 'file' | 'folder';
  label: string;
  path: string;
  relativePath: string;
  icon: string;
}

interface Props {
  query: string;
  workspacePath: string;
  onSelect: (item: AutocompleteItem) => void;
  onClose: () => void;
  position: { x: number; y: number };
  recentPaths?: string[];
}

export function ReferenceAutocomplete({ query, workspacePath, onSelect, onClose, position, recentPaths = EMPTY_RECENT_PATHS }: Props) {
  const [items, setItems] = useState<AutocompleteItem[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const containerRef = useAutocompletePosition(position, onClose);
  const recentPathsKey = JSON.stringify(recentPaths);

  useLayoutEffect(() => {
    containerRef.current?.querySelector<HTMLButtonElement>('.autocomplete-item.selected')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedIndex, items, loading]);

  // 搜索文件
  useEffect(() => {
    let current = true;
    setItems([]);
    if (!workspacePath.trim()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const search = async () => {
      try {
        const results = query.trim()
          ? await searchFiles(workspacePath, query, 20)
          : await listInitialCandidates(workspacePath, 20, { recentPaths: JSON.parse(recentPathsKey) as string[] });
        if (!current) { return; }
        const items: AutocompleteItem[] = results.map(fileInfoToItem);
        setItems(items);
        setSelectedIndex(0);
      } catch (error) {
        if (!current) { return; }
        console.error('搜索文件失败:', error);
        setItems([]);
      } finally {
        if (current) { setLoading(false); }
      }
    };

    const debounce = setTimeout(search, 150);
    return () => { current = false; clearTimeout(debounce); };
  }, [query, workspacePath, recentPathsKey]);

  // 键盘导航
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (items.length === 0) return;

      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          setSelectedIndex(prev => (prev + 1) % items.length);
          break;
        case 'ArrowUp':
          e.preventDefault();
          setSelectedIndex(prev => (prev - 1 + items.length) % items.length);
          break;
        case 'Enter':
          e.preventDefault();
          if (items[selectedIndex]) {
            onSelect(items[selectedIndex]);
          }
          break;
        case 'Escape':
          e.preventDefault();
          onClose();
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [items, selectedIndex, onSelect, onClose]);

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  if (workspacePath && items.length === 0 && !loading) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className="reference-autocomplete"
    >
      {!workspacePath ? (
        <div className="autocomplete-loading">请先选择项目文件夹</div>
      ) : loading ? (
        <div className="autocomplete-loading">搜索中...</div>
      ) : (
        <div className="autocomplete-list">
          {items.map((item, index) => (
            <Tooltip key={item.path} label={`引用 ${item.label}`} description={item.relativePath} placement="right">
              <button
                type="button"
                className={`autocomplete-item ${index === selectedIndex ? 'selected' : ''}`}
                onMouseDown={event => event.preventDefault()}
                onClick={() => onSelect(item)}
                onMouseEnter={() => setSelectedIndex(index)}
              >
                <span className="item-icon" aria-hidden="true">{item.icon}</span>
                <span className="item-content">
                  <span className="item-label">{item.label}</span>
                  <span className="item-path">{item.relativePath}</span>
                </span>
              </button>
            </Tooltip>
          ))}
        </div>
      )}
    </div>
  );
}

function fileInfoToItem(info: FileInfo): AutocompleteItem {
  return {
    type: info.is_dir ? 'folder' : 'file',
    label: info.file_name,
    path: info.path,
    relativePath: info.relative_path,
    icon: info.is_dir ? '📁' : getFileIcon(info.file_name),
  };
}

function getFileIcon(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase();
  
  const iconMap: Record<string, string> = {
    ts: '📘',
    tsx: '⚛️',
    js: '📙',
    jsx: '⚛️',
    rs: '🦀',
    py: '🐍',
    json: '📋',
    md: '📝',
    css: '🎨',
    html: '🌐',
    svg: '🖼️',
  };
  
  return iconMap[ext || ''] || '📄';
}
