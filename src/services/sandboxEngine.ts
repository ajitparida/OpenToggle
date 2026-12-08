import type {
  AuditLogEntry,
  Clause,
  ContextInstance,
  CreateEnvironmentInput,
  CreateFlagInput,
  CreateProjectInput,
  CreateSegmentInput,
  Environment,
  EvaluationResult,
  FeatureFlag,
  FlagEnvironmentConfig,
  JsonPatchOp,
  Project,
  Segment,
  SemanticPatchInstruction,
  TargetingRule,
  Variation,
} from '../types/featureFlags';
import { createInitialSandboxData } from './sandboxData';

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

function randomHex(len: number): string {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function makeUuid(): string {
  return `${randomHex(8)}-${randomHex(4)}-4${randomHex(3)}-a${randomHex(3)}-${randomHex(12)}`;
}

// Deterministic hash (0..99999) for percentage rollouts
function bucketHash(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100000;
}

function compareSemVer(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) {
      return (pa[i] ?? 0) > (pb[i] ?? 0) ? 1 : -1;
    }
  }
  return 0;
}

export class SandboxEngine {
  private projects: Project[] = [];
  private flagsByProject: Record<string, FeatureFlag[]> = {};
  private segmentsByProjectEnv: Record<string, Segment[]> = {};
  private contextsByProjectEnv: Record<string, ContextInstance[]> = {};
  private auditLogs: AuditLogEntry[] = [];

  private actor = {
    _id: 'mem_sandbox_user',
    firstName: 'Alex',
    lastName: 'Morgan',
    email: 'alex.morgan@sandbox.local',
  };

  constructor() {
    this.reset();
  }

  reset() {
    const initial = createInitialSandboxData();
    this.projects = initial.projects;
    this.flagsByProject = initial.flagsByProject;
    this.segmentsByProjectEnv = initial.segmentsByProjectEnv;
    this.contextsByProjectEnv = initial.contextsByProjectEnv;
    this.auditLogs = initial.auditLogs;
  }

  private recordAudit(entry: Omit<AuditLogEntry, '_id' | 'date' | 'member'>) {
    this.auditLogs.unshift({
      _id: uid('aud'),
      date: Date.now(),
      member: this.actor,
      ...entry,
    });
  }

  private envKey(projectKey: string, environmentKey: string): string {
    return `${projectKey}:${environmentKey}`;
  }

  // ---- Projects ----
  getProjects(): Project[] {
    return structuredClone(this.projects);
  }

  createProject(input: CreateProjectInput): Project {
    if (this.projects.some((p) => p.key === input.key)) {
      throw new Error(`Project key "${input.key}" already exists.`);
    }
    const envs: Environment[] = (
      input.environments && input.environments.length > 0
        ? input.environments
        : [
            { name: 'Production', key: 'production', color: '00A47C', critical: true, requireComments: true },
            { name: 'Test', key: 'test', color: '405BFF', critical: false, requireComments: false },
          ]
    ).map((e) => ({
      _id: randomHex(24),
      key: e.key,
      name: e.name,
      apiKey: `sdk-${makeUuid()}`,
      mobileKey: `mob-${makeUuid()}`,
      color: e.color.replace('#', ''),
      defaultTtl: 0,
      secureMode: Boolean(e.critical),
      defaultTrackEvents: false,
      requireComments: Boolean(e.requireComments),
      confirmChanges: Boolean(e.critical),
      critical: Boolean(e.critical),
      tags: [],
    }));

    const project: Project = {
      _id: uid('proj'),
      key: input.key,
      name: input.name,
      tags: input.tags,
      includeInSnippetByDefault: true,
      defaultClientSideAvailability: { usingMobileKey: true, usingEnvironmentId: true },
      environments: envs,
    };

    this.projects.push(project);
    this.flagsByProject[project.key] = [];
    for (const env of envs) {
      this.segmentsByProjectEnv[this.envKey(project.key, env.key)] = [];
      this.contextsByProjectEnv[this.envKey(project.key, env.key)] = [];
    }

    this.recordAudit({
      kind: 'project',
      name: project.name,
      titleVerb: 'created project',
      shortDescription: `Created project ${project.name} (${project.key}) with ${envs.length} environments`,
      description: `Created project "${project.name}".`,
      target: { name: project.name, resources: [`proj/${project.key}`] },
    });

    return structuredClone(project);
  }

  patchProject(projectKey: string, patch: JsonPatchOp[], comment?: string): Project {
    const project = this.projects.find((p) => p.key === projectKey);
    if (!project) throw new Error(`Project "${projectKey}" not found.`);
    const previousVersion = { key: project.key, name: project.name, tags: [...project.tags] };

    for (const op of patch) {
      if (op.path === '/name' && typeof op.value === 'string') project.name = op.value;
      if (op.path === '/tags' && Array.isArray(op.value)) project.tags = op.value as string[];
    }

    const currentVersion = { key: project.key, name: project.name, tags: [...project.tags] };

    this.recordAudit({
      kind: 'project',
      name: project.name,
      titleVerb: 'updated project',
      shortDescription: `Updated settings for project ${project.name}`,
      description: `Applied ${patch.length} change(s) to project ${project.key}.`,
      comment,
      target: { name: project.name, resources: [`proj/${project.key}`] },
      previousVersion,
      currentVersion,
      delta: patch,
    });

    return structuredClone(project);
  }

