import {
  Check,
  Columns2,
  Copy,
  FileText,
  Loader2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { AuditLogEntry } from '../types/featureFlags';
import {
  computeAuditDiff,
  type SplitDiffBlock,
  type SplitDiffRow,
} from '../utils/auditDiff';
import { copyTextToClipboard } from '../utils/clipboard';
import { useSafeTimeout } from '../utils/useSafeTimeout';

type ViewMode = 'summary' | 'split';

/**
 * Renders a contiguous group of rows, grouping consecutive changed rows of the same type
 * so each changed hunk displays a single vertically centered `−` / `+` marker just like LaunchDarkly.
 */
function SplitRowBlock({ rows, blockId }: { rows: SplitDiffRow[]; blockId: string }) {
  const groups = useMemo(() => {
    const out: Array<{
      leftType: SplitDiffRow['left']['type'];
      rightType: SplitDiffRow['right']['type'];
      items: SplitDiffRow[];
    }> = [];
    for (const row of rows) {
      const prev = out[out.length - 1];
      if (prev && prev.leftType === row.left.type && prev.rightType === row.right.type) {
        prev.items.push(row);
      } else {
        out.push({
          leftType: row.left.type,
          rightType: row.right.type,
          items: [row],
        });
      }
    }
    return out;
  }, [rows]);

  return (
    <div>
      {groups.map((group, gIdx) => {
        const leftBg =
          group.leftType === 'removed'
            ? 'bg-[#FDE8E8] dark:bg-rose-950/45 text-slate-900 dark:text-rose-100'
            : group.leftType === 'empty'
              ? 'bg-[#F1F3F5] dark:bg-slate-900/50 text-transparent'
              : 'bg-[#F7F8FA] dark:bg-[#11161F] text-slate-800 dark:text-slate-200';

        const rightBg =
          group.rightType === 'added'
            ? 'bg-[#C4F6CC] dark:bg-emerald-950/45 text-slate-900 dark:text-emerald-100'
            : group.rightType === 'empty'
              ? 'bg-[#F1F3F5] dark:bg-slate-900/50 text-transparent'
              : 'bg-[#F7F8FA] dark:bg-[#11161F] text-slate-800 dark:text-slate-200';

        return (
          <div key={`${blockId}_${gIdx}`} className="grid grid-cols-2 min-w-[640px]">
            {/* Left (Before) run */}
            <div
              className={`flex items-stretch font-mono text-[12px] leading-[1.6] border-r border-slate-200/90 dark:border-slate-800 min-w-0 ${leftBg}`}
            >
              <span
                className={`w-7 shrink-0 select-none flex items-center justify-center ${
                  group.leftType === 'removed'
                    ? 'text-slate-600 dark:text-rose-300 font-medium'
                    : 'text-transparent'
                }`}
                aria-hidden="true"
              >
                {group.leftType === 'removed' ? '−' : ' '}
              </span>
              <div className="pr-3 min-w-0 flex-1">
                {group.items.map((row, rIdx) => (
                  <div key={rIdx} className="whitespace-pre">
                    {row.left.text || ' '}
                  </div>
                ))}
              </div>
            </div>

            {/* Right (After) run */}
            <div
              className={`flex items-stretch font-mono text-[12px] leading-[1.6] min-w-0 ${rightBg}`}
            >
              <span
                className={`w-7 shrink-0 select-none flex items-center justify-center ${
                  group.rightType === 'added'
                    ? 'text-slate-700 dark:text-emerald-300 font-medium'
                    : 'text-transparent'
                }`}
                aria-hidden="true"
              >
                {group.rightType === 'added' ? '+' : ' '}
              </span>
              <div className="pr-3 min-w-0 flex-1">
                {group.items.map((row, rIdx) => (
                  <div key={rIdx} className="whitespace-pre">
                    {row.right.text || ' '}
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CollapsedHunkBar({
  block,
  onExpand,
}: {
  block: Extract<SplitDiffBlock, { kind: 'collapsed' }>;
  onExpand: () => void;
}) {
  const count = block.rows.length;
  const suffix =
    block.position === 'above'
      ? 'above'
      : block.position === 'below'
        ? 'below'
        : '';
  const noun =
    block.collapsedKind === 'added'
      ? 'more added'
      : block.collapsedKind === 'removed'
        ? 'more removed'
        : 'unchanged';
  const label = `··· Expand ${count} ${noun} line${count === 1 ? '' : 's'}${suffix ? ` ${suffix}` : ''}`;

  return (
    <button
      type="button"
      onClick={onExpand}
      className="w-full min-w-[640px] grid grid-cols-2 bg-[#ECEFF3] hover:bg-[#E2E6EC] dark:bg-slate-800/75 dark:hover:bg-slate-800 border-y border-slate-200/80 dark:border-slate-700/80 first:border-t-0 last:border-b-0 transition-colors cursor-pointer text-[12px] text-slate-600 dark:text-slate-300"
    >
      <span className="py-1.5 px-3 text-center border-r border-slate-200/90 dark:border-slate-700/80 font-sans tabular-nums">
        {label}
      </span>
      <span className="py-1.5 px-3 text-center font-sans tabular-nums">
        {label}
      </span>
    </button>
  );
}

export interface AuditDiffPanelProps {
  entry: AuditLogEntry;
  isLoading: boolean;
}

export function AuditDiffPanel({ entry, isLoading }: AuditDiffPanelProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [expandedHunkIds, setExpandedHunkIds] = useState<Record<string, boolean>>({});
  const [copiedJson, setCopiedJson] = useState(false);
  const { schedule: scheduleCopyReset } = useSafeTimeout();

  const diff = useMemo(() => computeAuditDiff(entry), [entry]);
  const splitBlocks = diff.splitBlocks;
  const hasSplitDiff = splitBlocks.length > 0;
  const rawJson = useMemo(() => JSON.stringify(entry, null, 2), [entry]);

  const copyRawJson = () => {
    void copyTextToClipboard(rawJson).then((ok) => {
      if (!ok) return;
      setCopiedJson(true);
      scheduleCopyReset(() => setCopiedJson(false), 1500);
    });
  };

  const expandHunk = (id: string) => {
    setExpandedHunkIds((prev) => ({ ...prev, [id]: true }));
  };

  return (
    <div className="pl-4 sm:pl-[58px] pr-4 pb-4 space-y-2.5 min-w-0">
      {/* Author comment cleanly aligned above the tab bar (matching LaunchDarkly) */}
      {entry.comment && (
        <p className="text-[13px] text-slate-800 dark:text-slate-200 break-words leading-relaxed">
          {entry.comment}
        </p>
      )}

      {/* Minimal 2-icon tab bar with crisp #405BFF active underline */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800">
        <div role="tablist" aria-label="Change view mode" className="flex items-center gap-1 -mb-px">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'summary'}
            aria-label="Summary view"
            title="Summary view"
            onClick={() => setViewMode('summary')}
            className={`px-2.5 py-2 border-b-2 transition-colors ${
              viewMode === 'summary'
                ? 'border-[#405BFF] text-[#405BFF] dark:text-[#7B91FF]'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <FileText className="w-4 h-4" />
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'split'}
            aria-label="Side-by-side JSON diff"
            title="Side-by-side JSON diff"
            onClick={() => setViewMode('split')}
            className={`px-2.5 py-2 border-b-2 transition-colors ${
              viewMode === 'split'
                ? 'border-[#405BFF] text-[#405BFF] dark:text-[#7B91FF]'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Columns2 className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-3 pb-1.5 text-[11px]">
          {isLoading && (
            <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Loading diff…</span>
            </span>
          )}
          <button
            type="button"
            onClick={copyRawJson}
            className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors"
            title="Copy audit entry JSON"
          >
            {copiedJson ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy JSON</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Tab 2 (Default): Exact LaunchDarkly Side-by-Side Split Diff with Expandable Unchanged Lines */}
      {viewMode === 'split' && (
        <div className="min-w-0">
          {isLoading && !hasSplitDiff ? (
            <div className="rounded-lg bg-[#F7F8FA] dark:bg-[#11161F] border border-slate-200/80 dark:border-slate-800 p-6 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading version diff…</span>
            </div>
          ) : hasSplitDiff ? (
            <div className="rounded-lg bg-[#F7F8FA] dark:bg-[#11161F] border border-slate-200/80 dark:border-slate-800 p-2.5 min-w-0">
              <div className="overflow-x-auto overflow-y-auto max-h-[460px] w-full rounded">
                {splitBlocks.map((block) => {
                  if (block.kind === 'collapsed' && !expandedHunkIds[block.id]) {
                    return (
                      <CollapsedHunkBar
                        key={block.id}
                        block={block}
                        onExpand={() => expandHunk(block.id)}
                      />
                    );
                  }
                  return (
                    <SplitRowBlock
                      key={block.id}
                      blockId={block.id}
                      rows={block.rows}
                    />
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="rounded-lg bg-[#F7F8FA] dark:bg-[#11161F] border border-slate-200/80 dark:border-slate-800 p-4 space-y-2 text-xs text-slate-600 dark:text-slate-400">
              <p className="text-slate-800 dark:text-slate-200 font-medium">
                {entry.description || entry.shortDescription || 'No side-by-side snapshot diff is available for this entry.'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Tab 1: Concise Summary View */}
      {viewMode === 'summary' && (
        <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-[#F7F8FA] dark:bg-[#11161F] p-4 space-y-3 text-xs min-w-0">
          {diff.items.length > 0 ? (
            <ul className="space-y-2 text-slate-800 dark:text-slate-200">
              {diff.items.map((item) => (
                <li key={item.id} className="flex items-start gap-2 leading-relaxed min-w-0">
                  <span
                    className={`font-mono font-bold shrink-0 mt-0.5 ${
                      item.kind === 'added'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : item.kind === 'removed'
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {item.kind === 'added' ? '+' : item.kind === 'removed' ? '−' : '•'}
                  </span>
                  <div className="min-w-0 break-words">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {item.label}:
                    </span>{' '}
                    {item.before !== undefined && item.after !== undefined ? (
                      <>
                        <span className="font-mono text-[11px] px-1 py-0.5 rounded bg-[#FDE8E8] dark:bg-rose-950/50 text-rose-900 dark:text-rose-200">
                          {item.before}
                        </span>
                        <span className="mx-1.5 text-slate-400">→</span>
                        <span className="font-mono text-[11px] px-1 py-0.5 rounded bg-[#C4F6CC] dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200">
                          {item.after}
                        </span>
                      </>
                    ) : item.after !== undefined ? (
                      <span className="font-mono text-[11px] px-1 py-0.5 rounded bg-[#C4F6CC] dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200">
                        {item.after}
                      </span>
                    ) : (
                      <span className="font-mono text-[11px] px-1 py-0.5 rounded bg-[#FDE8E8] dark:bg-rose-950/50 text-rose-900 dark:text-rose-200">
                        {item.before}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
              {entry.description || entry.shortDescription || 'No detailed summary available.'}
            </p>
          )}

          {entry.target?.resources && entry.target.resources.length > 0 && (
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-slate-600 dark:text-slate-300">Resource:</span>
              {entry.target.resources.map((res, idx) => (
                <code
                  key={`${res}-${idx}`}
                  className="font-mono text-slate-700 dark:text-slate-300 break-all"
                >
                  {res}
                </code>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
