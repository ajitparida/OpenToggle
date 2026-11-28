import type {
  FeatureFlag,
  FlagEnvironmentConfig,
  SemanticPatchInstruction,
  Variation,
  VariationValue,
} from '../types/launchdarkly';

export function slugifyKey(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function formatRelativeTime(ts?: number): string {
  if (!ts) return 'Never';
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'Just now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatExactTimestamp(ts?: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatShortDate(ts?: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateGroupHeading(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatTimeOfDay(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function getInitials(firstName?: string, lastName?: string, fallback?: string): string {
  const f = (firstName || '').trim();
  const l = (lastName || '').trim();
  if (f && l) return `${f[0]}${l[0]}`.toUpperCase();
  if (f) return f.slice(0, 2).toUpperCase();
  if (fallback) {
    const cleaned = fallback.split('@')[0].replace(/[^a-zA-Z0-9 ]/g, ' ').trim();
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    if (cleaned.length >= 2) return cleaned.slice(0, 2).toUpperCase();
  }
  return 'LD';
}

export function formatVariationValue(value: VariationValue): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return `"${value}"`;
  if (typeof value === 'number') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function getVariationLabel(variation: Variation | undefined, index: number): string {
  if (!variation) return `Variation ${index + 1}`;
  if (variation.name && variation.name.trim()) {
    return `${variation.name} (${formatVariationValue(variation.value)})`;
  }
  return formatVariationValue(variation.value);
}

export function getVariationColorDot(index: number): string {
  const palette = [
    '#38BDF8',
    '#F59E0B',
    '#8B5CF6',
    '#10B981',
    '#EC4899',
    '#405BFF',
  ];
  return palette[index % palette.length];
}

export function normalizeHexColor(color?: string): string {
  if (!color) return '#405BFF';
  const clean = color.replace(/^#/, '');
  return /^[0-9a-fA-F]{3,6}$/.test(clean) ? `#${clean}` : '#405BFF';
}

export function maskSecret(secret: string): string {
  if (!secret) return '••••••••';
  if (secret.length <= 12) return '••••••••••••';
  return `${secret.slice(0, 8)}••••••••••••${secret.slice(-4)}`;
}

/**
 * Computes human-readable change summary and LaunchDarkly Semantic Patch instructions
 * comparing an original environment targeting configuration to a modified draft.
 */
export function diffFlagEnvironmentConfig(
  flag: FeatureFlag,
  original: FlagEnvironmentConfig,
  draft: FlagEnvironmentConfig,
  isLiveMode: boolean
): {
  changesSummary: string[];
  instructions: SemanticPatchInstruction[];
} {
  const changesSummary: string[] = [];
  const instructions: SemanticPatchInstruction[] = [];

  const getVarId = (idx: number) => flag.variations[idx]?._id ?? flag.variations[0]?._id;
  const getVarName = (idx: number) => getVariationLabel(flag.variations[idx], idx);

  if (original.on !== draft.on) {
    changesSummary.push(draft.on ? 'Turn targeting ON' : 'Turn targeting OFF');
    instructions.push({ kind: draft.on ? 'turnFlagOn' : 'turnFlagOff' });
  }

  if (original.offVariation !== draft.offVariation) {
    changesSummary.push(`Set Off variation to ${getVarName(draft.offVariation)}`);
    instructions.push({
      kind: 'updateOffVariation',
      variationId: getVarId(draft.offVariation),
    });
  }

  if (JSON.stringify(original.fallthrough) !== JSON.stringify(draft.fallthrough)) {
    if (draft.fallthrough.variation !== undefined) {
      changesSummary.push(`Set Default rule to serve ${getVarName(draft.fallthrough.variation)}`);
      instructions.push({
        kind: 'updateFallthroughVariationOrRollout',
        variationId: getVarId(draft.fallthrough.variation),
      });
    } else if (draft.fallthrough.rollout) {
      const weights: Record<string, number> = {};
      const parts: string[] = [];
      for (const wv of draft.fallthrough.rollout.variations) {
        const vId = getVarId(wv.variation);
        if (vId) weights[vId] = wv.weight;
        parts.push(`${Math.round(wv.weight / 1000)}% ${flag.variations[wv.variation]?.name || formatVariationValue(flag.variations[wv.variation]?.value)}`);
      }
      changesSummary.push(`Set Default rule rollout: ${parts.join(' / ')}`);
      instructions.push({
        kind: 'updateFallthroughVariationOrRollout',
        rolloutWeights: weights,
        rolloutBucketBy: draft.fallthrough.rollout.bucketBy || 'key',
        rolloutContextKind: draft.fallthrough.rollout.contextKind || 'user',
      });
    }
  }

  if (JSON.stringify(original.prerequisites || []) !== JSON.stringify(draft.prerequisites || [])) {
    changesSummary.push(`Updated prerequisites (${draft.prerequisites.length} total)`);
    if (isLiveMode) {
      for (const p of original.prerequisites || []) {
        instructions.push({ kind: 'removePrerequisite', key: p.key });
      }
      for (const p of draft.prerequisites || []) {
        instructions.push({
          kind: 'addPrerequisite',
          key: p.key,
          variationId: getVarId(p.variation),
        });
      }
    } else {
      instructions.push({ kind: 'replacePrerequisites', prerequisites: draft.prerequisites });
    }
  }

  if (JSON.stringify(original.targets || []) !== JSON.stringify(draft.targets || [])) {
    const count = draft.targets.reduce((acc, t) => acc + t.values.length, 0);
    changesSummary.push(`Updated individual context targets (${count} target key${count === 1 ? '' : 's'})`);
    if (isLiveMode) {
      for (const t of original.targets || []) {
        if (t.values.length > 0) {
          instructions.push({
            kind: 'removeTargets',
            contextKind: t.contextKind || 'user',
            variationId: getVarId(t.variation),
            values: t.values,
          });
        }
      }
      for (const t of draft.targets || []) {
        if (t.values.length > 0) {
          instructions.push({
            kind: 'addTargets',
            contextKind: t.contextKind || 'user',
            variationId: getVarId(t.variation),
            values: t.values,
          });
        }
      }
    } else {
      instructions.push({ kind: 'replaceTargets', targets: draft.targets });
    }
  }

  if (JSON.stringify(original.rules || []) !== JSON.stringify(draft.rules || [])) {
    changesSummary.push(`Updated custom targeting rules (${draft.rules.length} rule${draft.rules.length === 1 ? '' : 's'})`);
    if (isLiveMode) {
      for (const r of original.rules || []) {
        if (r._id) {
          instructions.push({ kind: 'removeRule', ruleId: r._id });
        }
      }
      for (const r of draft.rules || []) {
        const base: SemanticPatchInstruction = {
          kind: 'addRule',
          description: r.description || '',
          clauses: r.clauses.map((c) => ({
            contextKind: c.contextKind || 'user',
            attribute: c.attribute,
            op: c.op,
            values: c.values,
            negate: c.negate,
          })),
        };
        if (r.variation !== undefined) {
          base.variationId = getVarId(r.variation);
        } else if (r.rollout) {
          const weights: Record<string, number> = {};
          for (const wv of r.rollout.variations) {
            const vId = getVarId(wv.variation);
            if (vId) weights[vId] = wv.weight;
          }
          base.rolloutWeights = weights;
          base.rolloutBucketBy = r.rollout.bucketBy || 'key';
          base.rolloutContextKind = r.rollout.contextKind || 'user';
        }
        instructions.push(base);
      }
    } else {
      instructions.push({ kind: 'replaceRules', rules: draft.rules });
    }
  }

  return { changesSummary, instructions };
}
