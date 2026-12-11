import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import React, { Suspense } from 'react';
import { copyTextToClipboard } from '../../src/utils/clipboard';
import { useSafeTimeout } from '../../src/utils/useSafeTimeout';
import { resolveFlagLifecycle } from '../../src/utils/flagLifecycle';
import {
  diffFlagEnvironmentConfig,
  formatDateGroupHeading,
  formatExactTimestamp,
  formatRelativeTime,
  formatShortDate,
  formatTimeOfDay,
  formatVariationValue,
  getInitials,
  getVariationColorDot,
  getVariationLabel,
  maskSecret,
  normalizeHexColor,
  slugifyKey,
} from '../../src/utils/formatters';
import {
  focusPrimarySearchInput,
  hasOpenModalDialog,
  isEditableTarget,
} from '../../src/utils/keyboard';
import {
  isDynamicImportError,
  isStaleReactBundleError,
  lazyWithRetry,
} from '../../src/utils/lazyWithRetry';
import {
  getProjectPinnedStorageKey,
  loadPinnedEnvsMap,
  loadProjectPinnedEnvs,
  saveProjectPinnedEnvs,
} from '../../src/utils/pinnedEnvsStorage';
import {
  buildFlagDetailCacheKey,
  buildFlagsCacheKey,
  queryCache,
} from '../../src/utils/queryCache';
import type { Environment, FeatureFlag, FlagEnvironmentConfig } from '../../src/types/featureFlags';

describe('clipboard utils', () => {
  const originalClipboard = navigator.clipboard;

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  it('copies text using navigator.clipboard.writeText when available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const ok = await copyTextToClipboard('sdk-test-key');
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith('sdk-test-key');
  });

  it('falls back to document.execCommand when Clipboard API rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Permission denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    document.execCommand = vi.fn().mockReturnValue(true);

    const ok = await copyTextToClipboard('fallback-copy');
    expect(ok).toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith('copy');
    // Ensures temporary textarea was cleaned up
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('returns false when both Clipboard API and execCommand fail', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    document.execCommand = vi.fn().mockImplementation(() => {
      throw new Error('execCommand blocked');
    });

    const ok = await copyTextToClipboard('cannot-copy');
    expect(ok).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  });
});

