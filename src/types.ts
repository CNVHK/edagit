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

export interface ComponentPcbPlacement {
  recordId: string;
  sectionIndex: number;
  footprintUuid?: string;
  x: number;
  y: number;
  angle?: number;
  layerId?: number;
  filePath: string;
}

export interface FootprintPadDef {
  num: string;
  x: number;
  y: number;
  angle: number;
  layerId: number;
  shape: 'RECT' | 'ELLIPSE' | 'OVAL' | 'POLYGON';
  width: number;
  height: number;
  holeWidth?: number;
  holeHeight?: number;
}

export interface FootprintPolylineDef {
  layerId: number;
  width: number;
  closed: boolean;
  points: Array<{ x: number; y: number }>;
}

export interface PcbFootprintDef {
  uuid: string;
  title?: string;
  pads: FootprintPadDef[];
  polylines: FootprintPolylineDef[];
}

export interface ComponentEntity {
  recordId: string;
  attrRecordIds: string[];
  sectionIndex: number;
  designator: string;
  value: string;
  footprint?: string;
  lcscPart?: string;
  dnp?: boolean;
  addIntoBom?: boolean;
  convertToPcb?: boolean;
  locked?: boolean;
  module?: string;
  sheet?: string;
  inSchematic: boolean;
  inPcb: boolean;
  x?: number;
  y?: number;
  rotation?: number;
  pcb?: ComponentPcbPlacement;
  filePath: string;
  ticket: number;
}

export interface PcbOutlineEntity {
  recordId: string;
  kind: 'rect' | 'polygon';
  points: Array<{ x: number; y: number }>;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  widthMil: number;
  heightMil: number;
  filePath: string;
}

export interface PcbTrackEntity {
  recordId: string;
  sectionIndex: number;
  isArc?: boolean;
  arcAngle?: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  layerId: number;
  netName?: string;
  filePath: string;
}

export interface PcbViaEntity {
  recordId: string;
  sectionIndex: number;
  x: number;
  y: number;
  diameter: number;
  holeDiameter?: number;
  viaType?: string;
  startLayer?: number;
  endLayer?: number;
  netName?: string;
  filePath: string;
}

export interface PcbStandalonePadEntity {
  recordId: string;
  sectionIndex: number;
  num: string;
  x: number;
  y: number;
  angle: number;
  layerId: number;
  shape: 'RECT' | 'ELLIPSE' | 'OVAL' | 'POLYGON';
  width: number;
  height: number;
  holeWidth?: number;
  holeHeight?: number;
  holeType?: string;
  netName?: string;
  filePath: string;
}

export interface PcbPolygonRegionEntity {
  recordId: string;
  sectionIndex: number;
  category: 'pour' | 'keepout' | 'cutout';
  subType?: string;
  layerId: number;
  netName?: string;
  points: Array<{ x: number; y: number }>;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  filePath: string;
}

export interface PcbSilkEntity {
  recordId: string;
  kind: 'poly' | 'text';
  layerId: number;
  text?: string;
  x?: number;
  y?: number;
  fontSize?: number;
  angle?: number;
  width?: number;
  points?: Array<{ x: number; y: number }>;
  filePath: string;
}

export interface PcbTeardropEntity {
  recordId: string;
  sectionIndex: number;
  layerId: number;
  netName?: string;
  filePath: string;
}

export interface SchWireSegmentEntity {
  recordId: string;
  netName?: string;
  junctions?: Array<{ x: number; y: number }>;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  lineGroup?: string;
  filePath: string;
}

export interface SchematicGeometry {
  wires: Map<string, SchWireSegmentEntity>;
}

export interface PcbLayerEntity {
  layerId: number;
  layerType: string;
  layerName: string;
  use: boolean;
  locked: boolean;
  color?: string;
  filePath: string;
}

export interface PcbStackupLayerEntity {
  layerId: number;
  material?: string;
  thicknessMil: number;
  permittivity?: number;
  lossTangent?: number;
  zIndex: number;
  filePath: string;
}

export interface PanelFileSummary {
  filePath: string;
  recordCount: number;
  vcutCount: number;
  stampHoleCount: number;
  boardRefCount: number;
  outlineCount: number;
}

