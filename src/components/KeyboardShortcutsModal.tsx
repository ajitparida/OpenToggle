import { Keyboard, X } from 'lucide-react';
import { useEffect } from 'react';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  label: string;
  keys: string[];
}

const SHORTCUT_GROUPS: { title: string; items: ShortcutRow[] }[] = [
  {
    title: 'Global & Overlays',
    items: [
      { label: 'Open Command Palette', keys: ['⌘/Ctrl', 'K'] },
      { label: 'Focus active view search input', keys: ['/'] },
      { label: 'Close modal, drawer, menu, or blur search', keys: ['Esc'] },
      { label: 'Show keyboard shortcuts', keys: ['?'] },
    ],
  },
  {
    title: 'Main Navigation Tabs',
    items: [
      { label: 'Flags', keys: ['1'] },
      { label: 'Segments', keys: ['2'] },
      { label: 'Contexts', keys: ['3'] },
      { label: 'Change history', keys: ['4'] },
      { label: 'Projects & environments', keys: ['5'] },
    ],
  },
  {
    title: 'Go-To Chords',
    items: [
      { label: 'Go to Flags', keys: ['G', 'F'] },
      { label: 'Go to Segments', keys: ['G', 'S'] },
      { label: 'Go to Contexts', keys: ['G', 'C'] },
      { label: 'Go to Change history', keys: ['G', 'H'] },
      { label: 'Go to Projects & environments', keys: ['G', 'P'] },
    ],
  },
];

export function KeyboardShortcutsModal({ open, onClose }: KeyboardShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[#405BFF]" />
            <h2 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
              Keyboard shortcuts
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[70vh] overflow-y-auto">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="space-y-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                {group.title}
              </h3>
              <div className="divide-y divide-slate-100 dark:divide-slate-800/80 border border-slate-200/80 dark:border-slate-800 rounded-lg overflow-hidden">
                {group.items.map((item) => (
                  <div
                    key={item.label}
                    className="px-3 py-2 flex items-center justify-between gap-3 text-xs bg-white dark:bg-[#0D1117]"
                  >
                    <span className="text-slate-700 dark:text-slate-200">{item.label}</span>
                    <span className="inline-flex items-center gap-1 shrink-0">
                      {item.keys.map((key, idx) => (
                        <span key={`${key}-${idx}`} className="inline-flex items-center gap-1">
                          {idx > 0 && (
                            <span className="text-[10px] text-slate-400">
                              {group.title === 'Go-To Chords' ? 'then' : '+'}
                            </span>
                          )}
                          <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                            {key}
                          </kbd>
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="px-5 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <span>Single-key shortcuts pause while typing in inputs.</span>
          <span className="font-mono">Esc to close</span>
        </div>
      </div>
    </div>
  );
}