  deleteProject(projectKey: string): void {
    const idx = this.projects.findIndex((p) => p.key === projectKey);
    if (idx === -1) throw new Error(`Project "${projectKey}" not found.`);
    if (this.projects.length <= 1) throw new Error('Cannot delete the only remaining project.');
    const [removed] = this.projects.splice(idx, 1);
    delete this.flagsByProject[projectKey];
    for (const env of removed.environments) {
      delete this.segmentsByProjectEnv[this.envKey(projectKey, env.key)];
      delete this.contextsByProjectEnv[this.envKey(projectKey, env.key)];
    }

    this.recordAudit({
      kind: 'project',
      name: removed.name,
      titleVerb: 'deleted project',
      shortDescription: `Deleted project ${removed.name} (${removed.key})`,
      description: `Permanently removed project "${removed.name}".`,
      target: { name: removed.name, resources: [`proj/${removed.key}`] },
    });
  }

  // ---- Environments ----
  createEnvironment(projectKey: string, input: CreateEnvironmentInput): Environment {
    const project = this.projects.find((p) => p.key === projectKey);
    if (!project) throw new Error(`Project "${projectKey}" not found.`);
    if (project.environments.some((e) => e.key === input.key)) {
      throw new Error(`Environment key "${input.key}" already exists in ${project.name}.`);
    }

    const env: Environment = {
      _id: randomHex(24),
      key: input.key,
      name: input.name,
      apiKey: `sdk-${makeUuid()}`,
      mobileKey: `mob-${makeUuid()}`,
      color: input.color.replace('#', ''),
      defaultTtl: input.defaultTtl,
      secureMode: input.critical,
      defaultTrackEvents: false,
      requireComments: input.requireComments,
      confirmChanges: input.confirmChanges,
      critical: input.critical,
      tags: [],
    };
    project.environments.push(env);

    // Initialize env config on all existing project flags
    const flags = this.flagsByProject[projectKey] || [];
    for (const flag of flags) {
      flag.environments[env.key] = {
        on: false,
        archived: flag.archived,
        lastModified: Date.now(),
        version: 1,
        targets: [],
        rules: [],
        fallthrough: { variation: flag.defaults?.onVariation ?? 0 },
        offVariation: flag.defaults?.offVariation ?? (flag.variations.length > 1 ? 1 : 0),
        prerequisites: [],
      };
    }

    this.segmentsByProjectEnv[this.envKey(projectKey, env.key)] = [];
    this.contextsByProjectEnv[this.envKey(projectKey, env.key)] = [];

    this.recordAudit({
      kind: 'environment',
      name: env.name,
      titleVerb: 'created environment',
      shortDescription: `Created environment ${env.name} (${env.key}) in ${project.name}`,
      description: `Added environment "${env.name}" to project "${project.name}".`,
      target: { name: env.name, resources: [`proj/${projectKey}:env/${env.key}`] },
    });

    return structuredClone(env);
  }

  patchEnvironment(projectKey: string, envKey: string, patch: JsonPatchOp[], comment?: string): Environment {
    const project = this.projects.find((p) => p.key === projectKey);
    if (!project) throw new Error(`Project "${projectKey}" not found.`);
    const env = project.environments.find((e) => e.key === envKey);
    if (!env) throw new Error(`Environment "${envKey}" not found.`);
    const previousVersion = {
      key: env.key,
      name: env.name,
      color: env.color,
      critical: env.critical,
      requireComments: env.requireComments,
      confirmChanges: env.confirmChanges,
      defaultTtl: env.defaultTtl,
      secureMode: env.secureMode,
    };

    for (const op of patch) {
      if (op.path === '/name' && typeof op.value === 'string') env.name = op.value;
      if (op.path === '/color' && typeof op.value === 'string') env.color = op.value.replace('#', '');
      if (op.path === '/critical' && typeof op.value === 'boolean') env.critical = op.value;
      if (op.path === '/requireComments' && typeof op.value === 'boolean') env.requireComments = op.value;
      if (op.path === '/confirmChanges' && typeof op.value === 'boolean') env.confirmChanges = op.value;
      if (op.path === '/defaultTtl' && typeof op.value === 'number') env.defaultTtl = op.value;
      if (op.path === '/secureMode' && typeof op.value === 'boolean') env.secureMode = op.value;
    }

    const currentVersion = {
      key: env.key,
      name: env.name,
      color: env.color,
      critical: env.critical,
      requireComments: env.requireComments,
      confirmChanges: env.confirmChanges,
      defaultTtl: env.defaultTtl,
      secureMode: env.secureMode,
    };

    this.recordAudit({
      kind: 'environment',
      name: env.name,
      titleVerb: 'updated environment',
      shortDescription: `Updated configuration for environment ${env.name}`,
      description: `Applied ${patch.length} patch operation(s) to environment "${env.key}".`,
      comment,
      target: { name: env.name, resources: [`proj/${projectKey}:env/${env.key}`] },
      previousVersion,
      currentVersion,
      delta: patch,
    });

    return structuredClone(env);
  }

  rotateEnvironmentKey(projectKey: string, envKey: string, keyType: 'apiKey' | 'mobileKey'): Environment {
    const project = this.projects.find((p) => p.key === projectKey);
    if (!project) throw new Error(`Project "${projectKey}" not found.`);
    const env = project.environments.find((e) => e.key === envKey);
    if (!env) throw new Error(`Environment "${envKey}" not found.`);

    if (keyType === 'apiKey') {
      env.apiKey = `sdk-${makeUuid()}`;
    } else {
      env.mobileKey = `mob-${makeUuid()}`;
    }

    this.recordAudit({
      kind: 'environment',
      name: env.name,
      titleVerb: 'reset SDK key for',
      shortDescription: `Rotated ${keyType === 'apiKey' ? 'Server-side SDK key' : 'Mobile key'} for ${env.name}`,
      description: `Generated a fresh ${keyType} for environment "${env.key}".`,
      target: { name: env.name, resources: [`proj/${projectKey}:env/${env.key}`] },
    });

    return structuredClone(env);
  }

