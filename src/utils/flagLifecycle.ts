import type { Environment, FeatureFlag } from '../types/featureFlags';

export type FlagLifecycleState = 'production' | 'staging' | 'draft' | 'archived';

export interface FlagLifecycleInfo {
  state: FlagLifecycleState;
  label: string;
  tooltip: string;
  dotClass: string;
  badgeClass: string;
}

function isProductionEnv(envKey: string, env?: Environment): boolean {
  if (env?.critical) return true;
  const key = envKey.toLowerCase();
  const name = (env?.name || '').toLowerCase();
  return (
    key === 'prod' ||
    key === 'production' ||
    key === 'live' ||
    key.startsWith('prod-') ||
    key.endsWith('-prod') ||
    name === 'production' ||
    name.includes('prod')
  );
}

/**
 * Derives a flag's lifecycle state from its archive status and active environment targeting.
 * Precedence: Archived > Production (On in a critical/production env) > Staging (On in non-prod) > Draft (Off everywhere).
 */
export function resolveFlagLifecycle(
  flag: FeatureFlag,
  environments: Environment[]
): FlagLifecycleInfo {
  if (flag.archived) {
    return {
      state: 'archived',
      label: 'Archived',
      tooltip: 'Archived — flag is retired and read-only',
      dotClass: 'bg-slate-400 dark:bg-slate-500',
      badgeClass:
        'bg-slate-100/80 text-slate-600 border-slate-200/80 dark:bg-slate-800/70 dark:text-slate-400 dark:border-slate-700/80',
    };
  }

  const envByKey = new Map(environments.map((e) => [e.key, e]));
  const loadedEntries = Object.entries(flag.environments || {});

  const activeProdNames: string[] = [];
  const activeNonProdNames: string[] = [];

  for (const [envKey, cfg] of loadedEntries) {
    if (!cfg?.on) continue;
    const env = envByKey.get(envKey);
    const displayName = env?.name || envKey;
    if (isProductionEnv(envKey, env)) {
      activeProdNames.push(displayName);
    } else {
      activeNonProdNames.push(displayName);
    }
  }

  if (activeProdNames.length > 0) {
    return {
      state: 'production',
      label: 'Production',
      tooltip: `Live in ${activeProdNames.join(', ')}`,
      dotClass: 'bg-emerald-500 dark:bg-emerald-400',
      badgeClass:
        'bg-emerald-50/80 text-emerald-700 border-emerald-200/75 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60',
    };
  }

  if (activeNonProdNames.length > 0) {
    return {
      state: 'staging',
      label: 'Staging',
      tooltip: `Active in ${activeNonProdNames.join(', ')} — off in Production`,
      dotClass: 'bg-sky-500 dark:bg-sky-400',
      badgeClass:
        'bg-sky-50/80 text-sky-700 border-sky-200/75 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800/60',
    };
  }

  return {
    state: 'draft',
    label: 'Draft',
    tooltip: 'Draft — targeting is currently off across loaded environments',
    dotClass: 'bg-amber-500 dark:bg-amber-400',
    badgeClass:
      'bg-amber-50/80 text-amber-700 border-amber-200/75 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60',
  };
}
