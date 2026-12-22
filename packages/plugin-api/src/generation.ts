import type {
  JsonObject,
  JsonSchema,
  PluginActivationResult,
  PluginDiagnosticV1,
  PluginOperationApplication,
  PluginOperationPhase,
  PluginRiskLevel,
  PluginState,
  RuntimeContributionSnapshotV1,
  ServiceProviderRecordV1,
  UiContributionV1,
  WorkflowStepV1
} from "./contracts.ts";
import type {
  HearthPluginManifestV1,
  PatchSourceLayerV1,
  PluginEntryV1,
  PluginPatchOperationV1,
  PluginSourceV1
} from "./manifest.ts";

export interface GenerationEntryV1 {
  id: string;
  pluginId: string;
  version: string;
  enabled: boolean;
  required: boolean;
  state: PluginState;
  activation: PluginActivationResult;
  source: PluginSourceV1;
  configHash: string;
  config: JsonObject;
  /** Patch layer that last changed this entry (`null` for the builtin profile). */
  patchOrigin: string | null;
  manifest: HearthPluginManifestV1;
  diagnostics: PluginDiagnosticV1[];
}

export interface GenerationDependencyNodeV1 {
  entryId: string;
  pluginId: string;
  requiredBy: string[];
  dependsOn: string[];
}

export interface HearthGenerationV1 {
  schemaVersion: 1;
  generationId: string;
  profileName: string;
  contentHash: string;
  sources: PatchSourceLayerV1[];
  /** Bundle order and profile patch files, kept so a restart can rebuild the profile. */
  orderedBundles: string[];
  patchFiles: string[];
  entries: GenerationEntryV1[];
  dependencyGraph: GenerationDependencyNodeV1[];
  providers: ServiceProviderRecordV1[];
  requiredEntries: string[];
  contributions: RuntimeContributionSnapshotV1;
  diagnostics: PluginDiagnosticV1[];
  activation: PluginActivationResult;
  createdAt: string;
  auditId: string;
}

export interface PluginOperationTargetV1 {
  kind: "plugin" | "profile" | "bundle" | "generation" | "workflow";
  id: string;
  version: string | null;
}

export interface PluginOperationV1 {
  schemaVersion: 1;
  operationId: string;
  clientRequestId: string;
  originalRequest: string;
  actor: {
    kind: "user" | "agent" | "system";
    id: string;
  };
  taskId: string | null;
  phase: PluginOperationPhase;
  application: PluginOperationApplication | null;
  stage: string;
  target: PluginOperationTargetV1;
  expectedGenerationId: string | null;
  oldGenerationId: string | null;
  newGenerationId: string | null;
  changed: string[];
  restartReason: string | null;
  error: PluginDiagnosticV1 | null;
  warnings: PluginDiagnosticV1[];
  packageResult: PluginPackageResultV1 | null;
  bundle: string | null;
  version: string | null;
  pendingBuilds: string[];
  approvedBuilds: string[];
  registries: string[];
  verification: PluginVerificationResultV1 | null;
  rollback: PluginRollbackResultV1 | null;
  diff: PluginGenerationDiffV1 | null;
  logPath: string | null;
  createdAt: string;
  settledAt: string | null;
  updatedAt: string;
}

export interface PluginPackageResultV1 {
  sourceKind: PluginSourceV1["kind"];
  source: string;
  integrity: string | null;
  sha256: string | null;
  lockfileSha256: string | null;
  /** Installed-tree snapshot taken before the change, usable for rollback. */
  packageSnapshot: string | null;
  /** Lockfile digest captured by that snapshot. */
  lockfileSnapshot: string | null;
  installedPath: string | null;
  buildApproved: boolean;
}

export interface PluginVerificationCheckV1 {
  id: string;
  status: "passed" | "failed" | "skipped";
  elapsedMs: number;
  message: string;
}

export interface PluginVerificationResultV1 {
  ok: boolean;
  checks: PluginVerificationCheckV1[];
  probedAt: string;
}