  deleteEnvironment(projectKey: string, envKey: string): void {
    const project = this.projects.find((p) => p.key === projectKey);
    if (!project) throw new Error(`Project "${projectKey}" not found.`);
    if (project.environments.length <= 1) throw new Error('A project must retain at least one environment.');
    const idx = project.environments.findIndex((e) => e.key === envKey);
    if (idx === -1) throw new Error(`Environment "${envKey}" not found.`);
    const [removed] = project.environments.splice(idx, 1);

    for (const flag of this.flagsByProject[projectKey] || []) {
      delete flag.environments[envKey];
    }
    delete this.segmentsByProjectEnv[this.envKey(projectKey, envKey)];
    delete this.contextsByProjectEnv[this.envKey(projectKey, envKey)];

    this.recordAudit({
      kind: 'environment',
      name: removed.name,
      titleVerb: 'deleted environment',
      shortDescription: `Deleted environment ${removed.name} (${removed.key}) from ${project.name}`,
      description: `Removed environment "${removed.key}" and its targeting configs.`,
      target: { name: removed.name, resources: [`proj/${projectKey}:env/${removed.key}`] },
    });
  }

  // ---- Feature Flags ----
  getFlags(projectKey: string): FeatureFlag[] {
    return structuredClone(this.flagsByProject[projectKey] || []);
  }

  getFlag(projectKey: string, flagKey: string): FeatureFlag {
    const flag = (this.flagsByProject[projectKey] || []).find((f) => f.key === flagKey);
    if (!flag) throw new Error(`Feature flag "${flagKey}" not found.`);
    return structuredClone(flag);
  }

  createFlag(projectKey: string, input: CreateFlagInput): FeatureFlag {
    const project = this.projects.find((p) => p.key === projectKey);
    if (!project) throw new Error(`Project "${projectKey}" not found.`);
    const list = this.flagsByProject[projectKey] || (this.flagsByProject[projectKey] = []);
    if (list.some((f) => f.key === input.key)) {
      throw new Error(`Flag key "${input.key}" already exists in this project.`);
    }

    const variations: Variation[] = input.variations.map((v) => ({
      _id: uid('var'),
      value: v.value,
      name: v.name,
      description: v.description,
    }));

    const isBoolean =
      variations.length === 2 &&
      typeof variations[0].value === 'boolean' &&
      typeof variations[1].value === 'boolean';

    const environments: Record<string, FlagEnvironmentConfig> = {};
    for (const env of project.environments) {
      environments[env.key] = {
        on: false,
        archived: false,
        lastModified: Date.now(),
        version: 1,
        targets: [],
        rules: [],
        fallthrough: { variation: input.defaults.onVariation },
        offVariation: input.defaults.offVariation,
        prerequisites: [],
      };
    }

    const flag: FeatureFlag = {
      key: input.key,
      name: input.name,
      description: input.description,
      kind: isBoolean ? 'boolean' : 'multivariate',
      creationDate: Date.now(),
      includeInSnippet: input.clientSideAvailability.usingEnvironmentId,
      clientSideAvailability: input.clientSideAvailability,
      temporary: input.temporary,
      archived: false,
      tags: input.tags,
      variations,
      defaults: input.defaults,
      maintainer: this.actor,
      environments,
    };

    list.unshift(flag);

    this.recordAudit({
      kind: 'flag',
      name: flag.name,
      titleVerb: 'created flag',
      shortDescription: `Created ${flag.kind} flag "${flag.name}" (${flag.key})`,
      description: `Created feature flag "${flag.key}" in project "${project.name}".`,
      target: { name: flag.name, resources: [`proj/${projectKey}:flag/${flag.key}`] },
      currentVersion: {
        key: flag.key,
        name: flag.name,
        description: flag.description,
        kind: flag.kind,
        temporary: flag.temporary,
        tags: [...flag.tags],
        variations: structuredClone(flag.variations),
      },
    });

    return structuredClone(flag);
  }