export interface PcbGeometry {
  outlines: Map<string, PcbOutlineEntity>;
  tracks: Map<string, PcbTrackEntity>;
  vias: Map<string, PcbViaEntity>;
  pads: Map<string, PcbStandalonePadEntity>;
  pours: Map<string, PcbPolygonRegionEntity>;
  keepouts: Map<string, PcbPolygonRegionEntity>;
  cutouts: Map<string, PcbPolygonRegionEntity>;
  silks: Map<string, PcbSilkEntity>;
  teardrops: Map<string, PcbTeardropEntity>;
  footprints: Map<string, PcbFootprintDef>;
  layers: Map<number, PcbLayerEntity>;
  stackup: Map<number, PcbStackupLayerEntity>;
  boards: string[];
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
  pcb: PcbGeometry;
  schematic: SchematicGeometry;
  panel: {
    files: Map<string, PanelFileSummary>;
  };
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

export interface PcbOutlineChange {
  recordId: string;
  kind: 'added' | 'removed' | 'modified';
  before?: PcbOutlineEntity;
  after?: PcbOutlineEntity;
}

export interface PcbTrackChange {
  recordId: string;
  kind: 'added' | 'removed' | 'modified';
  before?: PcbTrackEntity;
  after?: PcbTrackEntity;
}

export interface PcbViaChange {
  recordId: string;
  kind: 'added' | 'removed' | 'modified';
  before?: PcbViaEntity;
  after?: PcbViaEntity;
}

export interface PcbGenericChange<T> {
  recordId: string;
  kind: 'added' | 'removed' | 'modified';
  before?: T;
  after?: T;
}

export interface PcbPhysicalDiff {
  outlines: PcbOutlineChange[];
  tracks: PcbTrackChange[];
  vias: PcbViaChange[];
  pads: PcbGenericChange<PcbStandalonePadEntity>[];
  pours: PcbGenericChange<PcbPolygonRegionEntity>[];
  keepouts: PcbGenericChange<PcbPolygonRegionEntity>[];
  cutouts: PcbGenericChange<PcbPolygonRegionEntity>[];
  silks: PcbGenericChange<PcbSilkEntity>[];
  teardrops: PcbGenericChange<PcbTeardropEntity>[];
  layers: PcbGenericChange<PcbLayerEntity>[];
  stackup: PcbGenericChange<PcbStackupLayerEntity>[];
}

export interface SemanticDiff {
  baseLabel: string;
  targetLabel: string;
  components: ComponentChange[];
  nets: NetChange[];
  rules: RuleChange[];
  pcb: PcbPhysicalDiff;
  panel: PcbGenericChange<PanelFileSummary>[];
  summary: {
    componentsAdded: number;
    componentsRemoved: number;
    componentsModified: number;
    netsAdded: number;
    netsRemoved: number;
    netsModified: number;
    rulesChanged: number;
    rulesDowngraded: number;
    pcbOutlinesChanged: number;
    pcbRoutesAdded: number;
    pcbRoutesRemoved: number;
    pcbTracksAdded: number;
    pcbTracksRemoved: number;
    pcbViasAdded: number;
    pcbViasRemoved: number;
    pcbPadsChanged: number;
    pcbPoursChanged: number;
    pcbKeepoutsChanged: number;
    pcbCutoutsChanged: number;
    pcbSilksChanged: number;
    pcbTeardropsChanged: number;
    pcbLayersChanged: number;
    pcbStackupChanged: number;
    panelChanged: number;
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
    checkSchPcbSync?: boolean;
    checkOutOfBoard?: boolean;
    checkStackupChange?: boolean;
    checkDecouplingRemoved?: boolean;
    checkFootprintChange?: boolean;
    checkLayerFlip?: boolean;
    checkBomValuePartSync?: boolean;
  };
}

export interface GuardViolation {
  ruleId:
    | 'scope-violation'
    | 'net-integrity'
    | 'rule-downgrade'
    | 'bom-hygiene'
    | 'sch-pcb-sync'
    | 'out-of-board'
    | 'stackup-changed'
    | 'decoupling-removed'
    | 'footprint-changed'
    | 'layer-flip'
    | 'bom-value-part-mismatch'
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
  domain?: 'all' | 'sch' | 'pcb';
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
  boardFile?: string;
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
