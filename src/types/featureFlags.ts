export type ApiRegion = 'us' | 'eu' | 'custom';
export type ProviderId = 'rest-v2' | 'flagsmith' | 'unleash' | 'growthbook' | 'split' | 'custom';
export type AuthHeaderName = 'Authorization' | 'X-API-Key' | 'Api-Key' | 'X-Auth-Token';
export type AuthScheme = 'raw' | 'Bearer' | 'Token' | 'Api-Key';

export type WorkspaceMode = 'sandbox' | 'live';
export type NavSection = 'flags' | 'segments' | 'contexts' | 'audit' | 'projects';
export type SessionDurationDays = 0 | 1 | 7 | 30;
export type ExtendDurationDays = 1 | 7 | 30;

export interface ProviderConnectionConfig {
  providerId: ProviderId;
  providerName?: string;
  region: ApiRegion;
  apiBaseUrl: string;
  apiPathPrefix: string;
  authHeaderName: AuthHeaderName;
  authScheme: AuthScheme;
  apiVersionHeader?: string;
  apiVersionValue?: string;
}

export interface ProviderPreset {
  id: ProviderId;
  name: string;
  shortName: string;
  description: string;
  supportLevel: 'full' | 'experimental';
  compatibilityNote?: string;
  supportsRegions: boolean;
  defaultBaseUrl: string;
  euBaseUrl?: string;
  defaultPathPrefix: string;
  defaultAuthHeaderName: AuthHeaderName;
  defaultAuthScheme: AuthScheme;
  defaultApiVersionHeader?: string;
  defaultApiVersionValue?: string;
  tokenPlaceholder: string;
  tokenHelpText: string;
  docsHint: string;
}

export interface CallerIdentity {
  accountId?: string;
  memberId?: string;
  tokenId?: string;
  tokenName?: string;
  serviceToken?: boolean;
  email?: string;
  firstName?: string;
  lastName?: string;
  role?: string;
}

export interface SessionInfo {
  connected: boolean;
  region?: ApiRegion;
  provider?: ProviderConnectionConfig;
  rememberDays?: SessionDurationDays;
  expiresAt?: number | null;
  maxExpiresAt?: number | null;
  idleExpiresAt?: number | null;
  persistentSecretConfigured: boolean;
  callerIdentity?: CallerIdentity | null;
  reason?: 'expired' | 'revoked' | 'secret_missing';
  sealedSession?: string;
}

export interface RateLimitInfo {
  routeRemaining?: number;
  globalRemaining?: number;
  resetAt?: number;
}

export type ApiHealthStatus = 'checking' | 'operational' | 'degraded' | 'unauthorized' | 'unreachable';

export interface ApiHealthResult {
  ok: boolean;
  status: Exclude<ApiHealthStatus, 'checking'>;
  providerId?: ProviderId;
  providerName?: string;
  region: ApiRegion;
  host: string;
  endpoint: string;
  authenticated: boolean;
  httpStatus: number | null;
  latencyMs: number;
  checkedAt: number;
  message: string;
}

export interface ApiLatencySample {
  id: string;
  method: string;
  endpoint: string;
  durationMs: number;
  status: number | null;
  ok: boolean;
  timestamp: number;
}

export interface Environment {
  _id: string;
  key: string;
  name: string;
  apiKey: string;
  mobileKey: string;
  color: string;
  defaultTtl: number;
  secureMode: boolean;
  defaultTrackEvents: boolean;
  requireComments: boolean;
  confirmChanges: boolean;
  critical: boolean;
  tags: string[];
}

export interface Project {
  _id: string;
  key: string;
  name: string;
  tags: string[];
  includeInSnippetByDefault?: boolean;
  defaultClientSideAvailability?: {
    usingMobileKey: boolean;
    usingEnvironmentId: boolean;
  };
  environments: Environment[];
}

export type VariationValue = boolean | string | number | Record<string, unknown> | unknown[];

export interface Variation {
  _id: string;
  value: VariationValue;
  name?: string;
  description?: string;
}

export type ClauseOperator =
  | 'in'
  | 'endsWith'
  | 'startsWith'
  | 'matches'
  | 'contains'
  | 'lessThan'
  | 'lessThanOrEqual'
  | 'greaterThan'
  | 'greaterThanOrEqual'
  | 'before'
  | 'after'
  | 'segmentMatch'
  | 'semVerEqual'
  | 'semVerLessThan'
  | 'semVerGreaterThan';

export interface Clause {
  _id?: string;
  contextKind?: string;
  attribute: string;
  op: ClauseOperator;
  values: (string | number | boolean)[];
  negate: boolean;
}

export interface WeightedVariation {
  variation: number;
  weight: number; // 0 to 100000 (thousandths of a percent)
}

export interface Rollout {
  variations: WeightedVariation[];
  bucketBy?: string;
  contextKind?: string;
}