  semanticPatchFlag(
    projectKey: string,
    flagKey: string,
    environmentKey: string | undefined,
    instructions: SemanticPatchInstruction[],
    comment?: string
  ): FeatureFlag {
    const flag = (this.flagsByProject[projectKey] || []).find((f) => f.key === flagKey);
    if (!flag) throw new Error(`Flag "${flagKey}" not found.`);

    const envCfg = environmentKey ? flag.environments[environmentKey] : undefined;
    const previousVersion = environmentKey && envCfg
      ? {
          variations: structuredClone(flag.variations),
          archived: flag.archived,
          environments: { [environmentKey]: structuredClone(envCfg) },
        }
      : {
          variations: structuredClone(flag.variations),
          archived: flag.archived,
        };
    const summaries: string[] = [];

    const findVarIndexById = (varId: unknown): number => {
      const idx = flag.variations.findIndex((v) => v._id === varId);
      return idx >= 0 ? idx : 0;
    };

    for (const inst of instructions) {
      switch (inst.kind) {
        case 'turnFlagOn':
          if (envCfg) {
            envCfg.on = true;
            summaries.push(`Turned targeting ON in ${environmentKey}`);
          }
          break;
        case 'turnFlagOff':
          if (envCfg) {
            envCfg.on = false;
            summaries.push(`Turned targeting OFF in ${environmentKey}`);
          }
          break;
        case 'updateOffVariation':
          if (envCfg) {
            envCfg.offVariation = findVarIndexById(inst.variationId);
            summaries.push(`Updated off variation in ${environmentKey}`);
          }
          break;
        case 'updateFallthroughVariationOrRollout':
          if (envCfg) {
            if (inst.variationId) {
              envCfg.fallthrough = { variation: findVarIndexById(inst.variationId) };
              summaries.push(`Updated default rule variation in ${environmentKey}`);
            } else if (inst.rolloutWeights && typeof inst.rolloutWeights === 'object') {
              const weightsMap = inst.rolloutWeights as Record<string, number>;
              envCfg.fallthrough = {
                rollout: {
                  bucketBy: (inst.rolloutBucketBy as string) || 'key',
                  contextKind: (inst.rolloutContextKind as string) || 'user',
                  variations: Object.entries(weightsMap).map(([vId, weight]) => ({
                    variation: findVarIndexById(vId),
                    weight: Number(weight),
                  })),
                },
              };
              summaries.push(`Updated default percentage rollout in ${environmentKey}`);
            }
          }
          break;
        case 'replaceTargets':
          if (envCfg && Array.isArray(inst.targets)) {
            envCfg.targets = structuredClone(inst.targets as FlagEnvironmentConfig['targets']);
            summaries.push(`Updated individual context targets in ${environmentKey}`);
          }
          break;
        case 'addTargets':
          if (envCfg) {
            const varIdx = findVarIndexById(inst.variationId);
            const ctxKind = (inst.contextKind as string) || 'user';
            const values = (inst.values as string[]) || [];
            // Remove values from any other target of same kind first
            for (const t of envCfg.targets) {
              if ((t.contextKind || 'user') === ctxKind) {
                t.values = t.values.filter((v) => !values.includes(v));
              }
            }
            let existing = envCfg.targets.find(
              (t) => t.variation === varIdx && (t.contextKind || 'user') === ctxKind
            );
            if (!existing) {
              existing = { contextKind: ctxKind, variation: varIdx, values: [] };
              envCfg.targets.push(existing);
            }
            existing.values = Array.from(new Set([...existing.values, ...values]));
            envCfg.targets = envCfg.targets.filter((t) => t.values.length > 0);
            summaries.push(`Added ${values.join(', ')} to individual targets in ${environmentKey}`);
          }
          break;
        case 'removeTargets':
          if (envCfg) {
            const ctxKind = (inst.contextKind as string) || 'user';
            const values = (inst.values as string[]) || [];
            for (const t of envCfg.targets) {
              if ((t.contextKind || 'user') === ctxKind) {
                t.values = t.values.filter((v) => !values.includes(v));
              }
            }
            envCfg.targets = envCfg.targets.filter((t) => t.values.length > 0);
            summaries.push(`Removed ${values.join(', ')} from individual targets in ${environmentKey}`);
          }
          break;
        case 'replaceRules':
          if (envCfg && Array.isArray(inst.rules)) {
            envCfg.rules = structuredClone(inst.rules as TargetingRule[]);
            summaries.push(`Updated targeting rules (${envCfg.rules.length}) in ${environmentKey}`);
          }
          break;
        case 'addRule':
          if (envCfg) {
            const newRule: TargetingRule = {
              _id: uid('rule'),
              description: (inst.description as string) || '',
              clauses: (inst.clauses as Clause[]) || [],
              variation: inst.variationId ? findVarIndexById(inst.variationId) : undefined,
              rollout: inst.rolloutWeights
                ? {
                    bucketBy: (inst.rolloutBucketBy as string) || 'key',
                    contextKind: (inst.rolloutContextKind as string) || 'user',
                    variations: Object.entries(inst.rolloutWeights as Record<string, number>).map(
                      ([vId, weight]) => ({ variation: findVarIndexById(vId), weight: Number(weight) })
                    ),
                  }
                : undefined,
            };
            envCfg.rules.push(newRule);
            summaries.push(`Added targeting rule in ${environmentKey}`);
          }
          break;
        case 'removeRule':
          if (envCfg) {
            envCfg.rules = envCfg.rules.filter((r) => r._id !== inst.ruleId);
            summaries.push(`Removed targeting rule in ${environmentKey}`);
          }
          break;
        case 'replacePrerequisites':
          if (envCfg && Array.isArray(inst.prerequisites)) {
            envCfg.prerequisites = structuredClone(
              inst.prerequisites as FlagEnvironmentConfig['prerequisites']
            );
            summaries.push(`Updated prerequisites (${envCfg.prerequisites.length}) in ${environmentKey}`);
          }
          break;
        case 'addVariation': {
          flag.variations.push({
            _id: uid('var'),
            value: inst.value as Variation['value'],
            name: (inst.name as string) || undefined,
            description: (inst.description as string) || undefined,
          });
          summaries.push(`Added variation "${(inst.name as string) || String(inst.value)}"`);
          break;
        }
        case 'updateVariation': {
          const targetVar = flag.variations.find((v) => v._id === inst.variationId);
          if (targetVar) {
            if ('value' in inst) targetVar.value = inst.value as Variation['value'];
            if ('name' in inst) targetVar.name = inst.name as string;
            if ('description' in inst) targetVar.description = inst.description as string;
            summaries.push(`Updated variation "${targetVar.name || String(targetVar.value)}"`);
          }
          break;
        }
        case 'removeVariation': {
          const idx = flag.variations.findIndex((v) => v._id === inst.variationId);
          if (idx >= 0) {
            if (flag.variations.length <= 2) {
              throw new Error('A feature flag must have at least two variations.');
            }
            const [removedVar] = flag.variations.splice(idx, 1);
            // Re-index variation references across environments
            for (const cfg of Object.values(flag.environments)) {
              if (cfg.offVariation === idx) cfg.offVariation = 0;
              else if (cfg.offVariation > idx) cfg.offVariation -= 1;

              if (cfg.fallthrough.variation !== undefined) {
                if (cfg.fallthrough.variation === idx) cfg.fallthrough.variation = 0;
                else if (cfg.fallthrough.variation > idx) cfg.fallthrough.variation -= 1;
              }
              for (const t of cfg.targets) {
                if (t.variation > idx) t.variation -= 1;
              }
              for (const r of cfg.rules) {
                if (r.variation !== undefined && r.variation > idx) r.variation -= 1;
              }
            }
            summaries.push(`Removed variation "${removedVar.name || String(removedVar.value)}"`);
          }
          break;
        }
        case 'archiveFlag':
          flag.archived = true;
          flag.archivedDate = Date.now();
          for (const cfg of Object.values(flag.environments)) cfg.archived = true;
          summaries.push('Archived flag');
          break;
        case 'restoreFlag':
          flag.archived = false;
          flag.archivedDate = undefined;
          for (const cfg of Object.values(flag.environments)) cfg.archived = false;
          summaries.push('Restored flag from archive');
          break;
        default:
          break;
      }
    }

    if (envCfg) {
      envCfg.lastModified = Date.now();
      envCfg.version += 1;
    }

    const currentVersion = environmentKey && envCfg
      ? {
          variations: structuredClone(flag.variations),
          archived: flag.archived,
          environments: { [environmentKey]: structuredClone(envCfg) },
        }
      : {
          variations: structuredClone(flag.variations),
          archived: flag.archived,
        };

    this.recordAudit({
      kind: 'flag',
      name: flag.name,
      titleVerb: 'updated',
      shortDescription: summaries.join(' · ') || `Updated ${flag.name}`,
      description: summaries.join('\n') || `Applied semantic patch to ${flag.key}`,
      comment,
      target: {
        name: flag.name,
        resources: [
          environmentKey
            ? `proj/${projectKey}:env/${environmentKey}:flag/${flag.key}`
            : `proj/${projectKey}:flag/${flag.key}`,
        ],
      },
      previousVersion,
      currentVersion,
      instructions,
    });

    return structuredClone(flag);
  }