describe('flagLifecycle', () => {
  const envs: Environment[] = [
    {
      _id: 'e1',
      key: 'production',
      name: 'Production',
      apiKey: 'sdk-1',
      mobileKey: 'mob-1',
      color: '00A47C',
      defaultTtl: 0,
      secureMode: true,
      defaultTrackEvents: false,
      requireComments: true,
      confirmChanges: true,
      critical: true,
      tags: [],
    },
    {
      _id: 'e2',
      key: 'staging',
      name: 'Staging',
      apiKey: 'sdk-2',
      mobileKey: 'mob-2',
      color: '405BFF',
      defaultTtl: 0,
      secureMode: false,
      defaultTrackEvents: false,
      requireComments: false,
      confirmChanges: false,
      critical: false,
      tags: [],
    },
    {
      _id: 'e3',
      key: 'live',
      name: 'Live EU',
      apiKey: 'sdk-3',
      mobileKey: 'mob-3',
      color: '10B981',
      defaultTtl: 0,
      secureMode: false,
      defaultTrackEvents: false,
      requireComments: false,
      confirmChanges: false,
      critical: false,
      tags: [],
    },
  ];

  const makeEnvCfg = (on: boolean): FlagEnvironmentConfig => ({
    on,
    archived: false,
    lastModified: Date.now(),
    version: 1,
    targets: [],
    rules: [],
    fallthrough: { variation: 0 },
    offVariation: 1,
    prerequisites: [],
  });

  const baseFlag: FeatureFlag = {
    key: 'demo-flag',
    name: 'Demo Flag',
    description: '',
    kind: 'boolean',
    creationDate: Date.now(),
    temporary: false,
    archived: false,
    tags: [],
    variations: [
      { _id: 'v1', value: true, name: 'Enabled' },
      { _id: 'v2', value: false, name: 'Disabled' },
    ],
    environments: {
      production: makeEnvCfg(false),
      staging: makeEnvCfg(false),
    },
  };

  it('resolves archived with highest precedence', () => {
    const info = resolveFlagLifecycle(
      {
        ...baseFlag,
        archived: true,
        environments: { production: makeEnvCfg(true) },
      },
      envs
    );
    expect(info.state).toBe('archived');
    expect(info.label).toBe('Archived');
  });

  it('resolves production when active in a critical or prod-named env', () => {
    const prodInfo = resolveFlagLifecycle(
      { ...baseFlag, environments: { production: makeEnvCfg(true), staging: makeEnvCfg(true) } },
      envs
    );
    expect(prodInfo.state).toBe('production');
    expect(prodInfo.tooltip).toContain('Production');

    const liveInfo = resolveFlagLifecycle(
      { ...baseFlag, environments: { live: makeEnvCfg(true) } },
      envs
    );
    expect(liveInfo.state).toBe('production');

    const unknownProdInfo = resolveFlagLifecycle(
      { ...baseFlag, environments: { 'us-prod': makeEnvCfg(true) } },
      []
    );
    expect(unknownProdInfo.state).toBe('production');
  });

  it('resolves staging when active only in non-prod env', () => {
    const info = resolveFlagLifecycle(
      { ...baseFlag, environments: { production: makeEnvCfg(false), staging: makeEnvCfg(true) } },
      envs
    );
    expect(info.state).toBe('staging');
    expect(info.tooltip).toContain('Staging');
  });

  it('resolves draft when targeting is off everywhere', () => {
    const info = resolveFlagLifecycle(baseFlag, envs);
    expect(info.state).toBe('draft');
    expect(info.label).toBe('Draft');
  });
});

