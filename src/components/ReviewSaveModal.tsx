import { AlertTriangle, ChevronDown, ChevronRight, X } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { normalizeHexColor } from '../utils/formatters';

export function ReviewSaveModal() {
  const { pendingReview, closeReviewModal, pushToast } = useWorkspace();
  const [comment, setComment] = useState('');
  const [showPatch, setShowPatch] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (pendingReview) {
      setComment('');
      setShowPatch(false);
      setError(null);
    }
  }, [pendingReview]);

  useEffect(() => {
    if (!pendingReview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        closeReviewModal();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [pendingReview, saving, closeReviewModal]);

  if (!pendingReview) return null;

  const isCritical = Boolean(pendingReview.environment?.critical);
  const commentRequired = Boolean(
    pendingReview.requireComment ?? pendingReview.environment?.requireComments
  );

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (commentRequired && !comment.trim()) {
      setError('A comment is required for changes in this environment.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await pendingReview.onConfirm(comment.trim());
      closeReviewModal();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save changes.';
      setError(msg);
      pushToast({ type: 'error', title: 'Change failed', description: msg });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-[1px] sm:p-4 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="review-save-title"
      onClick={() => {
        if (!saving) closeReviewModal();
      }}
    >
      <div
        className="w-full sm:max-w-xl bg-white dark:bg-[#111827] border-t sm:border border-slate-200 dark:border-slate-700 rounded-t-3xl sm:rounded-xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col animate-sheet-up pb-safe sm:pb-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden pt-3 flex justify-center shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div>
            <h2
              id="review-save-title"
              className="font-display font-semibold text-base text-slate-900 dark:text-white"
            >
              {pendingReview.title}
            </h2>
            {pendingReview.subtitle && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {pendingReview.subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={closeReviewModal}
            className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
            aria-label="Close review dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-5 sm:p-6 space-y-4 overflow-y-auto flex-1">
          {/* Environment Target Header */}
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 pb-3 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <span>Project:</span>
              <span className="font-medium text-slate-900 dark:text-white">
                {pendingReview.projectName}
              </span>
              {pendingReview.environment && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Environment:</span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-slate-900 dark:text-white">
                    <span
                      className="w-2 h-2 rounded-xs"
                      style={{ backgroundColor: normalizeHexColor(pendingReview.environment.color) }}
                    />
                    {pendingReview.environment.name}
                  </span>
                </>
              )}
            </div>
            {isCritical && (
              <span className="text-amber-700 dark:text-amber-400 font-medium">
                Critical environment
              </span>
            )}
          </div>

          {isCritical && (
            <div className="p-3 rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>
                You are modifying a critical environment. Changes take effect immediately across connected SDKs.
              </span>
            </div>
          )}

          {/* Structured Change Summary */}
          <div>
            <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
              Changes to apply ({pendingReview.changesSummary.length})
            </div>
            <ul className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md bg-slate-50 dark:bg-slate-900/50">
              {pendingReview.changesSummary.map((line, i) => (
                <li
                  key={i}
                  className="px-3.5 py-2 text-xs text-slate-800 dark:text-slate-200 flex items-start gap-2"
                >
                  <span className="font-mono text-slate-400 tabular-nums">{i + 1}.</span>
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* Expandable Patch Payload Preview */}
          {pendingReview.patchPreview !== undefined && (
            <div>
              <button
                type="button"
                onClick={() => setShowPatch((v) => !v)}
                className="flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              >
                {showPatch ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                <span>Inspect API patch payload</span>
              </button>
              {showPatch && (
                <pre className="mt-2 p-3 rounded-md bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-44">
                  {JSON.stringify(pendingReview.patchPreview, null, 2)}
                </pre>
              )}
            </div>
          )}

          {/* Audit Comment Field */}
          <div>
            <label
              htmlFor="review-audit-comment"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Audit log comment {commentRequired ? '(Required)' : '(Optional)'}
            </label>
            <textarea
              id="review-audit-comment"
              rows={2}
              value={comment}
              onChange={(e) => {
                setComment(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Explain why you are making this change (recorded in Audit Log)..."
              className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#405BFF]"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
              <span className="leading-relaxed break-words">{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={closeReviewModal}
              disabled={saving}
              className="px-3.5 py-2 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-md bg-[#405BFF] hover:bg-[#3249D6] disabled:opacity-50 text-white text-xs font-semibold transition-colors"
            >
              {saving ? 'Saving changes…' : pendingReview.confirmLabel || 'Save changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