export interface PluginRollbackResultV1 {
  attempted: boolean;
  ok: boolean;
  restoredGenerationId: string | null;
  restoredLockfile: boolean;
  message: string;
}

export interface PluginGenerationDiffV1 {
  fromGenerationId: string | null;
  toGenerationId: string | null;
  addedEntries: string[];
  removedEntries: string[];
  changedEntries: string[];
  addedCapabilities: string[];
  removedCapabilities: string[];
  diagnostics: PluginDiagnosticV1[];
}

export interface PluginGenerationSummaryV1 {
  generationId: string;
  profileName: string;
  contentHash: string;
  activation: PluginActivationResult;
  entryCount: number;
  activeEntryCount: number;
  providerCount: number;
  toolCount: number;
  routeCount: number;
  uiCount: number;
  diagnosticCount: number;
  createdAt: string;
}

export interface PluginListEntryV1 {
  id: string;
  name: string;
  version: string;
  description: string;
  type: HearthPluginManifestV1["pluginType"];
  state: PluginState;
  activation: PluginActivationResult;
  riskLevel: PluginRiskLevel;
  source: PluginSourceV1;
  capabilities: string[];
  permissions: HearthPluginManifestV1["permissions"];
  generationId: string;
  diagnostics: PluginDiagnosticV1[];
}

export interface PluginInspectViewV1 {
  generation: PluginGenerationSummaryV1;
  plugins: PluginListEntryV1[];
  services: Array<{
    id: string;
    definition: JsonSchema;
    providers: ServiceProviderRecordV1[];
  }>;
  contributions: RuntimeContributionSnapshotV1;
  uiSlots: string[];
  events: string[];
  diagnostics: PluginDiagnosticV1[];
}

export interface PluginChangePlanV1 {
  schemaVersion: 1;
  planId: string;
  originalGoal: string;
  baseGenerationId: string;
  targetProfile: string;
  manifest: HearthPluginManifestV1 | null;
  patches: PluginPatchOperationV1[];
  workflow: {
    id: string;
    steps: WorkflowStepV1[];
  } | null;
  trigger: JsonObject | null;
  ui: UiContributionV1[];
  codeFiles: Array<{
    path: string;
    content: string;
    /** Optional integrity check. Omitted for one-sentence creation; the host hashes the content itself. */
    sha256?: string;
  }>;
  dependencies: string[];
  permissions: HearthPluginManifestV1["permissions"];
  secretReferences: string[];
  verification: string[];
  expectedSideEffects: string[];
  rollbackPoint: {
    generationId: string;
    packageSnapshot: string | null;
    lockfileSnapshot: string | null;
  };
  riskLevel: PluginRiskLevel;
  requiresApproval: boolean;
  approvalReasons: string[];
  createdAt: string;
}

export interface PluginPlanValidationV1 {
  ok: boolean;
  diagnostics: PluginDiagnosticV1[];
  pendingBuilds: string[];
  approvalReasons: string[];
  riskLevel: PluginRiskLevel;
  diff: PluginGenerationDiffV1;
}

export interface PluginGenerationRequestV1 {
  profile: import("./manifest.ts").HearthProfileV1;
  manifests: HearthPluginManifestV1[];
  bundles: import("./manifest.ts").HearthBundleV1[];
  overlays?: Array<{
    layer: "profile-patch" | "user-patch" | "startup-overlay";
    source: string;
    operations: PluginPatchOperationV1[];
  }>;
}

export interface CompiledProfileV1 {
  profile: import("./manifest.ts").HearthProfileV1;
  entries: PluginEntryV1[];
  sources: PatchSourceLayerV1[];
  diagnostics: PluginDiagnosticV1[];
}

export interface GenerationBuildResultV1 {
  generation: HearthGenerationV1 | null;
  compiled: CompiledProfileV1;
  diagnostics: PluginDiagnosticV1[];
  durationMs: number;
}
