import type { AuditLogEntry, JsonPatchOp, SemanticPatchInstruction } from '../types/featureFlags';

export type DiffChangeKind = 'added' | 'removed' | 'changed';

export interface RolloutSlice {
  label: string;
  percent: number;
}

export interface StructuredDiffItem {
  id: string;
  kind: DiffChangeKind;
  path: string;
  label: string;
  category: string;
  before?: string;
  after?: string;
  rolloutDiff?: {
    before: RolloutSlice[];
    after: RolloutSlice[];
  };
  toggleDiff?: {
    before: boolean;
    after: boolean;
  };
}

export interface UnifiedDiffLine {
  type: 'context' | 'added' | 'removed' | 'hunk';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface SplitDiffCell {
  type: 'context' | 'removed' | 'added' | 'empty';
  text: string;
}

export interface SplitDiffRow {
  left: SplitDiffCell;
  right: SplitDiffCell;
}

export type SplitDiffBlock =
  | {
      kind: 'rows';
      id: string;
      rows: SplitDiffRow[];
    }
  | {
      kind: 'collapsed';
      id: string;
      position: 'above' | 'between' | 'below';
      collapsedKind?: 'unchanged' | 'added' | 'removed';
      rows: SplitDiffRow[];
    };

export interface AuditDiffResult {
  source: 'snapshots' | 'delta' | 'instructions' | 'summary';
  items: StructuredDiffItem[];
  unifiedLines: UnifiedDiffLine[];
  splitBlocks: SplitDiffBlock[];
  stats: {
    added: number;
    removed: number;
    changed: number;
  };
  hasSnapshots: boolean;
}

type PlainRecord = Record<string, unknown>;

const IGNORED_NOISE_KEYS = new Set([
  'version',
  '_version',
  'lastModified',
  'salt',
  'sel',
  '_links',
  '_site',
]);

const FIELD_LABEL_MAP: Record<string, { label: string; category: string }> = {
  on: { label: 'Targeting status', category: 'Targeting' },
  offVariation: { label: 'Off variation', category: 'Targeting' },
  fallthrough: { label: 'Default rule (fallthrough)', category: 'Targeting' },
  rules: { label: 'Targeting rules', category: 'Targeting' },
  targets: { label: 'Individual targets', category: 'Targeting' },
  contextTargets: { label: 'Context targets', category: 'Targeting' },
  prerequisites: { label: 'Prerequisites', category: 'Targeting' },
  variations: { label: 'Variations', category: 'Variations' },
  name: { label: 'Name', category: 'Settings' },
  description: { label: 'Description', category: 'Settings' },
  tags: { label: 'Tags', category: 'Settings' },
  temporary: { label: 'Flag lifecycle', category: 'Settings' },
  archived: { label: 'Archive status', category: 'Settings' },
  includeInSnippet: { label: 'Client-side snippet', category: 'SDK' },
  clientSideAvailability: { label: 'Client-side SDK availability', category: 'SDK' },
  requireComments: { label: 'Require comments', category: 'Environment' },
  confirmChanges: { label: 'Confirm changes', category: 'Environment' },
  critical: { label: 'Critical environment', category: 'Environment' },
  secureMode: { label: 'Secure mode', category: 'Environment' },
  defaultTtl: { label: 'Default TTL', category: 'Environment' },
  color: { label: 'Environment color', category: 'Environment' },
  included: { label: 'Included targets', category: 'Segment' },
  excluded: { label: 'Excluded targets', category: 'Segment' },
  includedContexts: { label: 'Included contexts', category: 'Segment' },
  excludedContexts: { label: 'Excluded contexts', category: 'Segment' },
  trackEvents: { label: 'Track events', category: 'Analytics' },
  trackEventsFallthrough: { label: 'Track fallthrough events', category: 'Analytics' },
};

function isPlainObject(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * LaunchDarkly REST API v2 returns `previousVersion` and `currentVersion` either
 * as parsed objects OR as JSON-encoded strings. Safely normalize both, treating
 * empty strings or empty `{}` objects as absent.
 */
export function parseVersionSnapshot(raw: unknown): unknown {
  if (raw === undefined || raw === null) return undefined;
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return trimmed;
      }
    } else {
      return trimmed;
    }
  }
  if (isPlainObject(parsed) && Object.keys(parsed).length === 0) {
    return undefined;
  }
  return parsed;
}

/**
 * Resolves previous and current version snapshots from an audit log entry,
 * supporting LaunchDarkly's canonical `previousVersion`/`currentVersion` as well
 * as alternate provider field names (`before`/`after`, `previous`/`current`).
 */
export function extractEntrySnapshots(entry: AuditLogEntry): {
  previous: unknown;
  current: unknown;
} {
  const rec = entry as unknown as PlainRecord;
  const previous = parseVersionSnapshot(
    entry.previousVersion ?? rec.before ?? rec.previous
  );
  const current = parseVersionSnapshot(
    entry.currentVersion ?? rec.after ?? rec.current
  );
  return { previous, current };
}