describe('formatters', () => {
  it('slugifies keys cleanly and truncates to 64 chars', () => {
    expect(slugifyKey('  New Checkout Flow! (v2.1)  ')).toBe('new-checkout-flow-v2.1');
    expect(slugifyKey('---only---')).toBe('only');
    expect(slugifyKey('a'.repeat(100)).length).toBe(64);
  });

  it('formats relative times, exact timestamps, short dates, and time of day', () => {
    const now = Date.now();
    expect(formatRelativeTime()).toBe('Never');
    expect(formatRelativeTime(now - 10_000)).toBe('Just now');
    expect(formatRelativeTime(now - 5 * 60_000)).toBe('5m ago');
    expect(formatRelativeTime(now - 3 * 3600_000)).toBe('3h ago');
    expect(formatRelativeTime(now - 4 * 86400_000)).toBe('4d ago');
    expect(formatRelativeTime(now - 90 * 86400_000)).toMatch(/[A-Z][a-z]{2} \d{1,2}, \d{4}/);

    expect(formatExactTimestamp()).toBe('—');
    expect(formatExactTimestamp(1700000000000)).toContain('2023');
    expect(formatShortDate()).toBe('—');
    expect(formatShortDate(1700000000000)).toMatch(/[A-Z][a-z]{2} \d{1,2}/);
    expect(formatDateGroupHeading(1700000000000)).toContain('2023');
    expect(formatTimeOfDay(1700000000000)).toMatch(/\d{1,2}:\d{2}:\d{2}/);
  });

  it('extracts initials from names, single name, email fallback, and default', () => {
    expect(getInitials('Ajit', 'Parida')).toBe('AP');
    expect(getInitials('Elena')).toBe('EL');
    expect(getInitials('', '', 'jane.doe@example.com')).toBe('JD');
    expect(getInitials('', '', 'admin@example.com')).toBe('AD');
    expect(getInitials('', '', 'x')).toBe('FT');
    expect(getInitials()).toBe('FT');
  });

  it('formats variation values, labels, dots, hex colors, and masked secrets', () => {
    expect(formatVariationValue(true)).toBe('true');
    expect(formatVariationValue(false)).toBe('false');
    expect(formatVariationValue('variant-a')).toBe('"variant-a"');
    expect(formatVariationValue(42)).toBe('42');
    expect(formatVariationValue({ theme: 'dark' })).toBe('{"theme":"dark"}');

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatVariationValue(circular as never)).toBe('[object Object]');

    expect(getVariationLabel(undefined, 2)).toBe('Variation 3');
    expect(getVariationLabel({ _id: 'v1', value: true, name: 'Enabled' }, 0)).toBe('Enabled (true)');
    expect(getVariationLabel({ _id: 'v2', value: 'beta' }, 1)).toBe('"beta"');

    expect(getVariationColorDot(0)).toBe('#38BDF8');
    expect(getVariationColorDot(6)).toBe('#38BDF8');

    expect(normalizeHexColor()).toBe('#405BFF');
    expect(normalizeHexColor('00A47C')).toBe('#00A47C');
    expect(normalizeHexColor('#ff0')).toBe('#ff0');
    expect(normalizeHexColor('not-hex!')).toBe('#405BFF');

    expect(maskSecret('')).toBe('••••••••');
    expect(maskSecret('short')).toBe('••••••••••••');
    expect(maskSecret('sdk-1234567890abcdef')).toBe('sdk-1234••••••••••••cdef');
  });

  it('diffs flag environment configs in both sandbox and live modes', () => {
    const flag: FeatureFlag = {
      key: 'checkout-v2',
      name: 'Checkout V2',
      description: '',
      kind: 'boolean',
      creationDate: Date.now(),
      temporary: false,
      archived: false,
      tags: [],
      variations: [
        { _id: 'var-on', value: true, name: 'On' },
        { _id: 'var-off', value: false, name: 'Off' },
      ],
      environments: {},
    };

    const original: FlagEnvironmentConfig = {
      on: false,
      archived: false,
      lastModified: 1000,
      version: 1,
      offVariation: 1,
      fallthrough: { variation: 1 },
      prerequisites: [{ key: 'base-flag', variation: 0 }],
      targets: [{ contextKind: 'user', variation: 0, values: ['u1'] }],
      rules: [
        {
          _id: 'r-old',
          description: 'Old rule',
          clauses: [{ contextKind: 'user', attribute: 'plan', op: 'in', values: ['pro'], negate: false }],
          variation: 0,
        },
      ],
    };

    const draft: FlagEnvironmentConfig = {
      ...original,
      on: true,
      offVariation: 0,
      fallthrough: {
        rollout: {
          bucketBy: 'email',
          contextKind: 'user',
          variations: [
            { variation: 0, weight: 25000 },
            { variation: 1, weight: 75000 },
          ],
        },
      },
      prerequisites: [{ key: 'other-flag', variation: 0 }],
      targets: [{ contextKind: 'user', variation: 0, values: ['u1', 'u2'] }],
      rules: [
        {
          _id: 'r-new',
          description: 'Rollout rule',
          clauses: [{ contextKind: 'user', attribute: 'country', op: 'in', values: ['US'], negate: false }],
          rollout: {
            bucketBy: 'key',
            contextKind: 'user',
            variations: [
              { variation: 0, weight: 50000 },
              { variation: 1, weight: 50000 },
            ],
          },
        },
      ],
    };

    const otherFlag: FeatureFlag = {
      key: 'other-flag',
      name: 'Other Flag',
      description: '',
      kind: 'boolean',
      creationDate: Date.now(),
      temporary: false,
      archived: false,
      tags: [],
      variations: [
        { _id: 'other-var-on', value: true, name: 'Enabled' },
        { _id: 'other-var-off', value: false, name: 'Disabled' },
      ],
      environments: {},
    };

    const liveDiff = diffFlagEnvironmentConfig(flag, original, draft, true, [flag, otherFlag]);
    expect(liveDiff.changesSummary).toHaveLength(6);
    expect(liveDiff.instructions.map((i) => i.kind)).toEqual([
      'turnFlagOn',
      'updateOffVariation',
      'updateFallthroughVariationOrRollout',
      'removePrerequisite',
      'addPrerequisite',
      'removeTargets',
      'addTargets',
      'removeRule',
      'addRule',
    ]);
    // F-H2: Prerequisite variationId MUST come from the prerequisite flag, never the current flag
    const addPrereq = liveDiff.instructions.find((i) => i.kind === 'addPrerequisite');
    expect(addPrereq).toMatchObject({
      kind: 'addPrerequisite',
      key: 'other-flag',
      variationId: 'other-var-on',
    });

    // Missing prerequisite flag metadata throws instead of corrupting LaunchDarkly with wrong variationId
    expect(() => diffFlagEnvironmentConfig(flag, original, draft, true, [flag])).toThrow(
      /Unable to resolve variation ID for prerequisite flag "other-flag"/
    );

    const sandboxDiff = diffFlagEnvironmentConfig(flag, original, draft, false, [flag, otherFlag]);
    expect(sandboxDiff.instructions.map((i) => i.kind)).toEqual([
      'turnFlagOn',
      'updateOffVariation',
      'updateFallthroughVariationOrRollout',
      'replacePrerequisites',
      'replaceTargets',
      'replaceRules',
    ]);

    // Also test variation-based fallthrough and turnFlagOff
    const simpleDiff = diffFlagEnvironmentConfig(
      flag,
      { ...original, on: true, fallthrough: { rollout: draft.fallthrough.rollout } },
      { ...original, on: false, fallthrough: { variation: 0 } },
      true
    );
    expect(simpleDiff.instructions.map((i) => i.kind)).toEqual([
      'turnFlagOff',
      'updateFallthroughVariationOrRollout',
    ]);
  });

  it('preserves existing rule IDs via granular Semantic Patch ops when editing and reordering rules (M-F1)', () => {
    const flag: FeatureFlag = {
      key: 'targeted-flag',
      name: 'Targeted Flag',
      description: '',
      kind: 'boolean',
      creationDate: Date.now(),
      temporary: false,
      archived: false,
      tags: [],
      variations: [
        { _id: 'v-on', value: true, name: 'On' },
        { _id: 'v-off', value: false, name: 'Off' },
      ],
      environments: {},
    };

    const original: FlagEnvironmentConfig = {
      on: true,
      archived: false,
      lastModified: 1000,
      version: 1,
      offVariation: 1,
      fallthrough: { variation: 1 },
      prerequisites: [],
      targets: [],
      rules: [
        {
          _id: 'rule-keep-untouched',
          description: 'Keep me',
          clauses: [{ _id: 'c-1', contextKind: 'user', attribute: 'tier', op: 'in', values: ['gold'], negate: false }],
          variation: 0,
        },
        {
          _id: 'rule-edit-me',
          description: 'Old description',
          clauses: [
            { _id: 'c-keep', contextKind: 'user', attribute: 'country', op: 'in', values: ['US'], negate: false },
            { _id: 'c-remove', contextKind: 'user', attribute: 'beta', op: 'in', values: [true], negate: false },
          ],
          variation: 0,
        },
        {
          _id: 'rule-delete-me',
          description: 'Remove me',
          clauses: [{ _id: 'c-del', contextKind: 'user', attribute: 'email', op: 'endsWith', values: ['@old.test'], negate: false }],
          variation: 1,
        },
      ],
    };

    const draft: FlagEnvironmentConfig = {
      ...original,
      rules: [
        // Reordered: edited rule moved before untouched rule, deleted rule removed, new rule added
        {
          _id: 'rule-edit-me',
          description: 'Updated description',
          clauses: [
            { _id: 'c-keep', contextKind: 'user', attribute: 'country', op: 'in', values: ['US', 'CA'], negate: false },
            { contextKind: 'user', attribute: 'plan', op: 'in', values: ['enterprise'], negate: false },
          ],
          variation: 1,
        },
        original.rules[0],
        {
          _id: 'rule-brand-new',
          description: 'Brand new rule',
          clauses: [{ contextKind: 'user', attribute: 'org', op: 'in', values: ['acme'], negate: false }],
          variation: 0,
        },
      ],
    };

    const diff = diffFlagEnvironmentConfig(flag, original, draft, true, [flag]);
    expect(diff.instructions).toEqual([
      { kind: 'removeRule', ruleId: 'rule-delete-me' },
      { kind: 'updateRuleDescription', ruleId: 'rule-edit-me', description: 'Updated description' },
      { kind: 'removeClauses', ruleId: 'rule-edit-me', clauseIds: ['c-remove'] },
      {
        kind: 'updateClause',
        ruleId: 'rule-edit-me',
        clauseId: 'c-keep',
        clause: { contextKind: 'user', attribute: 'country', op: 'in', values: ['US', 'CA'], negate: false },
      },
      {
        kind: 'addClauses',
        ruleId: 'rule-edit-me',
        clauses: [{ contextKind: 'user', attribute: 'plan', op: 'in', values: ['enterprise'], negate: false }],
      },
      { kind: 'updateRuleVariationOrRollout', ruleId: 'rule-edit-me', variationId: 'v-off' },
      {
        kind: 'addRule',
        description: 'Brand new rule',
        clauses: [{ contextKind: 'user', attribute: 'org', op: 'in', values: ['acme'], negate: false }],
        variationId: 'v-on',
      },
      { kind: 'reorderRules', ruleIds: ['rule-edit-me', 'rule-keep-untouched'] },
    ]);
    // Untouched rule is never removed or re-added
    expect(diff.instructions.some((i) => i.kind === 'removeRule' && i.ruleId === 'rule-keep-untouched')).toBe(false);
    expect(diff.instructions.some((i) => i.kind === 'removeRule' && i.ruleId === 'rule-edit-me')).toBe(false);
  });
});

