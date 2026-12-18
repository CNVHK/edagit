export interface V3LogMeta {
  type: string;
  id?: string;
  ticket: number;
  action?: 'upsert' | 'delete';
  deleted?: boolean;
  author?: string;
  timestamp?: string;
}

export interface V3LogRecord {
  meta: V3LogMeta;
  payload: Record<string, unknown>;
  filePath: string;
  lineNumber: number;
  sectionIndex: number;
  docType: string;
}

export interface DocumentSection {
  sectionIndex: number;
  docType: string;
  docUuid?: string;
  headLine?: string;
  maxTicket: number;
  rawLines: string[];
  activeRecords: Map<string, V3LogRecord>;
}

export interface ParseDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  filePath: string;
  lineNumber?: number;
  message: string;
}

export interface ComponentEntity {
  recordId: string;
  attrRecordIds: string[];
  sectionIndex: number;
  designator: string;
  value: string;
  footprint?: string;
  lcscPart?: string;
  module?: string;
  sheet?: string;
  x?: number;
  y?: number;
  rotation?: number;
  filePath: string;
  ticket: number;
}

export interface NetEntity {
  recordId: string;
  sectionIndex: number;
  name: string;
  pins: string[];
  module?: string;
  sheet?: string;
  filePath: string;
  ticket: number;
}

export interface DesignRuleEntity {
  key: string;
  value: number | string | boolean;
  unit?: string;
  filePath: string;
}

export interface FileLogState {
  filePath: string;
  maxTicket: number;
  sections: DocumentSection[];
  activeRecords: Map<string, V3LogRecord>;
}

export interface CircuitIR {
  rootDir: string;
  projectName: string;
  components: Map<string, ComponentEntity>; // key: designator
  nets: Map<string, NetEntity>; // key: net name
  rules: Map<string, DesignRuleEntity>; // key: rule key
  files: Map<string, FileLogState>; // key: relative file path
  diagnostics: ParseDiagnostic[];
}

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface ComponentChange {
  designator: string;
  kind: 'added' | 'removed' | 'modified';
  before?: ComponentEntity;
  after?: ComponentEntity;
  changes: FieldChange[];
}

export interface NetChange {
  name: string;
  kind: 'added' | 'removed' | 'modified';
  before?: NetEntity;
  after?: NetEntity;
  addedPins: string[];
  removedPins: string[];
}

export interface RuleChange {
  key: string;
  kind: 'added' | 'removed' | 'modified';
  before?: DesignRuleEntity;
  after?: DesignRuleEntity;
  downgraded: boolean;
}

export interface SemanticDiff {
  baseLabel: string;
  targetLabel: string;
  components: ComponentChange[];
  nets: NetChange[];
  rules: RuleChange[];
  summary: {
    componentsAdded: number;
    componentsRemoved: number;
    componentsModified: number;
    netsAdded: number;
    netsRemoved: number;
    netsModified: number;
    rulesChanged: number;
    rulesDowngraded: number;
  };
}

export interface ModuleRuleConfig {
  components?: string[];
  nets?: string[];
  sheets?: string[];
}

export interface GuardPolicy {
  version: number;
  modules: Record<string, ModuleRuleConfig>;
  lockedModules: string[];
  allowedModules?: string[];
  checks: {
    preventScopeViolation: boolean;
    preventNetDisconnect: boolean;
    preventDanglingNets: boolean;
    preventRuleDowngrade: boolean;
    requireBomMetadata: boolean;
  };
}

export interface GuardViolation {
  ruleId:
    | 'scope-violation'
    | 'net-integrity'
    | 'rule-downgrade'
    | 'bom-hygiene'
    | 'parse-error'
    | 'policy-error';
  severity: 'error' | 'warning';
  entityType: 'component' | 'net' | 'rule' | 'file' | 'policy';
  entityId: string;
  module?: string;
  message: string;
  suggestedRollback?: string;
}

export interface GuardReport {
  passed: boolean;
  violations: GuardViolation[];
  suggestedCommands: string[];
  diff: SemanticDiff;
}

export interface RollbackScope {
  module?: string;
  components?: string[];
  nets?: string[];
  rules?: boolean;
}

export interface RollbackResult {
  dryRun: boolean;
  undoId?: string;
  restoredComponents: string[];
  restoredNets: string[];
  restoredRules: string[];
  writtenRecords: number;
  touchedFiles: string[];
}

export interface UndoEntry {
  undoId: string;
  timestamp: string;
  restoredComponents: string[];
  restoredNets: string[];
  restoredRules: string[];
  touchedFiles: string[];
}

export interface UndoResult {
  dryRun: boolean;
  undoId: string;
  revertedComponents: string[];
  revertedNets: string[];
  revertedRules: string[];
  writtenRecords: number;
  touchedFiles: string[];
}
