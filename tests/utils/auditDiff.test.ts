import { describe, expect, it } from 'vitest';
import {
  computeAuditDiff,
  extractEntrySnapshots,
  formatUnifiedDiffText,
  parseVersionSnapshot,
} from '../../src/utils/auditDiff';
import type { AuditLogEntry } from '../../src/types/featureFlags';

const makeEntry = (overrides: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  _id: 'aud_1',
  date: 1795865095575,
  kind: 'flag',
  name: 'MF',
  titleVerb: 'turned on the flag',
  shortDescription: '',
  description: '',
  target: {
    name: 'MF',
    resources: ['proj/stoxify:env/integration:flag/MF'],
  },
  ...overrides,
});

describe('auditDiff', () => {
  it('parses valid and invalid JSON snapshot strings and extracts alternate field names', () => {
    expect(parseVersionSnapshot(null)).toBeUndefined();
    expect(parseVersionSnapshot('   ')).toBeUndefined();
    expect(parseVersionSnapshot('{"a":1}')).toEqual({ a: 1 });
    expect(parseVersionSnapshot('not-json')).toBe('not-json');
    expect(parseVersionSnapshot({ a: 2 })).toEqual({ a: 2 });

    const extracted = extractEntrySnapshots(
      makeEntry({
        previous: '{"on":false}',
        current: '{"on":true}',
      } as unknown as Partial<AuditLogEntry>)
    );
    expect(extracted.previous).toEqual({ on: false });
    expect(extracted.current).toEqual({ on: true });
  });

  it('isolates only the 3 actual changes when turning a flag ON in one environment while syncing sibling env metadata', () => {
    const prevSnapshot = {
      name: 'MF',
      key: 'MF',
      variations: [
        { _id: 'v-on', value: true, name: 'Enabled' },
        { _id: 'v-off', value: false, name: 'Disabled' },
      ],
      environments: {
        integration: {
          on: false,
          archived: false,
          lastModified: 1795865000000,
          version: 1,
          offVariation: 1,
          fallthrough: { variation: 0 },
          targets: [],
          rules: [],
          prerequisites: [],
        },
        production: {
          on: false,
          archived: false,
          lastModified: 1795864000000,
          version: 1,
          offVariation: 1,
          fallthrough: { variation: 0 },
        },
      },
    };

    // Simulate LaunchDarkly where production also shows noisy metadata drift even though action targeted integration
    const currSnapshot = {
      name: 'MF',
      key: 'MF',
      variations: [
        { _id: 'v-on', value: true, name: 'Enabled' },
        { _id: 'v-off', value: false, name: 'Disabled' },
      ],
      environments: {
        integration: {
          on: true,
          archived: false,
          lastModified: 1795865095575,
          version: 2,
          offVariation: 1,
          fallthrough: { variation: 0 },
          targets: [],
          rules: [],
          prerequisites: [],
        },
        production: {
          on: false,
          archived: false,
          lastModified: 1795865099999,
          version: 9,
          extraNoise: true,
        },
      },
    };

    const result = computeAuditDiff(
      makeEntry({
        accesses: [{ action: 'updateOn', resource: 'proj/stoxify:env/integration:flag/MF' }],
        previousVersion: prevSnapshot,
        currentVersion: currSnapshot,
      })
    );

    expect(result.source).toBe('snapshots');
    expect(result.hasSnapshots).toBe(true);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].toggleDiff).toEqual({ before: false, after: true });

    // In splitBlocks, only the 3 fields (`on`, `lastModified`, `version`) should show as added on right side
    const addedLines: string[] = [];
    for (const block of result.splitBlocks) {
      if (block.kind === 'rows') {
        for (const row of block.rows) {
          if (row.right.type === 'added') addedLines.push(row.right.text.trim());
        }
      }
    }
    expect(addedLines).toHaveLength(3);
    expect(addedLines.some((l) => l.includes('"on": true'))).toBe(true);
    expect(addedLines.some((l) => l.includes('"lastModified": 1795865095575'))).toBe(true);
    expect(addedLines.some((l) => l.includes('"version": 2'))).toBe(true);
  });

  it('synthesizes baseline when previousVersion lacks the target environment (LaunchDarkly first toggle)', () => {
    const entry = makeEntry({
      accesses: [{ action: 'updateOn', resource: 'proj/stoxify:env/integration:flag/MF' }],
      previousVersion: {
        name: 'MF',
        key: 'MF',
        variations: [
          { _id: 'v-on', value: true, name: 'Enabled' },
          { _id: 'v-off', value: false, name: 'Disabled' },
        ],
        environments: {},
      },
      currentVersion: {
        name: 'MF',
        key: 'MF',
        variations: [
          { _id: 'v-on', value: true, name: 'Enabled' },
          { _id: 'v-off', value: false, name: 'Disabled' },
        ],
        environments: {
          integration: {
            on: true,
            lastModified: 1795865095575,
            version: 2,
            offVariation: 1,
            fallthrough: { variation: 0 },
          },
        },
      },
    });

    const diff = computeAuditDiff(entry);
    expect(diff.items[0].toggleDiff).toEqual({ before: false, after: true });

    // Also cover updateArchived / updateTrackEvents / updateTrackEventsFallthrough baseline synthesis
    const archivedDiff = computeAuditDiff(
      makeEntry({
        accesses: [
          { action: 'updateArchived', resource: 'proj/stoxify:env/integration:flag/MF' },
          { action: 'updateTrackEvents', resource: 'proj/stoxify:env/integration:flag/MF' },
          { action: 'updateTrackEventsFallthrough', resource: 'proj/stoxify:env/integration:flag/MF' },
        ],
        previousVersion: { name: 'MF', environments: {} },
        currentVersion: {
          name: 'MF',
          environments: {
            integration: {
              on: false,
              archived: true,
              trackEvents: true,
              trackEventsFallthrough: true,
              version: 2,
            },
          },
        },
      })
    );
    expect(archivedDiff.source).toBe('snapshots');
  });

  it('diffs rich single-environment targeting changes (fallthrough rollout, rules, targets, prerequisites)', () => {
    const prev = {
      on: false,
      offVariation: 1,
      fallthrough: { variation: 1 },
      prerequisites: [{ key: 'auth-ready', variation: 0 }],
      targets: [{ contextKind: 'user', variation: 0, values: ['u-1', 'u-old'] }],
      rules: [
        {
          _id: 'r1',
          description: 'Enterprise users',
          clauses: [{ attribute: 'plan', op: 'in', values: ['enterprise'], negate: false }],
          variation: 0,
        },
        {
          _id: 'r2',
          description: 'Legacy beta',
          clauses: [{ attribute: 'beta', op: 'in', values: [true], negate: false }],
          variation: 0,
        },
      ],
    };

    const curr = {
      on: true,
      offVariation: 0,
      fallthrough: {
        rollout: {
          variations: [
            { variation: 0, weight: 40000 },
            { variation: 1, weight: 60000 },
          ],
        },
      },
      prerequisites: [{ key: 'billing-v2', variation: 0 }],
      targets: [{ contextKind: 'user', variation: 0, values: ['u-1', 'u-new'] }],
      rules: [
        {
          _id: 'r1',
          description: 'Enterprise rollout',
          clauses: [{ attribute: 'plan', op: 'in', values: ['enterprise', 'vip'], negate: false }],
          rollout: {
            variations: [
              { variation: 0, weight: 75000 },
              { variation: 1, weight: 25000 },
            ],
          },
        },
        {
          _id: 'r3',
          description: 'EU cohort',
          clauses: [{ attribute: 'region', op: 'in', values: ['EU'], negate: true }],
          variation: 1,
        },
      ],
    };

    const diff = computeAuditDiff(makeEntry({ previousVersion: prev, currentVersion: curr }));
    expect(diff.source).toBe('snapshots');
    expect(diff.stats.added).toBeGreaterThan(0);
    expect(diff.stats.removed).toBeGreaterThan(0);
    expect(diff.stats.changed).toBeGreaterThan(0);

    const text = formatUnifiedDiffText(diff.unifiedLines);
    expect(text).toContain('+ ');
    expect(text).toContain('- ');
  });

  it('diffs generic objects including tags, variations, nested objects, creation, and deletion with collapsed hunks', () => {
    const prevObj = {
      name: 'Old Name',
      temporary: true,
      tags: ['alpha', 'legacy'],
      variations: [
        { _id: 'v1', name: 'A', value: 'a' },
        { _id: 'v2', name: 'B', value: 'b' },
      ],
      settings: { retries: 1, timeout: 1000 },
    };
    const currObj = {
      name: 'New Name',
      temporary: false,
      tags: ['alpha', 'production'],
      variations: [
        { _id: 'v1', name: 'A Updated', value: 'a2' },
        { _id: 'v3', name: 'C', value: 'c' },
      ],
      settings: { retries: 3, timeout: 1000 },
    };

    const objDiff = computeAuditDiff(makeEntry({ previousVersion: prevObj, currentVersion: currObj }));
    expect(objDiff.items.some((i) => i.path.startsWith('tags'))).toBe(true);
    expect(objDiff.items.some((i) => i.category === 'Variations')).toBe(true);
    expect(objDiff.items.some((i) => i.path === 'temporary')).toBe(true);

    // Large creation snapshot triggers single-side preview folding (> 22 lines)
    const largeCreated: Record<string, unknown> = { name: 'Big Flag' };
    for (let i = 0; i < 30; i++) largeCreated[`field_${i}`] = `value_${i}`;
    const createdDiff = computeAuditDiff(makeEntry({ currentVersion: largeCreated }));
    expect(createdDiff.items.every((i) => i.kind === 'added')).toBe(true);
    expect(createdDiff.splitBlocks.some((b) => b.kind === 'collapsed')).toBe(true);

    // Large deletion snapshot
    const deletedDiff = computeAuditDiff(makeEntry({ previousVersion: largeCreated }));
    expect(deletedDiff.items.every((i) => i.kind === 'removed')).toBe(true);
    expect(deletedDiff.splitBlocks.some((b) => b.kind === 'collapsed')).toBe(true);

    // Large unchanged span in two-sided diff triggers above/between/below collapsed hunks
    const bigA: Record<string, unknown> = {};
    const bigB: Record<string, unknown> = {};
    for (let i = 0; i < 40; i++) {
      bigA[`k_${String(i).padStart(2, '0')}`] = i;
      bigB[`k_${String(i).padStart(2, '0')}`] = i === 10 || i === 30 ? i + 999 : i;
    }
    const bigDiff = computeAuditDiff(makeEntry({ previousVersion: bigA, currentVersion: bigB }));
    const collapsedBlocks = bigDiff.splitBlocks.filter((b) => b.kind === 'collapsed');
    expect(collapsedBlocks.length).toBeGreaterThanOrEqual(2);
    expect(bigDiff.unifiedLines.some((l) => l.type === 'hunk')).toBe(true);
  });

  it('supports JSON Patch delta arrays, object deltas, semantic patch instructions, and summary fallbacks', () => {
    const patchDiff = computeAuditDiff(
      makeEntry({
        delta: [
          { op: 'replace', path: '/name', value: 'Renamed Flag' },
          { op: 'add', path: '/tags/0', value: 'tier-1' },
          { op: 'remove', path: '/description' },
        ],
      })
    );
    expect(patchDiff.source).toBe('delta');
    expect(patchDiff.items).toHaveLength(3);
    expect(patchDiff.stats).toEqual({ added: 1, removed: 1, changed: 1 });

    const objDeltaDiff = computeAuditDiff(
      makeEntry({
        delta: { name: 'Segment A', included: ['u1', 'u2'] },
      })
    );
    expect(objDeltaDiff.source).toBe('delta');
    expect(objDeltaDiff.items).toHaveLength(2);

    const instDiff = computeAuditDiff(
      makeEntry({
        instructions: [
          { kind: 'turnFlagOn' },
          { kind: 'turnFlagOff' },
          { kind: 'updateFallthroughVariationOrRollout', rolloutWeights: { v1: 50000, v2: 50000 } },
          { kind: 'updateRuleVariationOrRollout', ruleId: 'r1', variationId: 'v1' },
          { kind: 'addTargets', values: ['u1', 'u2'] },
          { kind: 'addIncludedUsers', values: ['u3'] },
          { kind: 'removeTargets', values: ['u1'] },
          { kind: 'archiveFlag' },
          { kind: 'restoreFlag' },
          { kind: 'addCustomNote', note: 'hello' },
          { kind: 'removeCustomNote', note: 'bye' },
          { kind: 'customUpdate', value: 42 },
        ],
      })
    );
    expect(instDiff.source).toBe('instructions');
    expect(instDiff.items).toHaveLength(12);

    // Summary fallbacks: percentage, turned on, turned off, plain text
    const pctSummary = computeAuditDiff(
      makeEntry({ shortDescription: 'Updated rollout from 10% to 50%' })
    );
    expect(pctSummary.source).toBe('summary');
    expect(pctSummary.items[0]).toMatchObject({ before: '10%', after: '50%' });

    const onSummary = computeAuditDiff(makeEntry({ shortDescription: 'Turned targeting ON in prod' }));
    expect(onSummary.items[0].toggleDiff).toEqual({ before: false, after: true });

    const offSummary = computeAuditDiff(makeEntry({ description: 'Turned off flag in staging' }));
    expect(offSummary.items[0].toggleDiff).toEqual({ before: true, after: false });

    const emptySummary = computeAuditDiff(makeEntry({ shortDescription: 'General metadata update' }));
    expect(emptySummary.items).toHaveLength(0);
  });
});