function extractTargetEnvKey(entry: AuditLogEntry): string | undefined {
  const candidates: string[] = [
    ...(entry.target?.resources || []),
    ...(entry.accesses?.map((a) => a.resource) || []),
  ];
  const parentRec = (entry as unknown as PlainRecord).parent;
  if (isPlainObject(parentRec) && typeof parentRec.resource === 'string') {
    candidates.push(parentRec.resource);
  }
  for (const res of candidates) {
    const match = res.match(/(?:^|:)env\/([^:;*]+)/);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

/**
 * Prevents unrelated environments (e.g. environments added or modified in separate events)
 * from appearing as phantom green additions when diffing an environment-scoped flag change.
 * If the target environment itself did not exist in the older snapshot, reconstructs its
 * exact pre-change baseline for known toggle/flag actions (e.g. `updateOn`).
 */
function normalizeFlagSnapshotsForEntry(
  entry: AuditLogEntry,
  prevSnap: unknown,
  currSnap: unknown
): { prev: unknown; curr: unknown } {
  if (!isPlainObject(currSnap) || !isPlainObject(currSnap.environments)) {
    return { prev: prevSnap, curr: currSnap };
  }

  const isCreation =
    /^created\b/i.test((entry.titleVerb || '').trim()) ||
    Boolean(entry.accesses?.some((a) => a.action === 'createFlag'));
  if (isCreation) {
    return { prev: prevSnap, curr: currSnap };
  }

  const targetEnvKey = extractTargetEnvKey(entry);
  if (!targetEnvKey) {
    return { prev: prevSnap, curr: currSnap };
  }

  const currEnvs = currSnap.environments as PlainRecord;
  const currEnv = currEnvs[targetEnvKey];
  if (!isPlainObject(currEnv)) {
    return { prev: prevSnap, curr: currSnap };
  }

  const prevEnvs =
    isPlainObject(prevSnap) && isPlainObject(prevSnap.environments)
      ? (prevSnap.environments as PlainRecord)
      : undefined;
  const rawPrevEnv =
    prevEnvs && isPlainObject(prevEnvs[targetEnvKey])
      ? (prevEnvs[targetEnvKey] as PlainRecord)
      : undefined;

  // Case 1: Preceding snapshot already has the target environment.
  // Keep its exact target environment state and sync non-target environments so
  // unrelated environments (added/changed in other events) never create extra green lines.
  if (rawPrevEnv && isPlainObject(prevSnap)) {
    const syncedEnvs: PlainRecord = {};
    for (const ek of Object.keys(currEnvs)) {
      syncedEnvs[ek] = ek === targetEnvKey ? rawPrevEnv : currEnvs[ek];
    }
    return {
      prev: { ...prevSnap, environments: syncedEnvs },
      curr: currSnap,
    };
  }

  // Case 2: Target environment did not exist in the preceding snapshot (e.g. the environment
  // was created after the flag) or previousVersion was absent. Reconstruct baseline for
  // deterministic environment actions so only the lines actually changed appear in red/green.
  const actions = new Set((entry.accesses || []).map((a) => a.action));
  const verb = (entry.titleVerb || '').toLowerCase();
  const synthPrevEnv: PlainRecord = { ...currEnv };
  let synthesized = false;

  if (
    (actions.has('updateOn') || /\bturned\s+(?:on|off)\b/.test(verb)) &&
    typeof currEnv.on === 'boolean'
  ) {
    synthPrevEnv.on = !currEnv.on;
    synthesized = true;
  }
  if (
    (actions.has('updateArchived') || /\b(archived|restored)\b/.test(verb)) &&
    typeof currEnv.archived === 'boolean'
  ) {
    synthPrevEnv.archived = !currEnv.archived;
    synthesized = true;
  }
  if (actions.has('updateTrackEvents') && typeof currEnv.trackEvents === 'boolean') {
    synthPrevEnv.trackEvents = !currEnv.trackEvents;
    synthesized = true;
  }
  if (
    actions.has('updateTrackEventsFallthrough') &&
    typeof currEnv.trackEventsFallthrough === 'boolean'
  ) {
    synthPrevEnv.trackEventsFallthrough = !currEnv.trackEventsFallthrough;
    synthesized = true;
  }

  if (synthesized) {
    if (typeof currEnv.version === 'number' && currEnv.version > 1) {
      synthPrevEnv.version = currEnv.version - 1;
    }
    if (typeof currEnv.lastModified === 'number') {
      const priorTimestamp =
        isPlainObject(prevSnap) &&
        typeof prevSnap.creationDate === 'number' &&
        prevSnap.creationDate < currEnv.lastModified
          ? prevSnap.creationDate
          : typeof currSnap.creationDate === 'number' &&
              currSnap.creationDate < currEnv.lastModified
            ? currSnap.creationDate
            : undefined;
      if (priorTimestamp !== undefined) {
        synthPrevEnv.lastModified = priorTimestamp;
      }
    }
    const basePrev = isPlainObject(prevSnap) ? prevSnap : currSnap;
    const syncedEnvs: PlainRecord = {};
    for (const ek of Object.keys(currEnvs)) {
      syncedEnvs[ek] = ek === targetEnvKey ? synthPrevEnv : currEnvs[ek];
    }
    return {
      prev: { ...basePrev, environments: syncedEnvs },
      curr: currSnap,
    };
  }

  // Even when we cannot invert the target environment's change, avoid flooding unrelated environments
  if (isPlainObject(prevSnap)) {
    const syncedEnvs: PlainRecord = {};
    for (const ek of Object.keys(currEnvs)) {
      if (ek !== targetEnvKey) {
        syncedEnvs[ek] = currEnvs[ek];
      }
    }
    return {
      prev: { ...prevSnap, environments: syncedEnvs },
      curr: currSnap,
    };
  }

  return { prev: prevSnap, curr: currSnap };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

interface VariationLookup {
  byIndex: Map<number, string>;
  byId: Map<string, string>;
}

function buildVariationLookup(...snapshots: unknown[]): VariationLookup {
  const byIndex = new Map<number, string>();
  const byId = new Map<string, string>();

  for (const snap of snapshots) {
    if (!isPlainObject(snap) || !Array.isArray(snap.variations)) continue;
    snap.variations.forEach((v, idx) => {
      if (!isPlainObject(v)) return;
      const displayName =
        typeof v.name === 'string' && v.name.trim()
          ? v.name.trim()
          : v.value !== undefined
            ? typeof v.value === 'string'
              ? v.value
              : JSON.stringify(v.value)
            : `Variation #${idx + 1}`;
      if (!byIndex.has(idx)) byIndex.set(idx, displayName);
      if (typeof v._id === 'string' && v._id && !byId.has(v._id)) {
        byId.set(v._id, displayName);
      }
    });
  }

  return { byIndex, byId };
}

function resolveVariationName(ref: unknown, lookup: VariationLookup): string {
  if (typeof ref === 'number') {
    return lookup.byIndex.get(ref) ?? `Variation #${ref + 1}`;
  }
  if (typeof ref === 'string') {
    return lookup.byId.get(ref) ?? ref;
  }
  return formatCompactValue(ref);
}

function weightToPercent(weight: number): number {
  const pct = weight > 100 ? weight / 1000 : weight;
  return Math.round(pct * 100) / 100;
}

function formatPercent(pct: number): string {
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

function extractRolloutSlices(rolloutObj: unknown, lookup: VariationLookup): RolloutSlice[] | null {
  if (!isPlainObject(rolloutObj)) return null;
  if (Array.isArray(rolloutObj.variations)) {
    const slices: RolloutSlice[] = [];
    for (const item of rolloutObj.variations) {
      if (!isPlainObject(item) || typeof item.weight !== 'number') continue;
      slices.push({
        label: resolveVariationName(item.variation, lookup),
        percent: weightToPercent(item.weight),
      });
    }
    return slices.length > 0 ? slices : null;
  }
  return null;
}

function extractRolloutWeightsMap(weights: unknown, lookup: VariationLookup): RolloutSlice[] | null {
  if (!isPlainObject(weights)) return null;
  const slices: RolloutSlice[] = [];
  for (const [varId, weight] of Object.entries(weights)) {
    if (typeof weight !== 'number') continue;
    slices.push({
      label: resolveVariationName(varId, lookup),
      percent: weightToPercent(weight),
    });
  }
  return slices.length > 0 ? slices : null;
}

function formatRolloutSummary(slices: RolloutSlice[]): string {
  return slices.map((s) => `${formatPercent(s.percent)} ${s.label}`).join(' · ');
}

function formatCompactValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value.length > 140 ? `${value.slice(0, 137)}…` : value;
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    if (value.every((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) {
      const joined = value.map(String).join(', ');
      return joined.length > 140 ? `${joined.slice(0, 137)}…` : joined;
    }
    return `${value.length} item${value.length === 1 ? '' : 's'}`;
  }
  const serialized = JSON.stringify(value);
  return serialized.length > 140 ? `${serialized.slice(0, 137)}…` : serialized;
}

function formatClause(clause: unknown): string {
  if (!isPlainObject(clause)) return formatCompactValue(clause);
  const attr = String(clause.attribute || 'attribute');
  const op = String(clause.op || 'in');
  const neg = clause.negate ? 'not ' : '';
  const vals = Array.isArray(clause.values) ? clause.values.map(String).join(', ') : '';
  return `${attr} ${neg}${op} [${vals}]`;
}

function formatRuleServe(rule: PlainRecord, lookup: VariationLookup): string {
  if (rule.variation !== undefined) {
    return resolveVariationName(rule.variation, lookup);
  }
  const slices = extractRolloutSlices(rule.rollout, lookup);
  if (slices) {
    return formatRolloutSummary(slices);
  }
  return 'Default';
}

function formatRuleSummary(rule: PlainRecord, lookup: VariationLookup): string {
  const desc = typeof rule.description === 'string' && rule.description.trim() ? `"${rule.description.trim()}" ` : '';
  const clauses = Array.isArray(rule.clauses) && rule.clauses.length > 0
    ? `IF ${rule.clauses.map(formatClause).join(' AND ')}`
    : 'IF (no clauses)';
  return `${desc}${clauses} → ${formatRuleServe(rule, lookup)}`;
}

function formatTargetSummary(targets: unknown, lookup: VariationLookup): string {
  if (!Array.isArray(targets) || targets.length === 0) return 'None';
  const parts: string[] = [];
  for (const t of targets) {
    if (!isPlainObject(t)) continue;
    const vals = Array.isArray(t.values) ? t.values.map(String) : [];
    if (vals.length === 0) continue;
    const ctxKind = typeof t.contextKind === 'string' && t.contextKind !== 'user' ? `${t.contextKind}: ` : '';
    const varName = resolveVariationName(t.variation, lookup);
    parts.push(`${varName} (${ctxKind}${vals.join(', ')})`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'None';
}

function humanizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

function formatPathLabel(path: string): { label: string; category: string } {
  const clean = path.replace(/^\//, '');
  const segments = clean.split(/[./]/).filter(Boolean);
  const last = segments[segments.length - 1] || clean;
  const known = FIELD_LABEL_MAP[last];
  if (known) return known;
  return {
    label: segments.map(humanizeKey).join(' · '),
    category: 'Change',
  };
}

function diffEnvironmentConfig(
  envKey: string | null,
  prevEnv: PlainRecord,
  currEnv: PlainRecord,
  lookup: VariationLookup,
  out: StructuredDiffItem[]
) {
  const envPrefix = envKey ? `${envKey} · ` : '';
  const pathPrefix = envKey ? `environments.${envKey}.` : '';

  // 1. Targeting on/off
  if (typeof prevEnv.on === 'boolean' && typeof currEnv.on === 'boolean' && prevEnv.on !== currEnv.on) {
    out.push({
      id: `${pathPrefix}on`,
      kind: 'changed',
      path: `${pathPrefix}on`,
      label: `${envPrefix}Targeting status`,
      category: 'Targeting',
      before: prevEnv.on ? 'ON' : 'OFF',
      after: currEnv.on ? 'ON' : 'OFF',
      toggleDiff: { before: prevEnv.on, after: currEnv.on },
    });
  }

  // 2. Off variation
  if (prevEnv.offVariation !== currEnv.offVariation && (prevEnv.offVariation !== undefined || currEnv.offVariation !== undefined)) {
    out.push({
      id: `${pathPrefix}offVariation`,
      kind: prevEnv.offVariation === undefined ? 'added' : currEnv.offVariation === undefined ? 'removed' : 'changed',
      path: `${pathPrefix}offVariation`,
      label: `${envPrefix}Off variation`,
      category: 'Targeting',
      before: prevEnv.offVariation !== undefined ? resolveVariationName(prevEnv.offVariation, lookup) : undefined,
      after: currEnv.offVariation !== undefined ? resolveVariationName(currEnv.offVariation, lookup) : undefined,
    });
  }

  // 3. Fallthrough (default rule)
  if (!deepEqual(prevEnv.fallthrough, currEnv.fallthrough)) {
    const prevFt = isPlainObject(prevEnv.fallthrough) ? prevEnv.fallthrough : {};
    const currFt = isPlainObject(currEnv.fallthrough) ? currEnv.fallthrough : {};
    const prevSlices = extractRolloutSlices(prevFt.rollout, lookup);
    const currSlices = extractRolloutSlices(currFt.rollout, lookup);

    const beforeStr = prevSlices
      ? formatRolloutSummary(prevSlices)
      : prevFt.variation !== undefined
        ? resolveVariationName(prevFt.variation, lookup)
        : formatCompactValue(prevEnv.fallthrough);
    const afterStr = currSlices
      ? formatRolloutSummary(currSlices)
      : currFt.variation !== undefined
        ? resolveVariationName(currFt.variation, lookup)
        : formatCompactValue(currEnv.fallthrough);

    out.push({
      id: `${pathPrefix}fallthrough`,
      kind: prevEnv.fallthrough === undefined ? 'added' : currEnv.fallthrough === undefined ? 'removed' : 'changed',
      path: `${pathPrefix}fallthrough`,
      label: `${envPrefix}Default rule (fallthrough)`,
      category: prevSlices || currSlices ? 'Rollout' : 'Targeting',
      before: prevEnv.fallthrough !== undefined ? beforeStr : undefined,
      after: currEnv.fallthrough !== undefined ? afterStr : undefined,
      rolloutDiff: prevSlices && currSlices ? { before: prevSlices, after: currSlices } : undefined,
    });
  }

  // 4. Targeting rules
  if (!deepEqual(prevEnv.rules, currEnv.rules)) {
    const prevRules = Array.isArray(prevEnv.rules) ? (prevEnv.rules.filter(isPlainObject) as PlainRecord[]) : [];
    const currRules = Array.isArray(currEnv.rules) ? (currEnv.rules.filter(isPlainObject) as PlainRecord[]) : [];

    const prevById = new Map<string, { rule: PlainRecord; index: number }>();
    prevRules.forEach((r, idx) => {
      const id = typeof r._id === 'string' && r._id ? r._id : `idx_${idx}`;
      prevById.set(id, { rule: r, index: idx });
    });

    const currById = new Map<string, { rule: PlainRecord; index: number }>();
    currRules.forEach((r, idx) => {
      const id = typeof r._id === 'string' && r._id ? r._id : `idx_${idx}`;
      currById.set(id, { rule: r, index: idx });
    });

    // Added or modified rules
    for (const [id, { rule: currRule, index }] of currById.entries()) {
      const prevMatch = prevById.get(id);
      const ruleTitle =
        typeof currRule.description === 'string' && currRule.description.trim()
          ? currRule.description.trim()
          : `Rule #${index + 1}`;

      if (!prevMatch) {
        out.push({
          id: `${pathPrefix}rules.add.${id}`,
          kind: 'added',
          path: `${pathPrefix}rules[${index}]`,
          label: `${envPrefix}${ruleTitle}`,
          category: 'Rule',
          after: formatRuleSummary(currRule, lookup),
        });
      } else if (!deepEqual(prevMatch.rule, currRule)) {
        const prevRule = prevMatch.rule;
        // Check rollout diff specifically
        const prevSlices = extractRolloutSlices(prevRule.rollout, lookup);
        const currSlices = extractRolloutSlices(currRule.rollout, lookup);

        if (!deepEqual(prevRule.rollout, currRule.rollout) && prevSlices && currSlices) {
          out.push({
            id: `${pathPrefix}rules.${id}.rollout`,
            kind: 'changed',
            path: `${pathPrefix}rules[${index}].rollout`,
            label: `${envPrefix}${ruleTitle} · Rollout`,
            category: 'Rollout',
            before: formatRolloutSummary(prevSlices),
            after: formatRolloutSummary(currSlices),
            rolloutDiff: { before: prevSlices, after: currSlices },
          });
        } else if (prevRule.variation !== currRule.variation || !deepEqual(prevRule.rollout, currRule.rollout)) {
          out.push({
            id: `${pathPrefix}rules.${id}.serve`,
            kind: 'changed',
            path: `${pathPrefix}rules[${index}]`,
            label: `${envPrefix}${ruleTitle} · Served variation`,
            category: 'Rule',
            before: formatRuleServe(prevRule, lookup),
            after: formatRuleServe(currRule, lookup),
          });
        }

        if (!deepEqual(prevRule.clauses, currRule.clauses)) {
          const prevClauses = Array.isArray(prevRule.clauses) ? prevRule.clauses.map(formatClause).join(' AND ') : 'None';
          const currClauses = Array.isArray(currRule.clauses) ? currRule.clauses.map(formatClause).join(' AND ') : 'None';
          out.push({
            id: `${pathPrefix}rules.${id}.clauses`,
            kind: 'changed',
            path: `${pathPrefix}rules[${index}].clauses`,
            label: `${envPrefix}${ruleTitle} · Conditions`,
            category: 'Rule',
            before: prevClauses || 'None',
            after: currClauses || 'None',
          });
        }

        if (prevRule.description !== currRule.description) {
          out.push({
            id: `${pathPrefix}rules.${id}.description`,
            kind: 'changed',
            path: `${pathPrefix}rules[${index}].description`,
            label: `${envPrefix}Rule #${index + 1} · Name`,
            category: 'Rule',
            before: String(prevRule.description || 'Untitled'),
            after: String(currRule.description || 'Untitled'),
          });
        }
      }
    }

    // Removed rules
    for (const [id, { rule: prevRule, index }] of prevById.entries()) {
      if (!currById.has(id)) {
        const ruleTitle =
          typeof prevRule.description === 'string' && prevRule.description.trim()
            ? prevRule.description.trim()
            : `Rule #${index + 1}`;
        out.push({
          id: `${pathPrefix}rules.rem.${id}`,
          kind: 'removed',
          path: `${pathPrefix}rules[${index}]`,
          label: `${envPrefix}${ruleTitle}`,
          category: 'Rule',
          before: formatRuleSummary(prevRule, lookup),
        });
      }
    }
  }

  // 5. Individual targets (targets / contextTargets)
  for (const field of ['targets', 'contextTargets'] as const) {
    if (!deepEqual(prevEnv[field], currEnv[field])) {
      const prevArr = Array.isArray(prevEnv[field]) ? (prevEnv[field].filter(isPlainObject) as PlainRecord[]) : [];
      const currArr = Array.isArray(currEnv[field]) ? (currEnv[field].filter(isPlainObject) as PlainRecord[]) : [];

      const collectMap = (arr: PlainRecord[]) => {
        const map = new Map<string, Set<string>>();
        for (const item of arr) {
          const ctxKind = typeof item.contextKind === 'string' ? item.contextKind : 'user';
          const varName = resolveVariationName(item.variation, lookup);
          const groupKey = `${ctxKind}:::${varName}`;
          const vals = Array.isArray(item.values) ? item.values.map(String) : [];
          if (!map.has(groupKey)) map.set(groupKey, new Set());
          for (const v of vals) map.get(groupKey)!.add(v);
        }
        return map;
      };

      const prevMap = collectMap(prevArr);
      const currMap = collectMap(currArr);
      const allKeys = new Set([...prevMap.keys(), ...currMap.keys()]);

      let emittedPerTarget = false;
      for (const gk of allKeys) {
        const [ctxKind, varName] = gk.split(':::');
        const pSet = prevMap.get(gk) || new Set<string>();
        const cSet = currMap.get(gk) || new Set<string>();
        const added = [...cSet].filter((v) => !pSet.has(v));
        const removed = [...pSet].filter((v) => !cSet.has(v));
        if (added.length > 0) {
          emittedPerTarget = true;
          out.push({
            id: `${pathPrefix}${field}.add.${gk}`,
            kind: 'added',
            path: `${pathPrefix}${field}`,
            label: `${envPrefix}Individual ${ctxKind} target → ${varName}`,
            category: 'Targets',
            after: added.join(', '),
          });
        }
        if (removed.length > 0) {
          emittedPerTarget = true;
          out.push({
            id: `${pathPrefix}${field}.rem.${gk}`,
            kind: 'removed',
            path: `${pathPrefix}${field}`,
            label: `${envPrefix}Individual ${ctxKind} target → ${varName}`,
            category: 'Targets',
            before: removed.join(', '),
          });
        }
      }

      if (!emittedPerTarget) {
        out.push({
          id: `${pathPrefix}${field}`,
          kind: 'changed',
          path: `${pathPrefix}${field}`,
          label: `${envPrefix}Individual targets`,
          category: 'Targets',
          before: formatTargetSummary(prevEnv[field], lookup),
          after: formatTargetSummary(currEnv[field], lookup),
        });
      }
    }
  }

  // 6. Prerequisites
  if (!deepEqual(prevEnv.prerequisites, currEnv.prerequisites)) {
    const prevPrereqs = Array.isArray(prevEnv.prerequisites) ? (prevEnv.prerequisites.filter(isPlainObject) as PlainRecord[]) : [];
    const currPrereqs = Array.isArray(currEnv.prerequisites) ? (currEnv.prerequisites.filter(isPlainObject) as PlainRecord[]) : [];
    const prevKeys = new Map(prevPrereqs.map((p) => [String(p.key), p]));
    const currKeys = new Map(currPrereqs.map((p) => [String(p.key), p]));

    for (const [k, p] of currKeys.entries()) {
      const old = prevKeys.get(k);
      if (!old) {
        out.push({
          id: `${pathPrefix}prereq.add.${k}`,
          kind: 'added',
          path: `${pathPrefix}prerequisites`,
          label: `${envPrefix}Prerequisite`,
          category: 'Targeting',
          after: `${k} (variation #${Number(p.variation ?? 0) + 1})`,
        });
      } else if (!deepEqual(old, p)) {
        out.push({
          id: `${pathPrefix}prereq.chg.${k}`,
          kind: 'changed',
          path: `${pathPrefix}prerequisites`,
          label: `${envPrefix}Prerequisite · ${k}`,
          category: 'Targeting',
          before: `variation #${Number(old.variation ?? 0) + 1}`,
          after: `variation #${Number(p.variation ?? 0) + 1}`,
        });
      }
    }
    for (const [k, old] of prevKeys.entries()) {
      if (!currKeys.has(k)) {
        out.push({
          id: `${pathPrefix}prereq.rem.${k}`,
          kind: 'removed',
          path: `${pathPrefix}prerequisites`,
          label: `${envPrefix}Prerequisite`,
          category: 'Targeting',
          before: `${k} (variation #${Number(old.variation ?? 0) + 1})`,
        });
      }
    }
  }
}

function diffGenericObjects(
  prevObj: PlainRecord,
  currObj: PlainRecord,
  prefix: string,
  lookup: VariationLookup,
  out: StructuredDiffItem[],
  depth = 0
) {
  const allKeys = Array.from(new Set([...Object.keys(prevObj), ...Object.keys(currObj)]));

  for (const key of allKeys) {
    if (IGNORED_NOISE_KEYS.has(key)) continue;
    const prevVal = prevObj[key];
    const currVal = currObj[key];
    if (deepEqual(prevVal, currVal)) continue;

    const fullPath = prefix ? `${prefix}.${key}` : key;

    // Special handling for flag environments map
    if (key === 'environments' && (isPlainObject(prevVal) || isPlainObject(currVal))) {
      const pEnvs = isPlainObject(prevVal) ? prevVal : {};
      const cEnvs = isPlainObject(currVal) ? currVal : {};
      const envKeys = Array.from(new Set([...Object.keys(pEnvs), ...Object.keys(cEnvs)]));
      for (const ek of envKeys) {
        const pe = pEnvs[ek];
        const ce = cEnvs[ek];
        if (deepEqual(pe, ce)) continue;
        if (isPlainObject(pe) && isPlainObject(ce)) {
          diffEnvironmentConfig(ek, pe, ce, lookup, out);
        } else {
          out.push({
            id: `environments.${ek}`,
            kind: pe === undefined ? 'added' : ce === undefined ? 'removed' : 'changed',
            path: `environments.${ek}`,
            label: `Environment · ${ek}`,
            category: 'Environment',
            before: pe !== undefined ? formatCompactValue(pe) : undefined,
            after: ce !== undefined ? formatCompactValue(ce) : undefined,
          });
        }
      }
      continue;
    }

    // Special handling for string arrays like tags, included, excluded
    if (
      (key === 'tags' || key === 'included' || key === 'excluded') &&
      (Array.isArray(prevVal) || Array.isArray(currVal))
    ) {
      const pList = Array.isArray(prevVal) ? prevVal.map(String) : [];
      const cList = Array.isArray(currVal) ? currVal.map(String) : [];
      const added = cList.filter((x) => !pList.includes(x));
      const removed = pList.filter((x) => !cList.includes(x));
      const meta = FIELD_LABEL_MAP[key] || { label: humanizeKey(key), category: 'Settings' };

      if (added.length > 0 && removed.length === 0) {
        out.push({
          id: `${fullPath}.add`,
          kind: 'added',
          path: fullPath,
          label: meta.label,
          category: meta.category,
          after: added.join(', '),
        });
      } else if (removed.length > 0 && added.length === 0) {
        out.push({
          id: `${fullPath}.rem`,
          kind: 'removed',
          path: fullPath,
          label: meta.label,
          category: meta.category,
          before: removed.join(', '),
        });
      } else {
        out.push({
          id: fullPath,
          kind: 'changed',
          path: fullPath,
          label: meta.label,
          category: meta.category,
          before: pList.length > 0 ? pList.join(', ') : 'None',
          after: cList.length > 0 ? cList.join(', ') : 'None',
        });
      }
      continue;
    }

    // Special handling for variations array
    if (key === 'variations' && (Array.isArray(prevVal) || Array.isArray(currVal))) {
      const pVars = Array.isArray(prevVal) ? (prevVal.filter(isPlainObject) as PlainRecord[]) : [];
      const cVars = Array.isArray(currVal) ? (currVal.filter(isPlainObject) as PlainRecord[]) : [];
      const maxLen = Math.max(pVars.length, cVars.length);
      for (let i = 0; i < maxLen; i += 1) {
        const pv = pVars[i];
        const cv = cVars[i];
        if (deepEqual(pv, cv)) continue;
        const fmtVar = (v?: PlainRecord) => {
          if (!v) return undefined;
          const name = typeof v.name === 'string' && v.name ? `${v.name} ` : '';
          return `${name}(${formatCompactValue(v.value)})`;
        };
        out.push({
          id: `${fullPath}[${i}]`,
          kind: !pv ? 'added' : !cv ? 'removed' : 'changed',
          path: `${fullPath}[${i}]`,
          label: `Variation #${i + 1}`,
          category: 'Variations',
          before: fmtVar(pv),
          after: fmtVar(cv),
        });
      }
      continue;
    }

    // Recurse into nested plain objects up to depth 2
    if (isPlainObject(prevVal) && isPlainObject(currVal) && depth < 2) {
      diffGenericObjects(prevVal, currVal, fullPath, lookup, out, depth + 1);
      continue;
    }

    const meta = FIELD_LABEL_MAP[key] || formatPathLabel(fullPath);
    const kind: DiffChangeKind = prevVal === undefined ? 'added' : currVal === undefined ? 'removed' : 'changed';

    const item: StructuredDiffItem = {
      id: fullPath,
      kind,
      path: fullPath,
      label: prefix && !FIELD_LABEL_MAP[key] ? formatPathLabel(fullPath).label : meta.label,
      category: meta.category,
      before: prevVal !== undefined ? formatCompactValue(prevVal) : undefined,
      after: currVal !== undefined ? formatCompactValue(currVal) : undefined,
    };

    if (typeof prevVal === 'boolean' && typeof currVal === 'boolean') {
      item.toggleDiff = { before: prevVal, after: currVal };
      if (key === 'temporary') {
        item.before = prevVal ? 'Temporary' : 'Permanent';
        item.after = currVal ? 'Temporary' : 'Permanent';
      } else if (key === 'archived') {
        item.before = prevVal ? 'Archived' : 'Active';
        item.after = currVal ? 'Archived' : 'Active';
      } else {
        item.before = prevVal ? 'Enabled' : 'Disabled';
        item.after = currVal ? 'Enabled' : 'Disabled';
      }
    }

    out.push(item);
  }
}

/**
 * Aligns object key ordering in `curr` to match `prev` (keeping natural order and appending
 * newly added keys) so JSON.stringify never produces spurious diffs from reordered object keys.
 */
function alignKeyOrder(prev: unknown, curr: unknown): unknown {
  if (Array.isArray(prev) && Array.isArray(curr)) {
    return curr.map((item, idx) => (idx < prev.length ? alignKeyOrder(prev[idx], item) : item));
  }
  if (isPlainObject(prev) && isPlainObject(curr)) {
    const ordered: PlainRecord = {};
    for (const key of Object.keys(prev)) {
      if (Object.prototype.hasOwnProperty.call(curr, key)) {
        ordered[key] = alignKeyOrder(prev[key], curr[key]);
      }
    }
    for (const key of Object.keys(curr)) {
      if (!Object.prototype.hasOwnProperty.call(ordered, key)) {
        ordered[key] = curr[key];
      }
    }
    return ordered;
  }
  return curr;
}

/**
 * Myers O(ND) line diff algorithm. Handles multi-thousand-line LaunchDarkly flag JSON
 * snapshots in <1ms when only a handful of lines changed, highlighting ONLY actual diffs.
 */
function myersLineDiff(
  a: string[],
  b: string[],
  lineOffsetA: number,
  lineOffsetB: number
): UnifiedDiffLine[] {
  const n = a.length;
  const m = b.length;
  const maxD = n + m;
  const MAX_SEARCH_D = 1200;
  const limitD = Math.min(maxD, MAX_SEARCH_D);

  const vOffset = limitD;
  let v = new Int32Array(2 * limitD + 1);
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= limitD; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[vOffset + k - 1] < v[vOffset + k + 1])) {
        x = v[vOffset + k + 1];
      } else {
        x = v[vOffset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[vOffset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }

  // Fallback only if two files differ in >1,200 distinct edits
  if (foundD === -1) {
    const out: UnifiedDiffLine[] = [];
    for (let i = 0; i < n; i += 1) {
      out.push({ type: 'removed', text: a[i], oldLine: lineOffsetA + i + 1 });
    }
    for (let j = 0; j < m; j += 1) {
      out.push({ type: 'added', text: b[j], newLine: lineOffsetB + j + 1 });
    }
    return out;
  }

  // Backtrack trace to recover exact edit script
  const reversed: UnifiedDiffLine[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d -= 1) {
    const prevV = trace[d];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && prevV[vOffset + k - 1] < prevV[vOffset + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }

    const prevX = prevV[vOffset + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      reversed.push({
        type: 'context',
        text: a[x],
        oldLine: lineOffsetA + x + 1,
        newLine: lineOffsetB + y + 1,
      });
    }

    if (x === prevX) {
      y -= 1;
      reversed.push({ type: 'added', text: b[y], newLine: lineOffsetB + y + 1 });
    } else {
      x -= 1;
      reversed.push({ type: 'removed', text: a[x], oldLine: lineOffsetA + x + 1 });
    }
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    reversed.push({
      type: 'context',
      text: a[x],
      oldLine: lineOffsetA + x + 1,
      newLine: lineOffsetB + y + 1,
    });
  }

  reversed.reverse();
  return reversed;
}

/**
 * Computes exact line-by-line diff between two pretty-printed JSON snapshots.
 * Aligns key order, trims identical prefix/suffix lines, and runs Myers O(ND) diff on the middle.
 */
function computeRawLineDiff(prevObj: unknown, currObj: unknown): UnifiedDiffLine[] {
  const alignedCurr = prevObj !== undefined && currObj !== undefined ? alignKeyOrder(prevObj, currObj) : currObj;
  const prevLines = prevObj !== undefined ? JSON.stringify(prevObj, null, 2).split('\n') : [];
  const currLines = alignedCurr !== undefined ? JSON.stringify(alignedCurr, null, 2).split('\n') : [];

  const totalPrev = prevLines.length;
  const totalCurr = currLines.length;

  // Trim identical leading lines
  let prefix = 0;
  const minLen = Math.min(totalPrev, totalCurr);
  while (prefix < minLen && prevLines[prefix] === currLines[prefix]) {
    prefix += 1;
  }

  // Trim identical trailing lines (without overlapping prefix)
  let suffix = 0;
  while (
    suffix < totalPrev - prefix &&
    suffix < totalCurr - prefix &&
    prevLines[totalPrev - 1 - suffix] === currLines[totalCurr - 1 - suffix]
  ) {
    suffix += 1;
  }

  const raw: UnifiedDiffLine[] = [];
  for (let p = 0; p < prefix; p += 1) {
    raw.push({ type: 'context', text: prevLines[p], oldLine: p + 1, newLine: p + 1 });
  }

  const midPrev = prevLines.slice(prefix, totalPrev - suffix);
  const midCurr = currLines.slice(prefix, totalCurr - suffix);

  if (midPrev.length === 0 && midCurr.length > 0) {
    for (let j = 0; j < midCurr.length; j += 1) {
      raw.push({ type: 'added', text: midCurr[j], newLine: prefix + j + 1 });
    }
  } else if (midCurr.length === 0 && midPrev.length > 0) {
    for (let i = 0; i < midPrev.length; i += 1) {
      raw.push({ type: 'removed', text: midPrev[i], oldLine: prefix + i + 1 });
    }
  } else if (midPrev.length > 0 && midCurr.length > 0) {
    const midDiff = myersLineDiff(midPrev, midCurr, prefix, prefix);
    for (const line of midDiff) {
      raw.push(line);
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const prevIdx = totalPrev - suffix + s;
    const currIdx = totalCurr - suffix + s;
    raw.push({
      type: 'context',
      text: prevLines[prevIdx],
      oldLine: prevIdx + 1,
      newLine: currIdx + 1,
    });
  }

  return raw;
}

/**
 * Pairs raw diff lines into side-by-side SplitDiffRow entries and collapses unchanged stretches
 * into clickable expandable blocks (matching LaunchDarkly's native Change History diff UI).
 */
function buildSplitBlocksFromRaw(
  raw: UnifiedDiffLine[],
  contextAbove = 2,
  contextBelow = 3
): SplitDiffBlock[] {
  if (raw.length === 0) return [];

  // Pair consecutive removed + added runs side-by-side
  const paired: Array<{ row: SplitDiffRow; isChanged: boolean }> = [];
  let idx = 0;
  while (idx < raw.length) {
    const line = raw[idx];
    if (line.type === 'context') {
      paired.push({
        isChanged: false,
        row: {
          left: { type: 'context', text: line.text },
          right: { type: 'context', text: line.text },
        },
      });
      idx += 1;
    } else {
      const removedRun: string[] = [];
      const addedRun: string[] = [];
      while (idx < raw.length && raw[idx].type !== 'context') {
        if (raw[idx].type === 'removed') removedRun.push(raw[idx].text);
        else if (raw[idx].type === 'added') addedRun.push(raw[idx].text);
        idx += 1;
      }
      const maxRun = Math.max(removedRun.length, addedRun.length);
      for (let k = 0; k < maxRun; k += 1) {
        paired.push({
          isChanged: true,
          row: {
            left:
              k < removedRun.length
                ? { type: 'removed', text: removedRun[k] }
                : { type: 'empty', text: '' },
            right:
              k < addedRun.length
                ? { type: 'added', text: addedRun[k] }
                : { type: 'empty', text: '' },
          },
        });
      }
    }
  }

  const hasAnyChange = paired.some((p) => p.isChanged);
  if (!hasAnyChange) {
    return [{ kind: 'rows', id: 'all_context', rows: paired.map((p) => p.row) }];
  }

  // If every single row is an addition (brand-new creation) or every row is a removal
  // (deletion), fold the tail beyond a compact preview so 150+ lines don't flood the UI.
  const allAdded = paired.every((p) => p.row.left.type === 'empty' && p.row.right.type === 'added');
  const allRemoved = paired.every((p) => p.row.left.type === 'removed' && p.row.right.type === 'empty');
  const SINGLE_SIDE_PREVIEW_LINES = 16;
  if ((allAdded || allRemoved) && paired.length > SINGLE_SIDE_PREVIEW_LINES + 6) {
    return [
      {
        kind: 'rows',
        id: 'rows_0',
        rows: paired.slice(0, SINGLE_SIDE_PREVIEW_LINES).map((p) => p.row),
      },
      {
        kind: 'collapsed',
        id: 'hunk_1',
        position: 'below',
        collapsedKind: allAdded ? 'added' : 'removed',
        rows: paired.slice(SINGLE_SIDE_PREVIEW_LINES).map((p) => p.row),
      },
    ];
  }

  const keep = new Array<boolean>(paired.length).fill(false);
  for (let i = 0; i < paired.length; i += 1) {
    if (paired[i].isChanged) {
      const start = Math.max(0, i - contextAbove);
      const end = Math.min(paired.length - 1, i + contextBelow);
      for (let k = start; k <= end; k += 1) keep[k] = true;
    }
  }

  // Keep small 1-3 line unchanged gaps inline so adjacent changes stay connected cleanly
  let gapStart = -1;
  for (let i = 0; i <= paired.length; i += 1) {
    const hidden = i < paired.length && !keep[i];
    if (hidden && gapStart === -1) {
      gapStart = i;
    } else if (!hidden && gapStart !== -1) {
      if (i - gapStart <= 3) {
        for (let k = gapStart; k < i; k += 1) keep[k] = true;
      }
      gapStart = -1;
    }
  }

  const blocks: SplitDiffBlock[] = [];
  let cursor = 0;
  let blockSeq = 0;
  while (cursor < paired.length) {
    if (keep[cursor]) {
      const rows: SplitDiffRow[] = [];
      while (cursor < paired.length && keep[cursor]) {
        rows.push(paired[cursor].row);
        cursor += 1;
      }
      blocks.push({ kind: 'rows', id: `rows_${blockSeq++}`, rows });
    } else {
      const startIdx = cursor;
      const rows: SplitDiffRow[] = [];
      while (cursor < paired.length && !keep[cursor]) {
        rows.push(paired[cursor].row);
        cursor += 1;
      }
      const position: 'above' | 'between' | 'below' =
        startIdx === 0 ? 'above' : cursor === paired.length ? 'below' : 'between';
      blocks.push({ kind: 'collapsed', id: `hunk_${blockSeq++}`, position, rows });
    }
  }

  return blocks;
}

function buildCompactUnifiedFromRaw(raw: UnifiedDiffLine[], contextRadius = 2): UnifiedDiffLine[] {
  const keep = new Array<boolean>(raw.length).fill(false);
  let hasAnyChange = false;
  for (let idx = 0; idx < raw.length; idx += 1) {
    if (raw[idx].type !== 'context') {
      hasAnyChange = true;
      const start = Math.max(0, idx - contextRadius);
      const end = Math.min(raw.length - 1, idx + contextRadius);
      for (let k = start; k <= end; k += 1) keep[k] = true;
    }
  }
  if (!hasAnyChange) return raw.slice(0, 40);

  const compacted: UnifiedDiffLine[] = [];
  let skipping = false;
  let skippedCount = 0;
  for (let idx = 0; idx < raw.length; idx += 1) {
    if (keep[idx]) {
      if (skipping) {
        compacted.push({
          type: 'hunk',
          text: `··· ${skippedCount} unchanged line${skippedCount === 1 ? '' : 's'} hidden ···`,
        });
        skipping = false;
        skippedCount = 0;
      }
      compacted.push(raw[idx]);
    } else {
      skipping = true;
      skippedCount += 1;
    }
  }
  if (skipping && skippedCount > 0) {
    compacted.push({
      type: 'hunk',
      text: `··· ${skippedCount} unchanged line${skippedCount === 1 ? '' : 's'} hidden ···`,
    });
  }
  return compacted;
}

function diffFromJsonPatch(patch: JsonPatchOp[]): {
  items: StructuredDiffItem[];
  unifiedLines: UnifiedDiffLine[];
  splitBlocks: SplitDiffBlock[];
} {
  const items: StructuredDiffItem[] = [];
  const unifiedLines: UnifiedDiffLine[] = [];
  const rows: SplitDiffRow[] = [];

  patch.forEach((op, idx) => {
    const meta = formatPathLabel(op.path);
    const kind: DiffChangeKind =
      op.op === 'add' ? 'added' : op.op === 'remove' ? 'removed' : 'changed';
    const valStr = op.value !== undefined ? formatCompactValue(op.value) : undefined;

    items.push({
      id: `patch_${idx}_${op.path}`,
      kind,
      path: op.path,
      label: meta.label,
      category: meta.category,
      before: kind === 'removed' ? valStr || 'Previously set' : undefined,
      after: kind !== 'removed' ? valStr : undefined,
    });

    const lineVal = op.value !== undefined ? JSON.stringify(op.value) : '';
    const fieldName = op.path.replace(/^\//, '');
    if (op.op === 'remove') {
      unifiedLines.push({ type: 'removed', text: `"${fieldName}"`, oldLine: idx + 1 });
      rows.push({
        left: { type: 'removed', text: `"${fieldName}": (removed)` },
        right: { type: 'empty', text: '' },
      });
    } else if (op.op === 'add') {
      unifiedLines.push({ type: 'added', text: `"${fieldName}": ${lineVal}`, newLine: idx + 1 });
      rows.push({
        left: { type: 'empty', text: '' },
        right: { type: 'added', text: `"${fieldName}": ${lineVal}` },
      });
    } else {
      unifiedLines.push({ type: 'added', text: `"${fieldName}": ${lineVal}`, newLine: idx + 1 });
      rows.push({
        left: { type: 'empty', text: '' },
        right: { type: 'added', text: `"${fieldName}": ${lineVal}` },
      });
    }
  });

  return {
    items,
    unifiedLines,
    splitBlocks: rows.length > 0 ? [{ kind: 'rows', id: 'patch_rows', rows }] : [],
  };
}

function diffFromInstructions(instructions: SemanticPatchInstruction[]): {
  items: StructuredDiffItem[];
  unifiedLines: UnifiedDiffLine[];
  splitBlocks: SplitDiffBlock[];
} {
  const items: StructuredDiffItem[] = [];
  const unifiedLines: UnifiedDiffLine[] = [];
  const rows: SplitDiffRow[] = [];
  const emptyLookup: VariationLookup = { byIndex: new Map(), byId: new Map() };

  instructions.forEach((inst, idx) => {
    const kind = inst.kind || 'update';
    switch (kind) {
      case 'turnFlagOn':
        items.push({
          id: `inst_${idx}_on`,
          kind: 'changed',
          path: 'on',
          label: 'Targeting status',
          category: 'Targeting',
          before: 'OFF',
          after: 'ON',
          toggleDiff: { before: false, after: true },
        });
        unifiedLines.push({ type: 'removed', text: '"on": false', oldLine: idx + 1 });
        unifiedLines.push({ type: 'added', text: '"on": true', newLine: idx + 1 });
        rows.push({
          left: { type: 'removed', text: '  "on": false' },
          right: { type: 'added', text: '  "on": true' },
        });
        break;
      case 'turnFlagOff':
        items.push({
          id: `inst_${idx}_off`,
          kind: 'changed',
          path: 'on',
          label: 'Targeting status',
          category: 'Targeting',
          before: 'ON',
          after: 'OFF',
          toggleDiff: { before: true, after: false },
        });
        unifiedLines.push({ type: 'removed', text: '"on": true', oldLine: idx + 1 });
        unifiedLines.push({ type: 'added', text: '"on": false', newLine: idx + 1 });
        rows.push({
          left: { type: 'removed', text: '  "on": true' },
          right: { type: 'added', text: '  "on": false' },
        });
        break;
      case 'updateRuleVariationOrRollout':
      case 'updateFallthroughVariationOrRollout': {
        const slices = extractRolloutWeightsMap(inst.rolloutWeights, emptyLookup);
        const label =
          kind === 'updateFallthroughVariationOrRollout'
            ? 'Default rule (fallthrough)'
            : `Targeting rule${inst.ruleId ? ` (${String(inst.ruleId)})` : ''}`;
        items.push({
          id: `inst_${idx}_rollout`,
          kind: 'changed',
          path: kind === 'updateFallthroughVariationOrRollout' ? 'fallthrough' : 'rules',
          label,
          category: slices ? 'Rollout' : 'Targeting',
          after: slices ? formatRolloutSummary(slices) : formatCompactValue(inst.variationId),
        });
        const pretty = JSON.stringify(inst, null, 2).split('\n');
        pretty.forEach((line, lIdx) => {
          unifiedLines.push({ type: 'added', text: line, newLine: idx * 10 + lIdx + 1 });
          rows.push({
            left: { type: 'empty', text: '' },
            right: { type: 'added', text: line },
          });
        });
        break;
      }
      case 'addTargets':
      case 'addIncludedUsers': {
        const vals = Array.isArray(inst.values) ? inst.values.map(String).join(', ') : '';
        items.push({
          id: `inst_${idx}_add_targets`,
          kind: 'added',
          path: kind === 'addIncludedUsers' ? 'included' : 'targets',
          label: kind === 'addIncludedUsers' ? 'Included users' : 'Individual targets',
          category: kind === 'addIncludedUsers' ? 'Segment' : 'Targets',
          after: vals || formatCompactValue(inst),
        });
        unifiedLines.push({ type: 'added', text: vals || JSON.stringify(inst), newLine: idx + 1 });
        rows.push({
          left: { type: 'empty', text: '' },
          right: { type: 'added', text: `"values": ${JSON.stringify(inst.values || [])}` },
        });
        break;
      }
      case 'removeTargets': {
        const vals = Array.isArray(inst.values) ? inst.values.map(String).join(', ') : '';
        items.push({
          id: `inst_${idx}_rem_targets`,
          kind: 'removed',
          path: 'targets',
          label: 'Individual targets',
          category: 'Targets',
          before: vals || formatCompactValue(inst),
        });
        unifiedLines.push({ type: 'removed', text: vals || JSON.stringify(inst), oldLine: idx + 1 });
        rows.push({
          left: { type: 'removed', text: `"values": ${JSON.stringify(inst.values || [])}` },
          right: { type: 'empty', text: '' },
        });
        break;
      }
      case 'archiveFlag':
        items.push({
          id: `inst_${idx}_archive`,
          kind: 'changed',
          path: 'archived',
          label: 'Archive status',
          category: 'Settings',
          before: 'Active',
          after: 'Archived',
          toggleDiff: { before: false, after: true },
        });
        unifiedLines.push({ type: 'removed', text: '"archived": false', oldLine: idx + 1 });
        unifiedLines.push({ type: 'added', text: '"archived": true', newLine: idx + 1 });
        rows.push({
          left: { type: 'removed', text: '  "archived": false' },
          right: { type: 'added', text: '  "archived": true' },
        });
        break;
      case 'restoreFlag':
        items.push({
          id: `inst_${idx}_restore`,
          kind: 'changed',
          path: 'archived',
          label: 'Archive status',
          category: 'Settings',
          before: 'Archived',
          after: 'Active',
          toggleDiff: { before: true, after: false },
        });
        unifiedLines.push({ type: 'removed', text: '"archived": true', oldLine: idx + 1 });
        unifiedLines.push({ type: 'added', text: '"archived": false', newLine: idx + 1 });
        rows.push({
          left: { type: 'removed', text: '  "archived": true' },
          right: { type: 'added', text: '  "archived": false' },
        });
        break;
      default:
        items.push({
          id: `inst_${idx}_${kind}`,
          kind: kind.startsWith('add') ? 'added' : kind.startsWith('remove') ? 'removed' : 'changed',
          path: kind,
          label: humanizeKey(kind),
          category: 'Change',
          after: formatCompactValue(
            Object.fromEntries(Object.entries(inst).filter(([k]) => k !== 'kind'))
          ),
        });
        JSON.stringify(inst, null, 2)
          .split('\n')
          .forEach((line, lIdx) => {
            unifiedLines.push({ type: 'added', text: line, newLine: idx * 10 + lIdx + 1 });
            rows.push({
              left: { type: 'empty', text: '' },
              right: { type: 'added', text: line },
            });
          });
        break;
    }
  });

  return {
    items,
    unifiedLines,
    splitBlocks: rows.length > 0 ? [{ kind: 'rows', id: 'inst_rows', rows }] : [],
  };
}

function summarizeStats(items: StructuredDiffItem[]) {
  let added = 0;
  let removed = 0;
  let changed = 0;
  for (const item of items) {
    if (item.kind === 'added') added += 1;
    else if (item.kind === 'removed') removed += 1;
    else changed += 1;
  }
  return { added, removed, changed };
}

/**
 * Computes structured field-level changes + side-by-side split JSON diff for an audit log entry.
 * Supports LaunchDarkly REST API v2 snapshots (JSON string or object), RFC 6902 delta arrays,
 * semantic patch instructions, and graceful summary fallbacks.
 */
export function computeAuditDiff(
  entry: AuditLogEntry,
  options?: { includeUnifiedDiff?: boolean }
): AuditDiffResult {
  const includeLineDiff = options?.includeUnifiedDiff !== false;
  const extracted = extractEntrySnapshots(entry);
  const { prev: prevSnap, curr: currSnap } = normalizeFlagSnapshotsForEntry(
    entry,
    extracted.previous,
    extracted.current
  );

  // 1. Snapshot-based diff (preferred: full Before -> After fidelity)
  if (prevSnap !== undefined || currSnap !== undefined) {
    const lookup = buildVariationLookup(currSnap, prevSnap);
    const items: StructuredDiffItem[] = [];

    if (isPlainObject(prevSnap) && isPlainObject(currSnap)) {
      const looksLikeSingleEnv =
        !('environments' in prevSnap) &&
        !('environments' in currSnap) &&
        ('on' in prevSnap || 'on' in currSnap || 'fallthrough' in prevSnap || 'fallthrough' in currSnap);

      if (looksLikeSingleEnv) {
        diffEnvironmentConfig(null, prevSnap, currSnap, lookup, items);
        const envHandledKeys = new Set([
          'on',
          'offVariation',
          'fallthrough',
          'rules',
          'targets',
          'contextTargets',
          'prerequisites',
        ]);
        const restPrev = Object.fromEntries(Object.entries(prevSnap).filter(([k]) => !envHandledKeys.has(k)));
        const restCurr = Object.fromEntries(Object.entries(currSnap).filter(([k]) => !envHandledKeys.has(k)));
        diffGenericObjects(restPrev, restCurr, '', lookup, items);
      } else {
        diffGenericObjects(prevSnap, currSnap, '', lookup, items);
      }
    } else if (prevSnap === undefined && isPlainObject(currSnap)) {
      for (const [k, v] of Object.entries(currSnap)) {
        if (IGNORED_NOISE_KEYS.has(k) || v === undefined) continue;
        if (k === 'environments' && isPlainObject(v)) continue;
        const meta = FIELD_LABEL_MAP[k] || { label: humanizeKey(k), category: 'Created' };
        items.push({
          id: `created.${k}`,
          kind: 'added',
          path: k,
          label: meta.label,
          category: meta.category,
          after: formatCompactValue(v),
        });
      }
    } else if (currSnap === undefined && isPlainObject(prevSnap)) {
      for (const [k, v] of Object.entries(prevSnap)) {
        if (IGNORED_NOISE_KEYS.has(k) || v === undefined) continue;
        if (k === 'environments' && isPlainObject(v)) continue;
        const meta = FIELD_LABEL_MAP[k] || { label: humanizeKey(k), category: 'Deleted' };
        items.push({
          id: `deleted.${k}`,
          kind: 'removed',
          path: k,
          label: meta.label,
          category: meta.category,
          before: formatCompactValue(v),
        });
      }
    }

    const rawLines = includeLineDiff ? computeRawLineDiff(prevSnap, currSnap) : [];
    const unifiedLines = includeLineDiff ? buildCompactUnifiedFromRaw(rawLines, 2) : [];
    const splitBlocks = includeLineDiff ? buildSplitBlocksFromRaw(rawLines, 2, 3) : [];

    return {
      source: 'snapshots',
      items,
      unifiedLines,
      splitBlocks,
      stats: summarizeStats(items),
      hasSnapshots: true,
    };
  }

  const parsedDelta = parseVersionSnapshot(entry.delta);

  // 2. JSON Patch delta array
  if (Array.isArray(parsedDelta) && parsedDelta.length > 0) {
    const patchOps = parsedDelta.filter(
      (op): op is JsonPatchOp =>
        isPlainObject(op) &&
        typeof op.op === 'string' &&
        typeof op.path === 'string'
    );
    if (patchOps.length > 0) {
      const { items, unifiedLines, splitBlocks } = diffFromJsonPatch(patchOps);
      return {
        source: 'delta',
        items,
        unifiedLines,
        splitBlocks,
        stats: summarizeStats(items),
        hasSnapshots: false,
      };
    }
  }

  // 3. Object delta (partial changed fields)
  if (isPlainObject(parsedDelta) && Object.keys(parsedDelta).length > 0) {
    const items: StructuredDiffItem[] = [];
    const unifiedLines: UnifiedDiffLine[] = [];
    const rows: SplitDiffRow[] = [];
    Object.entries(parsedDelta).forEach(([k, v], idx) => {
      if (IGNORED_NOISE_KEYS.has(k)) return;
      const meta = FIELD_LABEL_MAP[k] || { label: humanizeKey(k), category: 'Change' };
      items.push({
        id: `delta_${idx}_${k}`,
        kind: 'changed',
        path: k,
        label: meta.label,
        category: meta.category,
        after: formatCompactValue(v),
      });
      const text = `"${k}": ${JSON.stringify(v)}`;
      unifiedLines.push({ type: 'added', text, newLine: idx + 1 });
      rows.push({
        left: { type: 'empty', text: '' },
        right: { type: 'added', text },
      });
    });
    const deltaBlocks: SplitDiffBlock[] =
      rows.length > 0 ? [{ kind: 'rows', id: 'delta_obj_rows', rows }] : [];
    return {
      source: 'delta',
      items,
      unifiedLines,
      splitBlocks: deltaBlocks,
      stats: summarizeStats(items),
      hasSnapshots: false,
    };
  }

  // 4. Semantic patch instructions
  if (Array.isArray(entry.instructions) && entry.instructions.length > 0) {
    const { items, unifiedLines, splitBlocks } = diffFromInstructions(entry.instructions);
    return {
      source: 'instructions',
      items,
      unifiedLines,
      splitBlocks,
      stats: summarizeStats(items),
      hasSnapshots: false,
    };
  }

  // 5. Summary-only fallback
  const fallbackItems: StructuredDiffItem[] = [];
  const summaryText = entry.shortDescription || entry.description;
  if (summaryText) {
    const pctMatch = summaryText.match(/from\s+(\d+(?:\.\d+)?)%\s+to\s+(\d+(?:\.\d+)?)%/i);
    if (pctMatch) {
      fallbackItems.push({
        id: 'summary_pct',
        kind: 'changed',
        path: 'rollout',
        label: 'Rollout percentage',
        category: 'Rollout',
        before: `${pctMatch[1]}%`,
        after: `${pctMatch[2]}%`,
      });
    } else if (/turned\s+(?:targeting\s+)?on/i.test(summaryText)) {
      fallbackItems.push({
        id: 'summary_on',
        kind: 'changed',
        path: 'on',
        label: 'Targeting status',
        category: 'Targeting',
        before: 'OFF',
        after: 'ON',
        toggleDiff: { before: false, after: true },
      });
    } else if (/turned\s+(?:targeting\s+)?off/i.test(summaryText)) {
      fallbackItems.push({
        id: 'summary_off',
        kind: 'changed',
        path: 'on',
        label: 'Targeting status',
        category: 'Targeting',
        before: 'ON',
        after: 'OFF',
        toggleDiff: { before: true, after: false },
      });
    }
  }

  return {
    source: 'summary',
    items: fallbackItems,
    unifiedLines: [],
    splitBlocks: [],
    stats: summarizeStats(fallbackItems),
    hasSnapshots: false,
  };
}

export function formatUnifiedDiffText(lines: UnifiedDiffLine[]): string {
  return lines
    .map((line) => {
      if (line.type === 'added') return `+ ${line.text}`;
      if (line.type === 'removed') return `- ${line.text}`;
      if (line.type === 'hunk') return `@@ ${line.text} @@`;
      return `  ${line.text}`;
    })
    .join('\n');
}
