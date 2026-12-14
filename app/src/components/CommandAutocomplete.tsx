import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { listSlashCommands, matchingSlashCommands, type SlashCommand } from '../api/commands';
import { Tooltip } from './Tooltip';
import { useAutocompletePosition } from './useAutocompletePosition';
import '../styles/ReferenceAutocomplete.css';

interface Props {
  query: string;
  onSelect: (command: SlashCommand) => void;
  onClose: () => void;
  position: { x: number; y: number };
  commands?: SlashCommand[];
}

export function CommandAutocomplete({ query, onSelect, onClose, position, commands: suppliedCommands }: Props) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const containerRef = useAutocompletePosition(position, onClose);
  const commands = useMemo(() => {
    return matchingSlashCommands(query, suppliedCommands ?? listSlashCommands());
  }, [query, suppliedCommands]);

  useEffect(() => setSelectedIndex(0), [query]);
  useEffect(() => setSelectedIndex(index => Math.min(index, Math.max(0, commands.length - 1))), [commands.length]);
  useLayoutEffect(() => {
    containerRef.current?.querySelector<HTMLButtonElement>('.autocomplete-item.selected')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedIndex, commands]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!commands.length) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelectedIndex(index => (index + 1) % commands.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelectedIndex(index => (index - 1 + commands.length) % commands.length);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (commands[selectedIndex]) onSelect(commands[selectedIndex]);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [commands, selectedIndex, onClose, onSelect]);

  if (!commands.length) return null;
  return (
    <div ref={containerRef} className="reference-autocomplete">
      <div className="autocomplete-list">
        {commands.map((command, index) => (
          <Tooltip key={command.name} label={`/${command.name}`} description={command.description} placement="right">
            <button type="button" className={`autocomplete-item ${index === selectedIndex ? 'selected' : ''}`} onMouseDown={event => event.preventDefault()} onClick={() => onSelect(command)} onMouseEnter={() => setSelectedIndex(index)}>
              <span className="item-icon" aria-hidden="true">/</span>
              <span className="item-content"><span className="item-label">/{command.name}</span><span className="item-path">{command.description} · {command.source === 'user' ? '自定义/项目' : '内置'}</span></span>
            </button>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}