  jsonPatchFlag(projectKey: string, flagKey: string, patch: JsonPatchOp[], comment?: string): FeatureFlag {
    const flag = (this.flagsByProject[projectKey] || []).find((f) => f.key === flagKey);
    if (!flag) throw new Error(`Flag "${flagKey}" not found.`);

    const previousVersion = {
      name: flag.name,
      description: flag.description,
      temporary: flag.temporary,
      archived: flag.archived,
      tags: [...flag.tags],
      clientSideAvailability: flag.clientSideAvailability ? structuredClone(flag.clientSideAvailability) : undefined,
    };

    const changes: string[] = [];
    for (const op of patch) {
      if (op.path === '/name' && typeof op.value === 'string') {
        flag.name = op.value;
        changes.push(`Renamed flag to "${op.value}"`);
      } else if (op.path === '/description' && typeof op.value === 'string') {
        flag.description = op.value;
        changes.push('Updated description');
      } else if (op.path === '/temporary' && typeof op.value === 'boolean') {
        flag.temporary = op.value;
        changes.push(`Marked flag as ${op.value ? 'temporary' : 'permanent'}`);
      } else if (op.path === '/archived' && typeof op.value === 'boolean') {
        flag.archived = op.value;
        flag.archivedDate = op.value ? Date.now() : undefined;
        for (const cfg of Object.values(flag.environments)) cfg.archived = op.value;
        changes.push(op.value ? 'Archived flag' : 'Restored flag');
      } else if (op.path === '/tags' && Array.isArray(op.value)) {
        flag.tags = op.value as string[];
        changes.push('Updated tags');
      } else if (op.path === '/clientSideAvailability' && op.value && typeof op.value === 'object') {
        flag.clientSideAvailability = op.value as FeatureFlag['clientSideAvailability'];
        flag.includeInSnippet = flag.clientSideAvailability?.usingEnvironmentId;
        changes.push('Updated client-side SDK availability');
      }
    }

    const currentVersion = {
      name: flag.name,
      description: flag.description,
      temporary: flag.temporary,
      archived: flag.archived,
      tags: [...flag.tags],
      clientSideAvailability: flag.clientSideAvailability ? structuredClone(flag.clientSideAvailability) : undefined,
    };

    this.recordAudit({
      kind: 'flag',
      name: flag.name,
      titleVerb: 'updated settings for',
      shortDescription: changes.join(' · ') || `Updated settings for ${flag.name}`,
      description: changes.join('\n') || `Updated metadata on ${flag.key}.`,
      comment,
      target: { name: flag.name, resources: [`proj/${projectKey}:flag/${flag.key}`] },
      previousVersion,
      currentVersion,
      delta: patch,
    });

    return structuredClone(flag);
  }