export interface TargetingRule {
  _id: string;
  description?: string;
  clauses: Clause[];
  variation?: number;
  rollout?: Rollout;
  trackEvents?: boolean;
}

export interface Target {
  contextKind?: string;
  values: string[];
  variation: number;
}

export interface Prerequisite {
  key: string;
  variation: number;
}

export interface Fallthrough {
  variation?: number;
  rollout?: Rollout;
}

export interface FlagEnvironmentConfig {
  on: boolean;
  archived: boolean;
  salt?: string;
  sel?: string;
  lastModified: number;
  version: number;
  targets: Target[];
  contextTargets?: Target[];
  rules: TargetingRule[];
  fallthrough: Fallthrough;
  offVariation: number;
  prerequisites: Prerequisite[];
  trackEvents?: boolean;
  trackEventsFallthrough?: boolean;
}

export interface FeatureFlag {
  key: string;
  name: string;
  description: string;
  kind: 'boolean' | 'multivariate';
  creationDate: number;
  includeInSnippet?: boolean;
  clientSideAvailability?: {
    usingMobileKey: boolean;
    usingEnvironmentId: boolean;
  };
  temporary: boolean;
  archived: boolean;
  archivedDate?: number;
  tags: string[];
  variations: Variation[];
  defaults?: {
    onVariation: number;
    offVariation: number;
  };
  maintainerId?: string;
  maintainerTeamKey?: string;
  _maintainer?: {
    _id: string;
    firstName?: string;
    lastName?: string;
    email?: string;
  };
  _maintainerTeam?: {
    key: string;
    name: string;
  };
  maintainer?: {
    _id: string;
    firstName?: string;
    lastName?: string;
    email?: string;
  };
  environments: Record<string, FlagEnvironmentConfig>;
}

export interface SegmentRule {
  _id: string;
  clauses: Clause[];
  weight?: number;
  bucketBy?: string;
  rolloutContextKind?: string;
}

export interface SegmentTarget {
  contextKind: string;
  values: string[];
}

export interface Segment {
  key: string;
  name: string;
  description: string;
  tags: string[];
  creationDate: number;
  included: string[];
  excluded: string[];
  includedContexts?: SegmentTarget[];
  excludedContexts?: SegmentTarget[];
  rules: SegmentRule[];
  unbounded?: boolean;
  version: number;
}

export interface ContextInstance {
  id: string;
  key: string;
  kind: string;
  name: string;
  anonymous?: boolean;
  lastSeen: number;
  attributes: Record<string, unknown>;
}

export interface EvaluationResult {
  variationIndex: number;
  variation: Variation;
  reason: string;
  ruleIndex?: number;
  isIndividualTarget?: boolean;
}

export interface AuditLogMember {
  _id?: string;
  email: string;
  firstName: string;
  lastName: string;
}

export interface AuditLogEntry {
  _id: string;
  date: number;
  kind: string;
  name: string;
  description: string;
  shortDescription: string;
  comment?: string;
  member?: AuditLogMember;
  titleVerb?: string;
  title?: string;
  target?: {
    name: string;
    resources: string[];
  };
  accesses?: Array<{
    action: string;
    resource: string;
  }>;
  previousVersion?: unknown;
  currentVersion?: unknown;
  delta?: unknown;
  instructions?: SemanticPatchInstruction[];
}

export interface SemanticPatchInstruction {
  kind: string;
  [key: string]: unknown;
}

export interface JsonPatchOp {
  op: 'replace' | 'add' | 'remove';
  path: string;
  value?: unknown;
}

export interface CreateFlagInput {
  name: string;
  key: string;
  description: string;
  temporary: boolean;
  tags: string[];
  variations: { value: VariationValue; name?: string; description?: string }[];
  defaults: {
    onVariation: number;
    offVariation: number;
  };
  clientSideAvailability: {
    usingMobileKey: boolean;
    usingEnvironmentId: boolean;
  };
}

export interface CreateSegmentInput {
  name: string;
  key: string;
  description: string;
  tags: string[];
}

export interface CreateProjectInput {
  name: string;
  key: string;
  tags: string[];
  environments?: {
    name: string;
    key: string;
    color: string;
    critical?: boolean;
    requireComments?: boolean;
  }[];
}

export interface CreateEnvironmentInput {
  name: string;
  key: string;
  color: string;
  defaultTtl: number;
  critical: boolean;
  requireComments: boolean;
  confirmChanges: boolean;
}

export interface PendingChangeReview {
  title: string;
  subtitle?: string;
  projectName: string;
  environment?: Environment;
  changesSummary: string[];
  patchPreview?: unknown;
  requireComment?: boolean;
  confirmLabel?: string;
  onConfirm: (comment: string) => Promise<void>;
}

export interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  description?: string;
}