describe('keyboard utils', () => {
  it('detects editable targets, open dialogs, and focuses primary search input', () => {
    const input = document.createElement('input');
    const div = document.createElement('div');
    const editableWrapper = document.createElement('div');
    editableWrapper.setAttribute('contenteditable', 'true');
    const nestedSpan = document.createElement('span');
    editableWrapper.appendChild(nestedSpan);
    document.body.append(input, div, editableWrapper);

    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(div)).toBe(false);
    expect(isEditableTarget(nestedSpan)).toBe(true);

    expect(hasOpenModalDialog()).toBe(false);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    expect(hasOpenModalDialog()).toBe(true);

    expect(focusPrimarySearchInput()).toBe(false);

    const search = document.createElement('input');
    search.setAttribute('data-shortcut-search', 'primary');
    Object.defineProperty(search, 'offsetParent', { value: document.body, configurable: true });
    search.getClientRects = () => ({ length: 1 } as DOMRectList);
    const selectSpy = vi.spyOn(search, 'select');
    document.body.appendChild(search);

    expect(focusPrimarySearchInput()).toBe(true);
    expect(document.activeElement).toBe(search);
    expect(selectSpy).toHaveBeenCalled();
  });
});

describe('lazyWithRetry', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('recognizes dynamic import / chunk load errors', () => {
    expect(isDynamicImportError('string')).toBe(false);
    expect(isDynamicImportError(new Error('Normal error'))).toBe(false);
    expect(isDynamicImportError(new Error('Failed to fetch dynamically imported module'))).toBe(true);
    expect(isDynamicImportError(new Error('Importing a module script failed'))).toBe(true);
    const chunkErr = new Error('oops');
    chunkErr.name = 'ChunkLoadError';
    expect(isDynamicImportError(chunkErr)).toBe(true);

    expect(isStaleReactBundleError('string')).toBe(false);
    expect(isStaleReactBundleError(new Error('Normal error'))).toBe(false);
    expect(
      isStaleReactBundleError(new TypeError("Cannot read properties of null (reading 'useState')"))
    ).toBe(true);
    expect(isStaleReactBundleError(new Error('Invalid hook call. Hooks can only be called...'))).toBe(
      true
    );
  });

  it('retries transient chunk failures and resolves on success', async () => {
    let calls = 0;
    const LazyComp = lazyWithRetry(async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error('Failed to fetch dynamically imported module');
      }
      return { default: () => React.createElement('div', null, 'Loaded After Retry') };
    }, 1);

    render(
      React.createElement(
        Suspense,
        { fallback: React.createElement('span', null, 'Loading...') },
        React.createElement(LazyComp)
      )
    );

    await waitFor(() => {
      expect(screen.getByText('Loaded After Retry')).toBeInTheDocument();
    });
    expect(calls).toBe(2);
  });

  it('propagates non-chunk errors immediately without retrying', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const factory = vi.fn().mockRejectedValue(new Error('Syntax boom'));
    const LazyComp = lazyWithRetry(factory, 2);

    class Boundary extends React.Component<{ children: React.ReactNode }, { err: string | null }> {
      state = { err: null as string | null };
      static getDerivedStateFromError(e: Error) {
        return { err: e.message };
      }
      render() {
        return this.state.err
          ? React.createElement('div', null, `Caught: ${this.state.err}`)
          : this.props.children;
      }
    }

    render(
      React.createElement(
        Boundary,
        null,
        React.createElement(Suspense, { fallback: null }, React.createElement(LazyComp))
      )
    );

    await waitFor(() => {
      expect(screen.getByText('Caught: Syntax boom')).toBeInTheDocument();
    });
    expect(factory).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });
});

