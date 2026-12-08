import { beforeEach, describe, expect, it } from 'vitest';
import { SandboxEngine } from '../../src/services/sandboxEngine';
import type { Clause, ContextInstance, Segment } from '../../src/types/featureFlags';

describe('SandboxEngine', () => {
  let engine: SandboxEngine;

  beforeEach(() => {
    engine = new SandboxEngine();
  });

  describe('Projects & Environments CRUD', () => {
    it('creates, patches, and deletes projects while preventing duplicate keys and deleting last project', () => {
      const initial = engine.getProjects();
      expect(initial.length).toBeGreaterThanOrEqual(2);

      const created = engine.createProject({
        key: 'payments-core',
        name: 'Payments Core',
        tags: ['billing'],
      });
      expect(created.key).toBe('payments-core');
      expect(created.environments).toHaveLength(2);

      expect(() =>
        engine.createProject({ key: 'payments-core', name: 'Duplicate', tags: [] })
      ).toThrow(/already exists/i);

      const patched = engine.patchProject(
        'payments-core',
        [
          { op: 'replace', path: '/name', value: 'Payments Platform' },
          { op: 'replace', path: '/tags', value: ['billing', 'pci'] },
        ],
        'Renamed project'
      );
      expect(patched.name).toBe('Payments Platform');
      expect(patched.tags).toEqual(['billing', 'pci']);

      expect(() => engine.patchProject('missing-proj', [])).toThrow(/not found/i);

      engine.deleteProject('payments-core');
      expect(engine.getProjects().some((p) => p.key === 'payments-core')).toBe(false);
      expect(() => engine.deleteProject('missing-proj')).toThrow(/not found/i);

      // Delete until 1 remains, then ensure deleting the last throws
      const remaining = engine.getProjects();
      for (let i = 1; i < remaining.length; i++) {
        engine.deleteProject(remaining[i].key);
      }
      expect(() => engine.deleteProject(remaining[0].key)).toThrow(/only remaining project/i);
    });

    it('creates, patches, rotates keys, and deletes environments', () => {
      const projKey = engine.getProjects()[0].key;
      const env = engine.createEnvironment(projKey, {
        key: 'qa-eu',
        name: 'QA EU',
        color: '#8B5CF6',
        defaultTtl: 60,
        requireComments: true,
        confirmChanges: false,
        critical: false,
      });
      expect(env.color).toBe('8B5CF6');
      expect(env.apiKey.startsWith('sdk-')).toBe(true);
      expect(env.mobileKey.startsWith('mob-')).toBe(true);

      // Existing flags receive new env config
      const flags = engine.getFlags(projKey);
      expect(flags[0].environments['qa-eu']).toBeDefined();

      expect(() =>
        engine.createEnvironment(projKey, {
          key: 'qa-eu',
          name: 'Dup',
          color: '000000',
          defaultTtl: 0,
          requireComments: false,
          confirmChanges: false,
          critical: false,
        })
      ).toThrow(/already exists/i);

      const patched = engine.patchEnvironment(projKey, 'qa-eu', [
        { op: 'replace', path: '/name', value: 'QA Europe' },
        { op: 'replace', path: '/color', value: '#10B981' },
        { op: 'replace', path: '/critical', value: true },
        { op: 'replace', path: '/requireComments', value: false },
        { op: 'replace', path: '/confirmChanges', value: true },
        { op: 'replace', path: '/defaultTtl', value: 120 },
        { op: 'replace', path: '/secureMode', value: true },
      ]);
      expect(patched.name).toBe('QA Europe');
      expect(patched.critical).toBe(true);
      expect(patched.defaultTtl).toBe(120);
      expect(patched.secureMode).toBe(true);

      const rotApi = engine.rotateEnvironmentKey(projKey, 'qa-eu', 'apiKey');
      expect(rotApi.apiKey).not.toBe(env.apiKey);
      const rotMob = engine.rotateEnvironmentKey(projKey, 'qa-eu', 'mobileKey');
      expect(rotMob.mobileKey).not.toBe(env.mobileKey);

      engine.deleteEnvironment(projKey, 'qa-eu');
      expect(engine.getFlags(projKey)[0].environments['qa-eu']).toBeUndefined();
      expect(() => engine.deleteEnvironment(projKey, 'qa-eu')).toThrow(/not found/i);

      // Cannot delete last environment
      const singleEnvProj = engine.createProject({
        key: 'single-env',
        name: 'Single Env',
        tags: [],
        environments: [{ name: 'Prod', key: 'prod', color: '00A47C', critical: true }],
      });
      expect(() => engine.deleteEnvironment(singleEnvProj.key, 'prod')).toThrow(/at least one/i);
    });
  });

  describe('Feature Flags CRUD, Semantic Patch & JSON Patch', () => {
    it('creates boolean and multivariate flags, applies every semantic patch instruction, json patches, and deletes', () => {
      const projKey = engine.getProjects()[0].key;
      const envKey = engine.getProjects()[0].environments[0].key;

      const created = engine.createFlag(projKey, {
        key: 'test-feature',
        name: 'Test Feature',
        description: 'Initial desc',
        temporary: true,
        tags: ['exp'],
        variations: [
          { value: 'control', name: 'Control' },
          { value: 'variant-a', name: 'Variant A' },
          { value: 'variant-b', name: 'Variant B' },
        ],
        defaults: { onVariation: 0, offVariation: 1 },
        clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true },
      });
      expect(created.kind).toBe('multivariate');
      expect(engine.getFlag(projKey, 'test-feature').key).toBe('test-feature');
      expect(() => engine.getFlag(projKey, 'nope')).toThrow(/not found/i);

      expect(() =>
        engine.createFlag(projKey, {
          key: 'test-feature',
          name: 'Dup',
          description: '',
          temporary: false,
          tags: [],
          variations: [{ value: true }, { value: false }],
          defaults: { onVariation: 0, offVariation: 1 },
          clientSideAvailability: { usingEnvironmentId: false, usingMobileKey: false },
        })
      ).toThrow(/already exists/i);

      const v0 = created.variations[0]._id;
      const v1 = created.variations[1]._id;
      const v2 = created.variations[2]._id;

      // Apply targeting semantic instructions
      let updated = engine.semanticPatchFlag(
        projKey,
        'test-feature',
        envKey,
        [
          { kind: 'turnFlagOn' },
          { kind: 'updateOffVariation', variationId: v2 },
          {
            kind: 'updateFallthroughVariationOrRollout',
            rolloutWeights: { [v0]: 40000, [v1]: 60000 },
            rolloutBucketBy: 'email',
            rolloutContextKind: 'user',
          },
          { kind: 'addTargets', contextKind: 'user', variationId: v0, values: ['u1', 'u2'] },
          { kind: 'addTargets', contextKind: 'user', variationId: v1, values: ['u2', 'u3'] },
          { kind: 'removeTargets', contextKind: 'user', variationId: v1, values: ['u3'] },
          {
            kind: 'addRule',
            description: 'Beta rule',
            clauses: [{ contextKind: 'user', attribute: 'beta', op: 'in', values: [true], negate: false }],
            variationId: v1,
          },
          {
            kind: 'addRule',
            description: 'Rollout rule',
            clauses: [{ contextKind: 'user', attribute: 'tier', op: 'in', values: ['pro'], negate: false }],
            rolloutWeights: { [v0]: 50000, [v1]: 50000 },
          },
          { kind: 'replacePrerequisites', prerequisites: [{ key: 'other', variation: 0 }] },
        ],
        'Configure targeting'
      );

      expect(updated.environments[envKey].on).toBe(true);
      expect(updated.environments[envKey].offVariation).toBe(2);
      expect(updated.environments[envKey].fallthrough.rollout?.variations).toHaveLength(2);
      expect(updated.environments[envKey].rules).toHaveLength(2);
      expect(updated.environments[envKey].prerequisites).toHaveLength(1);

      const ruleToRemove = updated.environments[envKey].rules[0]._id;
      updated = engine.semanticPatchFlag(projKey, 'test-feature', envKey, [
        { kind: 'removeRule', ruleId: ruleToRemove },
        { kind: 'updateFallthroughVariationOrRollout', variationId: v0 },
        { kind: 'replaceTargets', targets: [{ contextKind: 'user', variation: 0, values: ['u9'] }] },
        { kind: 'replaceRules', rules: [] },
        { kind: 'turnFlagOff' },
      ]);
      expect(updated.environments[envKey].on).toBe(false);
      expect(updated.environments[envKey].rules).toHaveLength(0);

      // Variation add/update/remove + archive/restore
      updated = engine.semanticPatchFlag(projKey, 'test-feature', undefined, [
        { kind: 'addVariation', value: 'variant-c', name: 'Variant C', description: 'Third' },
        { kind: 'updateVariation', variationId: v1, name: 'Variant A+', value: 'variant-a-plus', description: 'Edited' },
        { kind: 'archiveFlag' },
      ]);
      expect(updated.variations).toHaveLength(4);
      expect(updated.archived).toBe(true);

      const v3 = updated.variations[3]._id;
      updated = engine.semanticPatchFlag(projKey, 'test-feature', undefined, [
        { kind: 'removeVariation', variationId: v2 },
        { kind: 'removeVariation', variationId: v3 },
        { kind: 'restoreFlag' },
      ]);
      expect(updated.variations).toHaveLength(2);
      expect(updated.archived).toBe(false);

      // Removing below 2 variations throws
      expect(() =>
        engine.semanticPatchFlag(projKey, 'test-feature', undefined, [
          { kind: 'removeVariation', variationId: updated.variations[0]._id },
        ])
      ).toThrow(/at least two variations/i);

      // JSON patch metadata
      const patched = engine.jsonPatchFlag(
        projKey,
        'test-feature',
        [
          { op: 'replace', path: '/name', value: 'Renamed Feature' },
          { op: 'replace', path: '/description', value: 'Updated desc' },
          { op: 'replace', path: '/temporary', value: false },
          { op: 'replace', path: '/archived', value: true },
          { op: 'replace', path: '/tags', value: ['core', 'v2'] },
          {
            op: 'replace',
            path: '/clientSideAvailability',
            value: { usingEnvironmentId: false, usingMobileKey: true },
          },
        ],
        'Settings update'
      );
      expect(patched.name).toBe('Renamed Feature');
      expect(patched.temporary).toBe(false);
      expect(patched.archived).toBe(true);
      expect(patched.includeInSnippet).toBe(false);

      engine.deleteFlag(projKey, 'test-feature');
      expect(() => engine.deleteFlag(projKey, 'test-feature')).toThrow(/not found/i);
    });
  });

  describe('Segments & Contexts CRUD', () => {
    it('creates, updates, deletes segments and adds contexts', () => {
      const projKey = engine.getProjects()[0].key;
      const envKey = engine.getProjects()[0].environments[0].key;

      const seg = engine.createSegment(projKey, envKey, {
        key: 'qa-testers',
        name: 'QA Testers',
        description: 'Internal QA',
        tags: ['internal'],
      });
      expect(seg.version).toBe(1);
      expect(() =>
        engine.createSegment(projKey, envKey, { key: 'qa-testers', name: 'Dup', description: '', tags: [] })
      ).toThrow(/already exists/i);

      const updated = engine.updateSegment(
        projKey,
        envKey,
        'qa-testers',
        {
          name: 'QA Engineers',
          description: 'Updated',
          tags: ['qa'],
          included: ['u-qa-1'],
          excluded: ['u-blocked'],
          rules: [
            {
              _id: 'sr1',
              clauses: [{ contextKind: 'user', attribute: 'email', op: 'endsWith', values: ['@qa.io'], negate: false }],
            },
          ],
        },
        'Expanded QA segment'
      );
      expect(updated.version).toBe(2);
      expect(updated.included).toEqual(['u-qa-1']);

      engine.deleteSegment(projKey, envKey, 'qa-testers');
      expect(() => engine.deleteSegment(projKey, envKey, 'qa-testers')).toThrow(/not found/i);

      const addedCtx = engine.addContext(projKey, envKey, {
        key: 'usr-qa-99',
        kind: 'user',
        name: 'QA Bot',
        attributes: { email: 'bot@qa.io', plan: 'pro' },
      });
      expect(addedCtx.id.startsWith('ctx_')).toBe(true);
      expect(engine.getContexts(projKey, envKey).some((c) => c.key === 'usr-qa-99')).toBe(true);
    });
  });

  describe('Evaluation Engine & ReDoS/Cycle Guards', () => {
    const ctx: ContextInstance = {
      id: 'ctx-1',
      key: 'user-42',
      kind: 'user',
      name: 'Alice',
      lastSeen: Date.now(),
      attributes: {
        email: 'alice@acme.com',
        age: 30,
        version: '2.4.1',
        signupDate: '2025-06-15T00:00:00Z',
        plan: 'enterprise',
      },
    };

    const segments: Segment[] = [
      {
        key: 'beta',
        name: 'Beta',
        description: '',
        tags: [],
        creationDate: Date.now(),
        included: ['user-42'],
        excluded: [],
        rules: [],
        version: 1,
      },
      {
        key: 'excluded-seg',
        name: 'Excluded',
        description: '',
        tags: [],
        creationDate: Date.now(),
        included: ['user-42'],
        excluded: ['user-42'],
        rules: [],
        version: 1,
      },
      {
        key: 'cycle-a',
        name: 'Cycle A',
        description: '',
        tags: [],
        creationDate: Date.now(),
        included: [],
        excluded: [],
        rules: [{ _id: 'r1', clauses: [{ attribute: 'segmentMatch', op: 'segmentMatch', values: ['cycle-b'], negate: false }] }],
        version: 1,
      },
      {
        key: 'cycle-b',
        name: 'Cycle B',
        description: '',
        tags: [],
        creationDate: Date.now(),
        included: [],
        excluded: [],
        rules: [{ _id: 'r2', clauses: [{ attribute: 'segmentMatch', op: 'segmentMatch', values: ['cycle-a'], negate: false }] }],
        version: 1,
      },
    ];

    it('evaluates every clause operator accurately and blocks unsafe regexes and circular segments', () => {
      const check = (clause: Partial<Clause>) =>
        engine.evaluateClause(
          {
            contextKind: 'user',
            attribute: 'email',
            op: 'in',
            values: [],
            negate: false,
            ...clause,
          },
          ctx,
          segments
        );

      expect(check({ attribute: 'key', op: 'in', values: ['user-42'] })).toBe(true);
      expect(check({ attribute: 'name', op: 'startsWith', values: ['Ali'] })).toBe(true);
      expect(check({ attribute: 'kind', op: 'in', values: ['user'] })).toBe(true);
      expect(check({ attribute: 'email', op: 'endsWith', values: ['@acme.com'] })).toBe(true);
      expect(check({ attribute: 'email', op: 'contains', values: ['acme'] })).toBe(true);
      expect(check({ attribute: 'email', op: 'matches', values: ['^alice@.*\\.com$'] })).toBe(true);
      // ReDoS nested quantifier guard & invalid regex
      expect(check({ attribute: 'email', op: 'matches', values: ['(a+)+$'] })).toBe(false);
      expect(check({ attribute: 'email', op: 'matches', values: ['[unclosed'] })).toBe(false);
      expect(check({ attribute: 'age', op: 'lessThan', values: [35] })).toBe(true);
      expect(check({ attribute: 'age', op: 'lessThanOrEqual', values: [30] })).toBe(true);
      expect(check({ attribute: 'age', op: 'greaterThan', values: [25] })).toBe(true);
      expect(check({ attribute: 'age', op: 'greaterThanOrEqual', values: [30] })).toBe(true);
      expect(check({ attribute: 'version', op: 'semVerEqual', values: ['2.4.1'] })).toBe(true);
      expect(check({ attribute: 'version', op: 'semVerLessThan', values: ['3.0.0'] })).toBe(true);
      expect(check({ attribute: 'version', op: 'semVerGreaterThan', values: ['2.3.9'] })).toBe(true);
      expect(check({ attribute: 'signupDate', op: 'before', values: ['2026-01-01T00:00:00Z'] })).toBe(true);
      expect(check({ attribute: 'signupDate', op: 'after', values: ['2024-01-01T00:00:00Z'] })).toBe(true);

      // Negation, contextKind mismatch, missing attribute
      expect(check({ attribute: 'plan', op: 'in', values: ['free'], negate: true })).toBe(true);
      expect(check({ contextKind: 'organization', attribute: 'plan', op: 'in', values: ['enterprise'] })).toBe(false);
      expect(check({ attribute: 'missingAttr', op: 'in', values: ['x'] })).toBe(false);

      // Segment matching + exclusion + circular protection
      expect(check({ op: 'segmentMatch', values: ['beta'] })).toBe(true);
      expect(check({ op: 'segmentMatch', values: ['excluded-seg'] })).toBe(false);
      expect(check({ op: 'segmentMatch', values: ['cycle-a'] })).toBe(false);
      expect(check({ op: 'segmentMatch', values: ['nonexistent'], negate: true })).toBe(true);
    });

    it('evaluates full flag precedence: off -> prereqs (and cycles) -> targets -> rules -> fallthrough/rollout', () => {
      const projKey = engine.getProjects()[0].key;
      const envKey = engine.getProjects()[0].environments[0].key;

      const prereqFlag = engine.createFlag(projKey, {
        key: 'prereq-flag',
        name: 'Prereq',
        description: '',
        temporary: false,
        tags: [],
        variations: [{ value: true }, { value: false }],
        defaults: { onVariation: 0, offVariation: 1 },
        clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true },
      });

      const targetFlag = engine.createFlag(projKey, {
        key: 'eval-flag',
        name: 'Eval Flag',
        description: '',
        temporary: false,
        tags: [],
        variations: [{ value: 'on' }, { value: 'off' }],
        defaults: { onVariation: 0, offVariation: 1 },
        clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true },
      });

      // Missing env config
      expect(engine.evaluateFlagForContext(projKey, 'nonexistent-env', targetFlag, ctx).reason).toMatch(
        /No environment config/i
      );

      // Off flag
      expect(engine.evaluateFlagForContext(projKey, envKey, targetFlag, ctx).reason).toMatch(/Off/i);

      // Turn on with unsatisfied prereq (prereq is still off -> variation 1, requires 0)
      let f = engine.semanticPatchFlag(projKey, 'eval-flag', envKey, [
        { kind: 'turnFlagOn' },
        { kind: 'replacePrerequisites', prerequisites: [{ key: 'prereq-flag', variation: 0 }] },
      ]);
      expect(engine.evaluateFlagForContext(projKey, envKey, f, ctx).reason).toMatch(/not satisfied/i);

      // Circular prerequisite guard
      engine.semanticPatchFlag(projKey, 'prereq-flag', envKey, [
        { kind: 'turnFlagOn' },
        { kind: 'replacePrerequisites', prerequisites: [{ key: 'eval-flag', variation: 0 }] },
      ]);
      const cycleRes = engine.evaluateFlagForContext(projKey, envKey, f, ctx);
      expect(cycleRes.variationIndex).toBe(1);

      // Break cycle so prereq succeeds
      engine.semanticPatchFlag(projKey, 'prereq-flag', envKey, [
        { kind: 'replacePrerequisites', prerequisites: [] },
      ]);

      // Individual target match
      f = engine.semanticPatchFlag(projKey, 'eval-flag', envKey, [
        { kind: 'replaceTargets', targets: [{ contextKind: 'user', variation: 0, values: ['user-42'] }] },
      ]);
      const targetRes = engine.evaluateFlagForContext(projKey, envKey, f, ctx);
      expect(targetRes.isIndividualTarget).toBe(true);

      // Rule variation match
      f = engine.semanticPatchFlag(projKey, 'eval-flag', envKey, [
        { kind: 'replaceTargets', targets: [] },
        {
          kind: 'replaceRules',
          rules: [
            {
              _id: 'r1',
              description: 'Enterprise',
              clauses: [{ contextKind: 'user', attribute: 'plan', op: 'in', values: ['enterprise'], negate: false }],
              variation: 0,
            },
          ],
        },
      ]);
      expect(engine.evaluateFlagForContext(projKey, envKey, f, ctx).ruleIndex).toBe(0);

      // Rule rollout match
      f = engine.semanticPatchFlag(projKey, 'eval-flag', envKey, [
        {
          kind: 'replaceRules',
          rules: [
            {
              _id: 'r2',
              description: 'Rollout',
              clauses: [{ contextKind: 'user', attribute: 'plan', op: 'in', values: ['enterprise'], negate: false }],
              rollout: {
                bucketBy: 'email',
                contextKind: 'user',
                variations: [
                  { variation: 0, weight: 50000 },
                  { variation: 1, weight: 50000 },
                ],
              },
            },
          ],
        },
      ]);
      expect(engine.evaluateFlagForContext(projKey, envKey, f, ctx).reason).toMatch(/rollout/i);

      // Fallthrough rollout & variation
      f = engine.semanticPatchFlag(projKey, 'eval-flag', envKey, [
        { kind: 'replaceRules', rules: [] },
        {
          kind: 'updateFallthroughVariationOrRollout',
          rolloutWeights: { [f.variations[0]._id]: 50000, [f.variations[1]._id]: 50000 },
        },
      ]);
      expect(engine.evaluateFlagForContext(projKey, envKey, f, ctx).reason).toMatch(/Default rollout/i);

      expect(prereqFlag.key).toBe('prereq-flag');
    });
  });

  describe('Audit Log Filtering', () => {
    it('filters by kind, spec wildcards (including adversarial pattern), scope, flagKey, query, date, and limit', () => {
      const all = engine.getAuditLogs();
      expect(all.length).toBeGreaterThan(0);

      const first = engine.getAuditLogEntry(all[0]._id);
      expect(first?._id).toBe(all[0]._id);
      expect(engine.getAuditLogEntry('does-not-exist')).toBeUndefined();

      const flagOnly = engine.getAuditLogs({ kind: 'flag', limit: 3 });
      expect(flagOnly.length).toBeLessThanOrEqual(3);
      expect(flagOnly.every((a) => a.kind === 'flag')).toBe(true);

      const projKey = engine.getProjects()[0].key;
      const envKey = engine.getProjects()[0].environments[0].key;
      const flagKey = engine.getFlags(projKey)[0].key;

      const bySpec = engine.getAuditLogs({ spec: `proj/${projKey}:env/${envKey}:flag/*` });
      expect(Array.isArray(bySpec)).toBe(true);

      // Adversarial ReDoS wildcard pattern executes instantly
      const start = performance.now();
      engine.getAuditLogs({ spec: `${'*a'.repeat(50)}!` });
      expect(performance.now() - start).toBeLessThan(100);

      expect(engine.getAuditLogs({ scope: 'environment', projectKey: projKey, environmentKey: envKey })).toBeDefined();
      expect(engine.getAuditLogs({ scope: 'project', projectKey: projKey }).length).toBeGreaterThan(0);
      expect(engine.getAuditLogs({ flagKey })).toBeDefined();
      expect(engine.getAuditLogs({ q: all[0].name }).length).toBeGreaterThan(0);
      expect(engine.getAuditLogs({ before: Date.now() + 10_000, after: 0 }).length).toBe(all.length);
    });
  });
});
