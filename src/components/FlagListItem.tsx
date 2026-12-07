import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronRight,
  Copy,
  Flag,
  History,
  MoreHorizontal,
  Trash2,
} from 'lucide-react';
import React from 'react';
import type { Environment, FeatureFlag } from '../types/featureFlags';
import {
  formatShortDate,
  formatVariationValue,
  getInitials,
  getVariationColorDot,
  normalizeHexColor,
} from '../utils/formatters';

import { resolveFlagLifecycle } from '../utils/flagLifecycle';
import { FlagActivitySparkline } from './FlagActivitySparkline';

export interface FlagRowHandlers {
  onOpenFlag: (flagKey: string, envKey?: string) => void;
  onToggleEnv: (flag: FeatureFlag, env: Environment) => void;
  onCopyKey: (flagKey: string, withToast?: boolean) => void;
  onToggleSelect: (flagKey: string, checked: boolean) => void;
  onToggleMenu: (flagKey: string) => void;
  onOpenHistory: (flagKey: string) => void;
  onArchiveToggle: (flag: FeatureFlag) => void;
  onDeleteFlag: (flag: FeatureFlag) => void;
}

interface FlagItemProps {
  flag: FeatureFlag;
  allEnvironments: Environment[];
  pinnedEnvironments: Environment[];
  loadingEnvKeys: Record<string, boolean>;
  togglingCell: string | null;
  copiedKey: string | null;
  selected: boolean;
  isMenuOpen: boolean;
  activityCounts?: number[];
  activityLoading?: boolean;
  handlers: FlagRowHandlers;
}

function resolveEnvSummary(flag: FeatureFlag, envKey: string) {
  const cfg = flag.environments[envKey];
  const isOn = Boolean(cfg?.on);

  const rawSummary = (cfg as unknown as {
    _summary?: {
      variations?: Record<
        string,
        { rules?: number; targets?: number; isFallthrough?: boolean; isOff?: boolean }
      >;
    };
  })?._summary;

  let rulesCount =
    (cfg?.rules?.length || 0) +
    (cfg?.targets?.reduce((a, t) => a + t.values.length, 0) || 0);
  if (rulesCount === 0 && rawSummary?.variations) {
    for (const vInfo of Object.values(rawSummary.variations)) {
      rulesCount += (vInfo.rules || 0) + (vInfo.targets || 0);
    }
  }

  const rollout = isOn ? cfg?.fallthrough?.rollout : undefined;
  let servingVarIdx = isOn ? cfg?.fallthrough?.variation ?? 0 : cfg?.offVariation ?? 0;

  if (rawSummary?.variations && cfg?.fallthrough === undefined) {
    for (const [idxStr, vInfo] of Object.entries(rawSummary.variations)) {
      if (isOn && vInfo.isFallthrough) {
        servingVarIdx = Number(idxStr);
        break;
      }
      if (!isOn && vInfo.isOff) {
        servingVarIdx = Number(idxStr);
        break;
      }
    }
  }

  return { cfg, isOn, rulesCount, rollout, servingVarIdx };
}

function resolveMaintainer(flag: FeatureFlag) {
  const maintainerObj = flag._maintainer || flag.maintainer;
  const maintainerTeam = flag._maintainerTeam;
  const name = maintainerObj
    ? `${maintainerObj.firstName || ''} ${maintainerObj.lastName || ''}`.trim() ||
      maintainerObj.email ||
      'Maintainer'
    : maintainerTeam?.name || null;
  const initials = maintainerObj
    ? getInitials(maintainerObj.firstName, maintainerObj.lastName, maintainerObj.email)
    : maintainerTeam?.name
      ? getInitials(maintainerTeam.name)
      : null;
  const email = maintainerObj?.email;
  const isTeam = Boolean(maintainerTeam && !maintainerObj);
  return { name, initials, email, isTeam };
}

