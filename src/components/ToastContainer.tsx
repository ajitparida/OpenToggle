import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useToastActions, useToastList } from '../context/ToastContext';

export function ToastContainer() {
  const toasts = useToastList();
  const { dismissToast } = useToastActions();

  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-[76px] lg:bottom-5 right-4 lg:right-5 left-4 sm:left-auto z-50 flex flex-col gap-2 sm:w-88 max-w-[calc(100vw-2rem)] pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto animate-sheet-up p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-lg flex items-start gap-2.5"
        >
          {t.type === 'success' && (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          )}
          {t.type === 'error' && (
            <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          )}
          {t.type === 'info' && (
            <Info className="w-4 h-4 text-[#405BFF] dark:text-[#7B91FF] shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0">
            <div className="text-xs font-semibold text-slate-900 dark:text-white">{t.title}</div>
            {t.description && (
              <div className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 break-words">
                {t.description}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 shrink-0 p-1 -m-1"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