  deleteFlag(projectKey: string, flagKey: string): void {
    const list = this.flagsByProject[projectKey] || [];
    const idx = list.findIndex((f) => f.key === flagKey);
    if (idx === -1) throw new Error(`Flag "${flagKey}" not found.`);
    const [removed] = list.splice(idx, 1);

    this.recordAudit({
      kind: 'flag',
      name: removed.name,
      titleVerb: 'deleted flag',
      shortDescription: `Permanently deleted flag "${removed.name}" (${removed.key})`,
      description: `Removed feature flag "${removed.key}" from project "${projectKey}".`,
      target: { name: removed.name, resources: [`proj/${projectKey}:flag/${removed.key}`] },
    });
  }

  // ---- Segments ----
  getSegments(projectKey: string, environmentKey: string): Segment[] {
    return structuredClone(this.segmentsByProjectEnv[this.envKey(projectKey, environmentKey)] || []);
  }

  createSegment(projectKey: string, environmentKey: string, input: CreateSegmentInput): Segment {
    const key = this.envKey(projectKey, environmentKey);
    const list = this.segmentsByProjectEnv[key] || (this.segmentsByProjectEnv[key] = []);
    if (list.some((s) => s.key === input.key)) {
      throw new Error(`Segment key "${input.key}" already exists in ${environmentKey}.`);
    }

    const segment: Segment = {
      key: input.key,
      name: input.name,
      description: input.description,
      tags: input.tags,
      creationDate: Date.now(),
      included: [],
      excluded: [],
      rules: [],
      version: 1,
    };

    list.unshift(segment);

    this.recordAudit({
      kind: 'segment',
      name: segment.name,
      titleVerb: 'created segment',
      shortDescription: `Created segment "${segment.name}" (${segment.key}) in ${environmentKey}`,
      description: `Created audience segment "${segment.key}".`,
      target: {
        name: segment.name,
        resources: [`proj/${projectKey}:env/${environmentKey}:segment/${segment.key}`],
      },
    });

    return structuredClone(segment);
  }

  updateSegment(
    projectKey: string,
    environmentKey: string,
    segmentKey: string,
    updated: Partial<Pick<Segment, 'name' | 'description' | 'tags' | 'included' | 'excluded' | 'rules'>>,
    comment?: string
  ): Segment {
    const list = this.segmentsByProjectEnv[this.envKey(projectKey, environmentKey)] || [];
    const seg = list.find((s) => s.key === segmentKey);
    if (!seg) throw new Error(`Segment "${segmentKey}" not found.`);

    const previousVersion = {
      key: seg.key,
      name: seg.name,
      description: seg.description,
      tags: [...seg.tags],
      included: [...seg.included],
      excluded: [...seg.excluded],
      rules: structuredClone(seg.rules),
    };

    if (updated.name !== undefined) seg.name = updated.name;
    if (updated.description !== undefined) seg.description = updated.description;
    if (updated.tags !== undefined) seg.tags = updated.tags;
    if (updated.included !== undefined) seg.included = updated.included;
    if (updated.excluded !== undefined) seg.excluded = updated.excluded;
    if (updated.rules !== undefined) seg.rules = structuredClone(updated.rules);
    seg.version += 1;

    const currentVersion = {
      key: seg.key,
      name: seg.name,
      description: seg.description,
      tags: [...seg.tags],
      included: [...seg.included],
      excluded: [...seg.excluded],
      rules: structuredClone(seg.rules),
    };

    this.recordAudit({
      kind: 'segment',
      name: seg.name,
      titleVerb: 'updated segment',
      shortDescription: `Updated targeting rules and targets for segment "${seg.name}" in ${environmentKey}`,
      description: `Updated segment "${seg.key}" (version ${seg.version}).`,
      comment,
      target: {
        name: seg.name,
        resources: [`proj/${projectKey}:env/${environmentKey}:segment/${seg.key}`],
      },
      previousVersion,
      currentVersion,
      delta: updated,
    });

    return structuredClone(seg);
  }

  deleteSegment(projectKey: string, environmentKey: string, segmentKey: string): void {
    const list = this.segmentsByProjectEnv[this.envKey(projectKey, environmentKey)] || [];
    const idx = list.findIndex((s) => s.key === segmentKey);
    if (idx === -1) throw new Error(`Segment "${segmentKey}" not found.`);
    const [removed] = list.splice(idx, 1);

    this.recordAudit({
      kind: 'segment',
      name: removed.name,
      titleVerb: 'deleted segment',
      shortDescription: `Deleted segment "${removed.name}" (${removed.key}) from ${environmentKey}`,
      description: `Permanently removed segment "${removed.key}".`,
      target: {
        name: removed.name,
        resources: [`proj/${projectKey}:env/${environmentKey}:segment/${removed.key}`],
      },
    });
  }

  // ---- Contexts ----
  getContexts(projectKey: string, environmentKey: string): ContextInstance[] {
    return structuredClone(this.contextsByProjectEnv[this.envKey(projectKey, environmentKey)] || []);
  }

  addContext(projectKey: string, environmentKey: string, ctx: Omit<ContextInstance, 'id' | 'lastSeen'>): ContextInstance {
    const key = this.envKey(projectKey, environmentKey);
    const list = this.contextsByProjectEnv[key] || (this.contextsByProjectEnv[key] = []);
    const instance: ContextInstance = {
      ...ctx,
      id: uid('ctx'),
      lastSeen: Date.now(),
    };
    list.unshift(instance);
    return structuredClone(instance);
  }