describe('pinnedEnvsStorage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.cookie = 'ft_pinned_envs=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    document.cookie = 'ld_pinned_envs=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  });

  it('saves and loads pinned environments with deduplication and cookie sync', () => {
    expect(getProjectPinnedStorageKey('proj-1')).toBe('ft_pinned_envs:proj-1');
    saveProjectPinnedEnvs('proj-1', ['production', 'staging', 'production', '  ']);

    expect(loadProjectPinnedEnvs('proj-1')).toEqual(['production', 'staging']);
    expect(loadPinnedEnvsMap()['proj-1']).toEqual(['production', 'staging']);

    // Clear localStorage and verify cookie fallback still returns the pinned envs
    window.localStorage.clear();
    expect(loadProjectPinnedEnvs('proj-1')).toEqual(['production', 'staging']);
  });

  it('migrates legacy storage keys and combined map and blocks prototype pollution keys', () => {
    window.localStorage.setItem('ld_pinned_envs:legacy-proj', JSON.stringify(['qa', 'prod']));
    expect(loadProjectPinnedEnvs('legacy-proj')).toEqual(['qa', 'prod']);

    window.localStorage.setItem(
      'ld_pinned_envs_v1',
      JSON.stringify({
        __proto__: ['evil'],
        constructor: ['evil'],
        'old-map-proj': ['dev'],
      })
    );
    expect(loadProjectPinnedEnvs('old-map-proj')).toEqual(['dev']);
    expect(loadProjectPinnedEnvs('__proto__')).toBeNull();
    expect(loadProjectPinnedEnvs('constructor')).toBeNull();

    const map = loadPinnedEnvsMap();
    expect(map['legacy-proj']).toEqual(['qa', 'prod']);
    expect(map['old-map-proj']).toEqual(['dev']);
    expect(Object.prototype.hasOwnProperty.call(map, '__proto__')).toBe(false);

    // Malformed JSON and empty lists are ignored gracefully
    window.localStorage.setItem('ft_pinned_envs:broken', '{bad json');
    expect(loadProjectPinnedEnvs('broken')).toBeNull();
    saveProjectPinnedEnvs('__proto__', ['prod']);
    saveProjectPinnedEnvs('valid', []);
    expect(loadProjectPinnedEnvs('valid')).toBeNull();
  });
});