export const MemoizedDesktopFlagRow = React.memo(function DesktopFlagRow({
  flag,
  allEnvironments,
  pinnedEnvironments,
  loadingEnvKeys,
  togglingCell,
  copiedKey,
  selected,
  isMenuOpen,
  activityCounts,
  activityLoading,
  handlers,
}: FlagItemProps) {
  const maintainer = resolveMaintainer(flag);
  const lifecycle = resolveFlagLifecycle(flag, allEnvironments);

  return (
    <tr className="cv-row hover:bg-slate-50/70 dark:hover:bg-slate-800/25 transition-colors align-top">
      {/* Flag Name, Variation Diamonds, Maintainer & Key Cell */}
      <td className="py-4 pl-4 pr-4">
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={selected}
            onChange={(e) => handlers.onToggleSelect(flag.key, e.target.checked)}
            aria-label={`Select ${flag.name}`}
            className="w-4 h-4 mt-0.5 rounded border-slate-300 dark:border-slate-600 accent-[#405BFF] shrink-0"
          />
          <div className="min-w-0 space-y-1.5">
            {/* Flag Title + Variation Diamonds */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => handlers.onOpenFlag(flag.key, pinnedEnvironments[0]?.key)}
                className="font-display font-semibold text-[14px] text-slate-900 dark:text-white hover:text-[#405BFF] dark:hover:text-[#7B91FF] text-left transition-colors"
              >
                {flag.name}
              </button>
              <span
                className="inline-flex items-center gap-0.5 shrink-0"
                title={flag.variations
                  .map((v) => v.name || formatVariationValue(v.value))
                  .join(' / ')}
              >
                {flag.variations.slice(0, 4).map((v, idx) => (
                  <span
                    key={v._id || idx}
                    className="w-2.5 h-2.5 rotate-45 rounded-[1.5px] inline-block"
                    style={{ backgroundColor: getVariationColorDot(idx) }}
                  />
                ))}
              </span>
              <span
                title={lifecycle.tooltip}
                className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-md border text-[10.5px] font-medium leading-none tracking-tight shrink-0 ${lifecycle.badgeClass}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${lifecycle.dotClass}`} aria-hidden="true" />
                {lifecycle.label}
              </span>
            </div>

            {/* Maintainer Avatar + Name · Date */}
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              {maintainer.name && maintainer.initials ? (
                <>
                  <span
                    title={maintainer.isTeam ? 'Maintainer team' : 'Maintainer'}
                    className="w-4 h-4 rounded-full bg-[#4D7C0F] text-white text-[9px] font-bold inline-flex items-center justify-center shrink-0"
                  >
                    {maintainer.initials}
                  </span>
                  <span
                    className="truncate max-w-[160px]"
                    title={maintainer.email || maintainer.name}
                  >
                    {maintainer.name}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              ) : (
                <>
                  <span className="text-slate-400 dark:text-slate-500">Unassigned</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span
                className="font-mono text-[11px] tabular-nums whitespace-nowrap"
                title="Flag creation date"
              >
                {formatShortDate(flag.creationDate)}
              </span>
            </div>

            {/* Copyable Key + Quiet Unboxed Tags */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => handlers.onCopyKey(flag.key)}
                className="inline-flex items-center gap-1 font-mono text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors"
                title="Copy flag key"
              >
                <span>{flag.key}</span>
                {copiedKey === flag.key ? (
                  <Check className="w-3 h-3 text-emerald-600" />
                ) : (
                  <Copy className="w-3 h-3 opacity-60" />
                )}
              </button>
              {flag.tags.slice(0, 2).map((tag) => (
                <span
                  key={tag}
                  className="text-[11px] text-slate-500 dark:text-slate-400"
                >
                  · {tag}
                </span>
              ))}
            </div>
          </div>
        </div>
      </td>

      {/* Pinned Environment Status Cells */}
      {pinnedEnvironments.map((env) => {
        const isColumnLoading = Boolean(loadingEnvKeys[env.key]);
        const { cfg, isOn, rulesCount, rollout, servingVarIdx } = resolveEnvSummary(flag, env.key);

        if (isColumnLoading && !cfg) {
          return (
            <td key={env.key} className="py-4 px-4">
              <div className="space-y-2.5 animate-pulse">
                <div className="h-5 w-12 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-1 w-full bg-slate-100 dark:bg-slate-800/60 rounded-full" />
              </div>
            </td>
          );
        }

        const cellId = `${flag.key}:${env.key}`;
        const isBusy = togglingCell === cellId;

        return (
          <td key={env.key} className="py-4 px-4">
            <div
              onClick={() => handlers.onOpenFlag(flag.key, env.key)}
              className="cursor-pointer group/cell space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={flag.archived || isBusy}
                  onClick={(e) => {
                    e.stopPropagation();
                    handlers.onToggleEnv(flag, env);
                  }}
                  title={`Toggle ${flag.name} in ${env.name}`}
                  className={`px-2 py-0.5 rounded text-xs font-semibold transition-colors disabled:opacity-40 ${
                    isOn
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-slate-100 text-slate-600 border border-slate-200/80 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                  }`}
                >
                  {isBusy ? '…' : isOn ? 'On' : 'Off'}
                </button>

                <span
                  className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums"
                  title={
                    rulesCount > 0
                      ? `${rulesCount} targeting rule/target count`
                      : 'No custom rules or targets'
                  }
                >
                  {rulesCount > 0 ? `${rulesCount} rule${rulesCount === 1 ? '' : 's'}` : '— 0'}
                </span>
              </div>

              <div className="h-1 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden flex">
                {isOn ? (
                  rollout ? (
                    rollout.variations.map((wv) => (
                      <div
                        key={wv.variation}
                        style={{
                          width: `${Math.max(0, Math.min(100, wv.weight / 1000))}%`,
                          backgroundColor: getVariationColorDot(wv.variation),
                        }}
                        className="h-full"
                      />
                    ))
                  ) : (
                    <div
                      className="h-full w-full"
                      style={{ backgroundColor: getVariationColorDot(servingVarIdx) }}
                    />
                  )
                ) : (
                  <div className="h-full w-full bg-slate-200 dark:bg-slate-700/70" />
                )}
              </div>
            </div>
          </td>
        );
      })}

      {/* 30-Day Change Activity Sparkline */}
      <td className="py-4 px-4 align-middle whitespace-nowrap">
        <FlagActivitySparkline
          flagKey={flag.key}
          flagName={flag.name}
          counts={activityCounts}
          loading={activityLoading}
          onOpenHistory={handlers.onOpenHistory}
        />
      </td>

      {/* Trailing Row Actions Menu */}
      <td className="py-4 px-3 text-center border-l border-slate-200/80 dark:border-slate-800 relative">
        <button
          type="button"
          onClick={() => handlers.onToggleMenu(flag.key)}
          aria-label={`Actions for ${flag.name}`}
          className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <MoreHorizontal className="w-4 h-4" />
        </button>

        {isMenuOpen && (
          <div className="absolute right-3 top-11 z-30 w-48 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 rounded-lg shadow-xl py-1 text-left text-xs">
            <button
              type="button"
              onClick={() => handlers.onOpenFlag(flag.key, pinnedEnvironments[0]?.key)}
              className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-2"
            >
              <Flag className="w-3.5 h-3.5 text-slate-400" />
              Open targeting
            </button>
            <button
              type="button"
              onClick={() => handlers.onCopyKey(flag.key, true)}
              className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-2"
            >
              <Copy className="w-3.5 h-3.5 text-slate-400" />
              Copy flag key
            </button>
            <button
              type="button"
              onClick={() => handlers.onOpenHistory(flag.key)}
              className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-2"
            >
              <History className="w-3.5 h-3.5 text-slate-400" />
              View change history
            </button>
            <div className="border-t border-slate-200 dark:border-slate-800 my-1" />
            <button
              type="button"
              onClick={() => handlers.onArchiveToggle(flag)}
              className="w-full px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-2"
            >
              {flag.archived ? (
                <ArchiveRestore className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <Archive className="w-3.5 h-3.5 text-slate-400" />
              )}
              {flag.archived ? 'Restore flag' : 'Archive flag'}
            </button>
            <button
              type="button"
              onClick={() => handlers.onDeleteFlag(flag)}
              className="w-full px-3 py-2 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center gap-2"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete flag
            </button>
          </div>
        )}
      </td>
    </tr>
  );
});

export const MemoizedMobileFlagCard = React.memo(function MobileFlagCard({
  flag,
  allEnvironments,
  pinnedEnvironments,
  loadingEnvKeys,
  togglingCell,
  copiedKey,
  isMenuOpen,
  activityCounts,
  activityLoading,
  handlers,
}: FlagItemProps) {
  const maintainer = resolveMaintainer(flag);
  const lifecycle = resolveFlagLifecycle(flag, allEnvironments);

  return (
    <article
      className={`cv-card relative rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#111827] ${
        isMenuOpen ? 'z-20' : ''
      }`}
    >
      {/* Card Header: Flag Name + Variation Diamonds + Quiet Metadata + Overflow Trigger */}
      <div className="px-4 pt-3.5 pb-3 flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={() => handlers.onOpenFlag(flag.key, pinnedEnvironments[0]?.key)}
          className="flex-1 min-w-0 text-left space-y-1 active:opacity-75 transition-opacity"
        >
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-display font-semibold text-[15px] leading-snug text-slate-900 dark:text-white">
              {flag.name}
            </h3>
            <span className="inline-flex items-center gap-0.5 shrink-0">
              {flag.variations.slice(0, 4).map((v, idx) => (
                <span
                  key={v._id || idx}
                  className="w-2.5 h-2.5 rotate-45 rounded-[1.5px] inline-block"
                  style={{ backgroundColor: getVariationColorDot(idx) }}
                />
              ))}
            </span>
            <span
              title={lifecycle.tooltip}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-medium leading-none tracking-tight shrink-0 ${lifecycle.badgeClass}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${lifecycle.dotClass}`} aria-hidden="true" />
              {lifecycle.label}
            </span>
          </div>

          {/* Unboxed clean metadata row */}
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 flex-wrap">
            <span className="font-mono text-[11.5px] text-slate-600 dark:text-slate-300 truncate max-w-[200px]">
              {flag.key}
            </span>
            <span aria-hidden="true">·</span>
            <span className="truncate max-w-[120px]">{maintainer.name || 'Unassigned'}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[11px] tabular-nums whitespace-nowrap">
              {formatShortDate(flag.creationDate)}
            </span>
          </div>
        </button>

        <div className="relative flex items-center shrink-0 -mr-1.5 -mt-1">
          <button
            type="button"
            onClick={() => handlers.onCopyKey(flag.key, true)}
            aria-label={`Copy key ${flag.key}`}
            className="min-h-[44px] min-w-[40px] rounded-xl flex items-center justify-center text-slate-400 active:bg-slate-100 dark:active:bg-slate-800"
          >
            {copiedKey === flag.key ? (
              <Check className="w-4 h-4 text-emerald-600" />
            ) : (
              <Copy className="w-4 h-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => handlers.onToggleMenu(flag.key)}
            aria-label={`More actions for ${flag.name}`}
            className="min-h-[44px] min-w-[40px] rounded-xl flex items-center justify-center text-slate-500 active:bg-slate-100 dark:active:bg-slate-800"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {isMenuOpen && (
            <div className="absolute right-1 top-11 z-30 w-48 bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl py-1 text-left text-xs">
              <button
                type="button"
                onClick={() => handlers.onOpenFlag(flag.key, pinnedEnvironments[0]?.key)}
                className="w-full min-h-[44px] px-3.5 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-2.5"
              >
                <Flag className="w-4 h-4 text-slate-400" />
                Open targeting
              </button>
              <button
                type="button"
                onClick={() => handlers.onOpenHistory(flag.key)}
                className="w-full min-h-[44px] px-3.5 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-2.5"
              >
                <History className="w-4 h-4 text-slate-400" />
                Change history
              </button>
              <div className="border-t border-slate-200 dark:border-slate-800 my-1" />
              <button
                type="button"
                onClick={() => handlers.onArchiveToggle(flag)}
                className="w-full min-h-[44px] px-3.5 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center gap-2.5"
              >
                {flag.archived ? (
                  <ArchiveRestore className="w-4 h-4 text-slate-400" />
                ) : (
                  <Archive className="w-4 h-4 text-slate-400" />
                )}
                {flag.archived ? 'Restore flag' : 'Archive flag'}
              </button>
              <button
                type="button"
                onClick={() => handlers.onDeleteFlag(flag)}
                className="w-full min-h-[44px] px-3.5 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-600 dark:text-red-400 flex items-center gap-2.5"
              >
                <Trash2 className="w-4 h-4" />
                Delete flag
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Compact 30-Day Activity Sparkline Strip */}
      <div className="px-4 pb-2.5 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <span>30d activity</span>
        <FlagActivitySparkline
          flagKey={flag.key}
          flagName={flag.name}
          counts={activityCounts}
          loading={activityLoading}
          compact
          onOpenHistory={handlers.onOpenHistory}
        />
      </div>

      {/* Direct Per-Pinned-Environment Touch Rows */}
      <div className="rounded-b-2xl overflow-hidden border-t border-slate-100 dark:border-slate-800/90 divide-y divide-slate-100 dark:divide-slate-800/80 bg-[#F9FAFB]/70 dark:bg-[#0D1117]/40">
        {pinnedEnvironments.map((env) => {
          const isColumnLoading = Boolean(loadingEnvKeys[env.key]);
          const { cfg, isOn, rulesCount, rollout, servingVarIdx } = resolveEnvSummary(flag, env.key);
          const cellId = `${flag.key}:${env.key}`;
          const isBusy = togglingCell === cellId;

          if (isColumnLoading && !cfg) {
            return (
              <div key={env.key} className="px-4 py-3 flex items-center justify-between animate-pulse">
                <div className="h-4 w-24 bg-slate-200 dark:bg-slate-800 rounded" />
                <div className="h-7 w-14 bg-slate-200 dark:bg-slate-800 rounded-full" />
              </div>
            );
          }

          return (
            <div
              key={env.key}
              className="px-4 py-2.5 flex items-center justify-between gap-3 min-h-[54px]"
            >
              {/* Left tap area: open targeting directly in this environment */}
              <button
                type="button"
                onClick={() => handlers.onOpenFlag(flag.key, env.key)}
                className="flex-1 min-w-0 text-left space-y-1.5 py-1 active:opacity-75 transition-opacity"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
                    style={{ backgroundColor: normalizeHexColor(env.color) }}
                    aria-hidden="true"
                  />
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                    {env.name}
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                    {rulesCount > 0 ? `· ${rulesCount} rule${rulesCount === 1 ? '' : 's'}` : '· 0 rules'}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0 ml-auto" />
                </div>

                <div className="h-1 w-full max-w-[180px] rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden flex">
                  {isOn ? (
                    rollout ? (
                      rollout.variations.map((wv) => (
                        <div
                          key={wv.variation}
                          style={{
                            width: `${Math.max(0, Math.min(100, wv.weight / 1000))}%`,
                            backgroundColor: getVariationColorDot(wv.variation),
                          }}
                          className="h-full"
                        />
                      ))
                    ) : (
                      <div
                        className="h-full w-full"
                        style={{ backgroundColor: getVariationColorDot(servingVarIdx) }}
                      />
                    )
                  ) : (
                    <div className="h-full w-full bg-slate-200 dark:bg-slate-700/70" />
                  )}
                </div>
              </button>

              {/* Right: Tactile Direct On/Off Switch (>= 44px touch target) */}
              <button
                type="button"
                role="switch"
                aria-checked={isOn}
                aria-label={`Toggle ${flag.name} in ${env.name}`}
                disabled={flag.archived || isBusy}
                onClick={() => handlers.onToggleEnv(flag, env)}
                className="min-h-[44px] pl-2 flex items-center justify-end shrink-0 active:scale-[0.96] transition-transform disabled:opacity-45"
              >
                <span
                  className={`relative inline-flex items-center h-7 w-[54px] rounded-full transition-colors ${
                    isOn ? 'bg-[#058240]' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`text-[10.5px] font-bold select-none ${
                      isOn
                        ? 'text-white pl-2 pr-6'
                        : 'text-slate-600 dark:text-slate-300 pl-6 pr-1.5'
                    }`}
                  >
                    {isBusy ? '…' : isOn ? 'On' : 'Off'}
                  </span>
                  <span
                    className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow-xs transition-transform ${
                      isOn ? 'translate-x-[28px]' : 'translate-x-0.5'
                    }`}
                  />
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </article>
  );
});