  // ---- Real Flag Evaluation Engine ----
  evaluateClause(
    clause: Clause,
    context: ContextInstance,
    segments: Segment[],
    visitedSegments: Set<string> = new Set()
  ): boolean {
    if (clause.op === 'segmentMatch') {
      const matched = clause.values.some((segKey) => {
        const segId = String(segKey);
        if (visitedSegments.has(segId) || visitedSegments.size >= 16) return false;
        const seg = segments.find((s) => s.key === segId);
        if (!seg) return false;
        if (seg.excluded.includes(context.key)) return false;
        if (seg.included.includes(context.key)) return true;
        const nextVisited = new Set(visitedSegments);
        nextVisited.add(segId);
        return seg.rules.some((r) =>
          r.clauses.every((c) => this.evaluateClause(c, context, segments, nextVisited))
        );
      });
      return clause.negate ? !matched : matched;
    }

    if (clause.contextKind && clause.contextKind !== context.kind) {
      return clause.negate;
    }

    const attrVal =
      clause.attribute === 'key'
        ? context.key
        : clause.attribute === 'name'
          ? context.name
          : clause.attribute === 'kind'
            ? context.kind
            : context.attributes[clause.attribute];

    if (attrVal === undefined || attrVal === null) {
      return clause.negate;
    }

    const attrStr = String(attrVal);
    const attrNum = Number(attrVal);

    const matched = clause.values.some((targetVal) => {
      const tStr = String(targetVal);
      switch (clause.op) {
        case 'in':
          return attrStr === tStr;
        case 'startsWith':
          return attrStr.startsWith(tStr);
        case 'endsWith':
          return attrStr.endsWith(tStr);
        case 'contains':
          return attrStr.includes(tStr);
        case 'matches':
          try {
            if (tStr.length > 200 || attrStr.length > 2000) return false;
            // Reject nested quantifiers that can trigger catastrophic backtracking
            if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(tStr)) return false;
            return new RegExp(tStr).test(attrStr);
          } catch {
            return false;
          }
        case 'lessThan':
          return !Number.isNaN(attrNum) && attrNum < Number(targetVal);
        case 'lessThanOrEqual':
          return !Number.isNaN(attrNum) && attrNum <= Number(targetVal);
        case 'greaterThan':
          return !Number.isNaN(attrNum) && attrNum > Number(targetVal);
        case 'greaterThanOrEqual':
          return !Number.isNaN(attrNum) && attrNum >= Number(targetVal);
        case 'semVerEqual':
          return compareSemVer(attrStr, tStr) === 0;
        case 'semVerLessThan':
          return compareSemVer(attrStr, tStr) < 0;
        case 'semVerGreaterThan':
          return compareSemVer(attrStr, tStr) > 0;
        case 'before':
          return Date.parse(attrStr) < Date.parse(tStr);
        case 'after':
          return Date.parse(attrStr) > Date.parse(tStr);
        default:
          return attrStr === tStr;
      }
    });