describe('queryCache', () => {
  beforeEach(() => {
    queryCache.clear();
  });

  it('stores, returns freshness, evicts LRU beyond 120 entries, and invalidates by prefix', () => {
    expect(queryCache.get('missing')).toBeNull();

    queryCache.set('flags:sandbox:us:p1:active:prod', [1, 2, 3]);
    const hit = queryCache.get<number[]>('flags:sandbox:us:p1:active:prod', 30_000);
    expect(hit?.data).toEqual([1, 2, 3]);
    expect(hit?.isFresh).toBe(true);

    const stale = queryCache.get<number[]>('flags:sandbox:us:p1:active:prod', -1);
    expect(stale?.isFresh).toBe(false);

    // Fill > 120 entries to trigger LRU eviction
    for (let i = 0; i < 125; i++) {
      queryCache.set(`item:${i}`, i);
    }
    expect(queryCache.get('item:0')).toBeNull();
    expect(queryCache.get('item:124')?.data).toBe(124);

    queryCache.invalidatePrefix('item:12');
    expect(queryCache.get('item:124')).toBeNull();
    expect(queryCache.get('item:119')?.data).toBe(119);
  });

  it('deduplicates concurrent in-flight fetches and builds deterministic keys', async () => {
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { ok: true };
    };

    const [a, b] = await Promise.all([
      queryCache.fetchDeduped('k1', fetcher),
      queryCache.fetchDeduped('k1', fetcher),
    ]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(calls).toBe(1);
    expect(queryCache.get('k1')?.data).toEqual({ ok: true });

    expect(buildFlagsCacheKey('live', 'us', 'proj', ['staging', 'prod'], false)).toBe(
      'flags:live:us:proj:active:prod,staging'
    );
    expect(buildFlagsCacheKey('sandbox', 'eu', 'proj', ['prod'], true)).toBe(
      'flags:sandbox:eu:proj:archived:prod'
    );
    expect(buildFlagDetailCacheKey('live', 'us', 'proj', 'my-flag')).toBe(
      'flagDetail:live:us:proj:my-flag'
    );
  });

  it('prevents stale in-flight fetches from repopulating cache after clear or namespace switch (M-F6)', async () => {
    queryCache.setNamespace('sandbox:0:rest-v2:https://app.launchdarkly.com');
    let resolveFetch!: (value: string[]) => void;
    const inflightPromise = queryCache.fetchDeduped(
      'flags:default',
      () =>
        new Promise<string[]>((resolve) => {
          resolveFetch = resolve;
        })
    );

    // Switch namespace (simulating live account connection) while sandbox fetch is still in flight
    const prevGen = queryCache.getGeneration();
    queryCache.setNamespace('live:1:rest-v2:https://app.launchdarkly.com');
    expect(queryCache.getGeneration()).toBeGreaterThan(prevGen);
    expect(queryCache.getNamespace()).toBe('live:1:rest-v2:https://app.launchdarkly.com');

    // Old fetch resolves afterwards — MUST NOT populate the new namespace cache
    resolveFetch(['stale-sandbox-flag']);
    await inflightPromise;
    expect(queryCache.get('flags:default')).toBeNull();

    // Also verify clear() increments generation and blocks stale in-flight writeback
    let resolveSecond!: (value: string) => void;
    const second = queryCache.fetchDeduped(
      'k-stale',
      () =>
        new Promise<string>((resolve) => {
          resolveSecond = resolve;
        })
    );
    queryCache.clear();
    resolveSecond('stale-value');
    await second;
    expect(queryCache.get('k-stale')).toBeNull();
  });
});

describe('useSafeTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('replaces overlapping timers by default and cancels pending timers on unmount', () => {
    vi.useFakeTimers();
    const first = vi.fn();
    const second = vi.fn();
    const afterUnmount = vi.fn();

    const { result, unmount } = renderHook(() => useSafeTimeout());

    act(() => {
      result.current.schedule(first, 1000);
      result.current.schedule(second, 1000);
    });

    vi.advanceTimersByTime(1000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.schedule(afterUnmount, 1000, false);
    });
    unmount();
    vi.advanceTimersByTime(2000);
    expect(afterUnmount).not.toHaveBeenCalled();
  });
});
