import { memo, type HTMLAttributes, type ReactNode } from 'react';
import { useLocale } from '../ViewContext';

interface SheetProps {
  hidden: boolean;
  dragging: boolean;
  compact?: boolean;
  drawerOpen: boolean;
  handleProps: HTMLAttributes<HTMLDivElement>;
  onToggleDrawer: () => void;
  children: ReactNode;
}

/** The bottom sheet on phones and the left drawer on tablet and desktop. */
export const Sheet = memo(function Sheet({ hidden, dragging, compact = false, drawerOpen, handleProps, onToggleDrawer, children }: SheetProps) {
  const { copy } = useLocale();
  const label = drawerOpen ? copy.collapse : copy.expand;
  return (
    <div className={`sheet glass${dragging ? ' drag' : ''}`} id="sheet" data-compact={compact ? 'true' : 'false'} hidden={hidden}>
      <div className="handle" id="handle" {...handleProps}>
        <i />
        <button
          className="drawer-tog"
          id="drawerTog"
          type="button"
          aria-controls="pane"
          aria-expanded={drawerOpen}
          aria-label={label}
          title={label}
          onClick={onToggleDrawer}
        >
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </div>
      <div className="pane" id="pane">
        {children}
      </div>
    </div>
  );
});