    return clause.negate ? !matched : matched;
  }

  evaluateFlagForContext(
    projectKey: string,
    environmentKey: string,
    flag: FeatureFlag,
    context: ContextInstance,
    segmentsOverride?: Segment[],
    allFlagsOverride?: FeatureFlag[],
    visitedKeys: Set<string> = new Set()
  ): EvaluationResult {
    const MAX_PREREQ_DEPTH = 16;
    const cfg = flag.environments[environmentKey];
    const safeVar = (idx: number) => flag.variations[idx] || flag.variations[0];
    if (!cfg) {
      return { variationIndex: 0, variation: safeVar(0), reason: 'No environment config' };
    }
    if (visitedKeys.has(flag.key) || visitedKeys.size >= MAX_PREREQ_DEPTH) {
      return {
        variationIndex: cfg.offVariation,
        variation: safeVar(cfg.offVariation),
        reason: 'Circular prerequisite dependency detected',
      };
    }
    if (!cfg.on) {
      return {
        variationIndex: cfg.offVariation,
        variation: safeVar(cfg.offVariation),
        reason: 'Flag targeting is Off',
      };
    }

    const segments = segmentsOverride ?? this.getSegments(projectKey, environmentKey);
    const allFlags = allFlagsOverride ?? this.getFlags(projectKey);
    const nextVisited = new Set(visitedKeys);
    nextVisited.add(flag.key);

    // Check prerequisites
    for (const prereq of cfg.prerequisites || []) {
      const prereqFlag = allFlags.find((f) => f.key === prereq.key);
      if (prereqFlag) {
        const prereqEval = this.evaluateFlagForContext(
          projectKey,
          environmentKey,
          prereqFlag,
          context,
          segments,
          allFlags,
          nextVisited
        );
        if (prereqEval.variationIndex !== prereq.variation) {
          return {
            variationIndex: cfg.offVariation,
            variation: safeVar(cfg.offVariation),
            reason: `Prerequisite "${prereq.key}" not satisfied`,
          };
        }
      }
    }

    // Check individual targets
    for (const target of cfg.targets || []) {
      const kindMatch = !target.contextKind || target.contextKind === context.kind;
      if (kindMatch && target.values.includes(context.key)) {
        return {
          variationIndex: target.variation,
          variation: safeVar(target.variation),
          reason: `Individual ${context.kind} target match`,
          isIndividualTarget: true,
        };
      }
    }

    // Check targeting rules
    for (let i = 0; i < (cfg.rules || []).length; i++) {
      const rule = cfg.rules[i];
      const matches = rule.clauses.length > 0 && rule.clauses.every((c) => this.evaluateClause(c, context, segments));
      if (matches) {
        if (rule.variation !== undefined) {
          return {
            variationIndex: rule.variation,
            variation: safeVar(rule.variation),
            reason: `Matched Rule ${i + 1}${rule.description ? `: ${rule.description}` : ''}`,
            ruleIndex: i,
          };
        }
        if (rule.rollout && rule.rollout.variations.length > 0) {
          const bucketAttr = rule.rollout.bucketBy || 'key';
          const bucketSeedVal =
            bucketAttr === 'key' ? context.key : String(context.attributes[bucketAttr] ?? context.key);
          const bucket = bucketHash(`${flag.key}:${rule._id}:${bucketSeedVal}`);
          let sum = 0;
          for (const wv of rule.rollout.variations) {
            sum += wv.weight;
            if (bucket < sum) {
              return {
                variationIndex: wv.variation,
                variation: safeVar(wv.variation),
                reason: `Rule ${i + 1} rollout (${Math.round(wv.weight / 1000)}% bucket)`,
                ruleIndex: i,
              };
            }
          }
        }
      }
    }

    // Fallthrough
    if (cfg.fallthrough.variation !== undefined) {
      return {
        variationIndex: cfg.fallthrough.variation,
        variation: safeVar(cfg.fallthrough.variation),
        reason: 'Default rule (fallthrough)',
      };
    }

    if (cfg.fallthrough.rollout && cfg.fallthrough.rollout.variations.length > 0) {
      const bucketAttr = cfg.fallthrough.rollout.bucketBy || 'key';
      const bucketSeedVal =
        bucketAttr === 'key' ? context.key : String(context.attributes[bucketAttr] ?? context.key);
      const bucket = bucketHash(`${flag.key}:fallthrough:${bucketSeedVal}`);
      let sum = 0;
      for (const wv of cfg.fallthrough.rollout.variations) {
        sum += wv.weight;
        if (bucket < sum) {
          return {
            variationIndex: wv.variation,
            variation: safeVar(wv.variation),
            reason: `Default rollout (${Math.round(wv.weight / 1000)}% bucket)`,
          };
        }
      }
    }

    return {
      variationIndex: cfg.offVariation,
      variation: safeVar(cfg.offVariation),
      reason: 'Fallback off variation',
    };
  }

  // ---- Audit Log ----
  getAuditLogs(params?: {
    q?: string;
    kind?: string;
    spec?: string;
    projectKey?: string;
    environmentKey?: string;
    flagKey?: string;
    scope?: 'environment' | 'project' | 'all';
    limit?: number;
    before?: number;
    after?: number;
  }): AuditLogEntry[] {
    let items = [...this.auditLogs];
    if (params?.before !== undefined) {
      items = items.filter((a) => a.date < params.before!);
    }
    if (params?.after !== undefined) {
      items = items.filter((a) => a.date >= params.after!);
    }
    if (params?.kind && params.kind !== 'all') {
      items = items.filter((a) => a.kind === params.kind);
    }
    if (params?.spec) {
      const normalizedSpec = params.spec.slice(0, 200).toLowerCase().replace(/\*+/g, '*');
      const parts = normalizedSpec.split('*').filter(Boolean);
      const matchesSpec = (resource: string): boolean => {
        if (parts.length === 0) return true;
        const lower = resource.toLowerCase();
        let searchFrom = 0;
        for (const part of parts) {
          const foundAt = lower.indexOf(part, searchFrom);
          if (foundAt === -1) return false;
          searchFrom = foundAt + part.length;
        }
        return true;
      };
      items = items.filter((a) => (a.target?.resources || []).some(matchesSpec));
    } else if (params?.scope === 'environment' && params.projectKey && params.environmentKey) {
      const projPrefix = `proj/${params.projectKey.toLowerCase()}`;
      const envSegment = `:env/${params.environmentKey.toLowerCase()}`;
      items = items.filter((a) =>
        (a.target?.resources || []).some((r) => {
          const lower = r.toLowerCase();
          return lower.includes(projPrefix) && lower.includes(envSegment);
        })
      );
    } else if (params?.scope === 'project' && params.projectKey) {
      const projPrefix = `proj/${params.projectKey.toLowerCase()}`;
      items = items.filter((a) =>
        (a.target?.resources || []).some((r) => r.toLowerCase().includes(projPrefix))
      );
    }
    if (params?.flagKey && params.flagKey !== 'all') {
      const flagToken = `:flag/${params.flagKey.toLowerCase()}`;
      items = items.filter((a) =>
        (a.target?.resources || []).some((r) => r.toLowerCase().includes(flagToken))
      );
    }
    if (params?.q) {
      const q = params.q.toLowerCase();
      items = items.filter((a) => {
        const actorName = `${a.member?.firstName || ''} ${a.member?.lastName || ''}`.trim().toLowerCase();
        const resources = (a.target?.resources || []).join(' ').toLowerCase();
        return (
          a.name.toLowerCase().includes(q) ||
          a.shortDescription.toLowerCase().includes(q) ||
          (a.description || '').toLowerCase().includes(q) ||
          (a.comment || '').toLowerCase().includes(q) ||
          (a.member?.email || '').toLowerCase().includes(q) ||
          actorName.includes(q) ||
          resources.includes(q)
        );
      });
    }
    return structuredClone(items.slice(0, params?.limit ?? 20));
  }

  getAuditLogEntry(id: string): AuditLogEntry | undefined {
    const found = this.auditLogs.find((a) => a._id === id);
    return found ? structuredClone(found) : undefined;
  }
}

export const sandboxEngine = new SandboxEngine();
