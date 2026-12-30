import { type Codec } from './codec.js';
/** Macer.PlainMetatype. */
export type PlainMetatype = {
    readonly $: 'temporal';
} | {
    readonly $: 'monetary';
} | {
    readonly $: 'medical';
} | {
    readonly $: 'cadastral';
} | {
    readonly $: 'organisational';
} | {
    readonly $: 'electoral';
} | {
    readonly $: 'cryptographic';
};
/** The codec of `PlainMetatype`: its CBOR, its validity and its JSON. */
export declare const PlainMetatypeCodec: Codec<PlainMetatype>;
/** Macer.Metatype. */
export type Metatype = {
    readonly $: 'temporal';
} | {
    readonly $: 'monetary';
} | {
    readonly $: 'medical';
} | {
    readonly $: 'cadastral';
} | {
    readonly $: 'organisational';
} | {
    readonly $: 'electoral';
} | {
    readonly $: 'cryptographic';
} | {
    readonly $: 'allOf';
    readonly parts: readonly PlainMetatype[];
};
/** The codec of `Metatype`: its CBOR, its validity and its JSON. */
export declare const MetatypeCodec: Codec<Metatype>;
/** Macer.PlainArchetype. */
export type PlainArchetype = {
    readonly $: 'ephemeral';
} | {
    readonly $: 'numerical';
} | {
    readonly $: 'monoidal';
} | {
    readonly $: 'categorical';
} | {
    readonly $: 'algebraic';
};
/** The codec of `PlainArchetype`: its CBOR, its validity and its JSON. */
export declare const PlainArchetypeCodec: Codec<PlainArchetype>;
/** Macer.ShapePart. */
export type ShapePart = {
    readonly $: 'part';
    readonly path: readonly string[];
    readonly archetype: PlainArchetype;
};
/** The codec of `ShapePart`: its CBOR, its validity and its JSON. */
export declare const ShapePartCodec: Codec<ShapePart>;
/** Macer.Shape. */
export type Shape = {
    readonly $: 'plain';
    readonly archetype: PlainArchetype;
} | {
    readonly $: 'product';
    readonly parts: readonly ShapePart[];
};
/** The codec of `Shape`: its CBOR, its validity and its JSON. */
export declare const ShapeCodec: Codec<Shape>;
/** Macer.Archetype. */
export type Archetype = {
    readonly $: 'ephemeral';
} | {
    readonly $: 'numerical';
} | {
    readonly $: 'monoidal';
} | {
    readonly $: 'categorical';
} | {
    readonly $: 'algebraic';
} | {
    readonly $: 'product';
    readonly parts: readonly ShapePart[];
} | {
    readonly $: 'versioned';
    readonly of: Shape;
};
/** The codec of `Archetype`: its CBOR, its validity and its JSON. */
export declare const ArchetypeCodec: Codec<Archetype>;
/** Macer.BaseType. */
export type BaseType = {
    readonly $: 'bool';
} | {
    readonly $: 'uint8';
} | {
    readonly $: 'uint16';
} | {
    readonly $: 'uint32';
} | {
    readonly $: 'uint64';
} | {
    readonly $: 'int64';
} | {
    readonly $: 'text';
} | {
    readonly $: 'bytes';
} | {
    readonly $: 'fixed';
    readonly size: bigint;
} | {
    readonly $: 'named';
    readonly name: string;
};
/** The codec of `BaseType`: its CBOR, its validity and its JSON. */
export declare const BaseTypeCodec: Codec<BaseType>;
/** Macer.Wrap. */
export type Wrap = {
    readonly $: 'option';
} | {
    readonly $: 'list';
};
/** The codec of `Wrap`: its CBOR, its validity and its JSON. */
export declare const WrapCodec: Codec<Wrap>;
/** Macer.FieldType. */
export interface FieldType {
    readonly base: BaseType;
    readonly wraps: readonly Wrap[];
}
/** The codec of `FieldType`: its CBOR, its validity and its JSON. */
export declare const FieldTypeCodec: Codec<FieldType>;
/** Macer.FieldSpec. */
export interface FieldSpec {
    readonly key: bigint;
    readonly name: string;
    readonly type: FieldType;
}
/** The codec of `FieldSpec`: its CBOR, its validity and its JSON. */
export declare const FieldSpecCodec: Codec<FieldSpec>;
/** Macer.CtorSpec. */
export interface CtorSpec {
    readonly index: bigint;
    readonly name: string;
    readonly args: readonly FieldSpec[];
}
/** The codec of `CtorSpec`: its CBOR, its validity and its JSON. */
export declare const CtorSpecCodec: Codec<CtorSpec>;
/** Macer.TypeSpec. */
export type TypeSpec = {
    readonly $: 'product';
    readonly name: string;
    readonly fields: readonly FieldSpec[];
} | {
    readonly $: 'sum';
    readonly name: string;
    readonly ctors: readonly CtorSpec[];
};
/** The codec of `TypeSpec`: its CBOR, its validity and its JSON. */
export declare const TypeSpecCodec: Codec<TypeSpec>;
/** Macer.Categorical.Arrow. */
export interface Arrow {
    readonly name: string;
    readonly src: string;
    readonly dst: string;
}
/** The codec of `Arrow`: its CBOR, its validity and its JSON. */
export declare const ArrowCodec: Codec<Arrow>;
/** Macer.Categorical.Equation. */
export interface Equation {
    readonly src: string;
    readonly lhs: readonly string[];
    readonly rhs: readonly string[];
}
/** The codec of `Equation`: its CBOR, its validity and its JSON. */
export declare const EquationCodec: Codec<Equation>;
/** Macer.Categorical.Presentation. */
export interface Presentation {
    readonly objects: readonly string[];
    readonly arrows: readonly Arrow[];
    readonly equations: readonly Equation[];
}
/** The codec of `Presentation`: its CBOR, its validity and its JSON. */
export declare const PresentationCodec: Codec<Presentation>;
/** Macer.KindSpace. */
export type KindSpace = {
    readonly $: 'metatype';
} | {
    readonly $: 'archetype';
};
/** The codec of `KindSpace`: its CBOR, its validity and its JSON. */
export declare const KindSpaceCodec: Codec<KindSpace>;
/** Macer.Decimal. */
export interface Decimal {
    readonly mantissa: bigint;
    readonly scale: number;
}
/** The codec of `Decimal`: its CBOR, its validity and its JSON. */
export declare const DecimalCodec: Codec<Decimal>;
/** Macer.KindRule. */
export type KindRule = {
    readonly $: 'has';
    readonly field: string;
} | {
    readonly $: 'among';
    readonly field: string;
    readonly values: readonly string[];
} | {
    readonly $: 'within';
    readonly field: string;
    readonly min?: Decimal;
    readonly max?: Decimal;
};
/** The codec of `KindRule`: its CBOR, its validity and its JSON. */
export declare const KindRuleCodec: Codec<KindRule>;
/** Macer.Kind. */
export interface Kind {
    readonly space: KindSpace;
    readonly name: string;
    readonly version: bigint;
    readonly rules: readonly KindRule[];
}
/** The codec of `Kind`: its CBOR, its validity and its JSON. */
export declare const KindCodec: Codec<Kind>;
/** `concept` v1 (Macer.ConceptRecord). */
export interface ConceptRecord {
    readonly name: string;
    readonly version: bigint;
    readonly metatype?: Metatype;
    readonly archetype: Archetype;
    readonly retained: boolean;
    readonly fields: readonly FieldSpec[];
    readonly types: readonly TypeSpec[];
    readonly presentation?: Presentation;
    readonly kinds?: readonly Kind[];
}
/** The codec of `ConceptRecord`: its CBOR, its validity and its JSON. */
export declare const ConceptRecordCodec: Codec<ConceptRecord>;
/** Macer.RecordId. */
export type RecordId = {
    readonly $: 'ulid';
    readonly text: string;
} | {
    readonly $: 'content';
    readonly hash: Uint8Array;
};
/** The codec of `RecordId`: its CBOR, its validity and its JSON. */
export declare const RecordIdCodec: Codec<RecordId>;
/** Macer.Target. */
export type Target = {
    readonly $: 'entry';
    readonly id: RecordId;
} | {
    readonly $: 'key';
    readonly key: Uint8Array;
} | {
    readonly $: 'blob';
    readonly hash: Uint8Array;
};
/** The codec of `Target`: its CBOR, its validity and its JSON. */
export declare const TargetCodec: Codec<Target>;
/** Macer.Ref. */
export interface Ref {
    readonly role: string;
    readonly target: Target;
}
/** The codec of `Ref`: its CBOR, its validity and its JSON. */
export declare const RefCodec: Codec<Ref>;
/** Macer.SealForm. */
export type SealForm = {
    readonly $: 'everyParty';
} | {
    readonly $: 'quorum';
    readonly rule: RecordId;
} | {
    readonly $: 'witness';
    readonly appointment: RecordId;
} | {
    readonly $: 'lease';
    readonly grant: RecordId;
};
/** The codec of `SealForm`: its CBOR, its validity and its JSON. */
export declare const SealFormCodec: Codec<SealForm>;
/** Macer.Cut. */
export interface Cut {
    readonly rows: readonly RecordId[];
    readonly form: SealForm;
}
/** The codec of `Cut`: its CBOR, its validity and its JSON. */
export declare const CutCodec: Codec<Cut>;
/** `cosign` v1 (Macer.Cosign). */
export interface Cosign {
    readonly target: Ref;
    readonly capacity?: string;
    readonly cut?: Cut;
}
/** The codec of `Cosign`: its CBOR, its validity and its JSON. */
export declare const CosignCodec: Codec<Cosign>;
/** `supersedes` v1 (Macer.Supersedes). */
export interface Supersedes {
    readonly target: Ref;
    readonly replacement: Ref;
}
/** The codec of `Supersedes`: its CBOR, its validity and its JSON. */
export declare const SupersedesCodec: Codec<Supersedes>;
/** `retracts` v1 (Macer.Retracts). */
export interface Retracts {
    readonly target: Ref;
}
/** The codec of `Retracts`: its CBOR, its validity and its JSON. */
export declare const RetractsCodec: Codec<Retracts>;
/** `erasure_receipt` v1 (Macer.ErasureReceipt). */
export interface ErasureReceipt {
    readonly request: Ref;
    readonly holder: Ref;
    readonly erased: readonly RecordId[];
}
/** The codec of `ErasureReceipt`: its CBOR, its validity and its JSON. */
export declare const ErasureReceiptCodec: Codec<ErasureReceipt>;
/** `adopt` v1 (Macer.Adopt). */
export interface Adopt {
    readonly release: Ref;
    readonly product: string;
    readonly version: string;
}
/** The codec of `Adopt`: its CBOR, its validity and its JSON. */
export declare const AdoptCodec: Codec<Adopt>;
/** Macer.Instant. */
export interface Instant {
    readonly utcMs: bigint;
    readonly offsetMin: bigint;
    readonly text?: string;
}
/** The codec of `Instant`: its CBOR, its validity and its JSON. */
export declare const InstantCodec: Codec<Instant>;
/** `tombstone` v2 (Macer.Tombstone). */
export interface Tombstone {
    readonly target: Ref;
    readonly targetKind: string;
    readonly targetOccurredAt?: Instant;
}
/** The codec of `Tombstone`: its CBOR, its validity and its JSON. */
export declare const TombstoneCodec: Codec<Tombstone>;
/** `request_state` v1 (Macer.RequestState). */
export interface RequestState {
    readonly request: Ref;
    readonly arrow: string;
}
/** The codec of `RequestState`: its CBOR, its validity and its JSON. */
export declare const RequestStateCodec: Codec<RequestState>;
/** Macer.Flattening. */
export type Flattening = {
    readonly $: 'rowMajor';
} | {
    readonly $: 'zOrder';
};
/** The codec of `Flattening`: its CBOR, its validity and its JSON. */
export declare const FlatteningCodec: Codec<Flattening>;
/** `grid` v1 (Macer.Grid). */
export interface Grid {
    readonly shape: readonly bigint[];
    readonly tileShape: readonly bigint[];
    readonly order: Flattening;
    readonly scale: number;
}
/** The codec of `Grid`: its CBOR, its validity and its JSON. */
export declare const GridCodec: Codec<Grid>;
/** `tile` v1 (Macer.Tile). */
export interface Tile {
    readonly grid: Ref;
    readonly index: bigint;
    readonly cells: readonly bigint[];
}
/** The codec of `Tile`: its CBOR, its validity and its JSON. */
export declare const TileCodec: Codec<Tile>;
/** Macer.Direction. */
export type Direction = {
    readonly $: 'debit';
} | {
    readonly $: 'credit';
};
/** The codec of `Direction`: its CBOR, its validity and its JSON. */
export declare const DirectionCodec: Codec<Direction>;
/** Macer.Money. */
export interface Money {
    readonly amount: Decimal;
    readonly currency: string;
}
/** The codec of `Money`: its CBOR, its validity and its JSON. */
export declare const MoneyCodec: Codec<Money>;
/** `ledger_entry` v1 (Macer.LedgerEntry). */
export interface LedgerEntry {
    readonly account: Ref;
    readonly direction: Direction;
    readonly amount: Money;
    readonly memo?: string;
}
/** The codec of `LedgerEntry`: its CBOR, its validity and its JSON. */
export declare const LedgerEntryCodec: Codec<LedgerEntry>;
/** Macer.PresenceStatus. */
export type PresenceStatus = {
    readonly $: 'here';
} | {
    readonly $: 'away';
} | {
    readonly $: 'typing';
};
/** The codec of `PresenceStatus`: its CBOR, its validity and its JSON. */
export declare const PresenceStatusCodec: Codec<PresenceStatus>;
/** `presence` v1 (Macer.Presence). */
export interface Presence {
    readonly status: PresenceStatus;
}
/** The codec of `Presence`: its CBOR, its validity and its JSON. */
export declare const PresenceCodec: Codec<Presence>;
/** `grant` v1 (Macer.Grant). */
export interface Grant {
    readonly holder: Ref;
    readonly scope: string;
    readonly given: Instant;
    readonly lapses?: Instant;
}
/** The codec of `Grant`: its CBOR, its validity and its JSON. */
export declare const GrantCodec: Codec<Grant>;
/** Macer.SealTerms. */
export type SealTerms = {
    readonly $: 'quorum';
    readonly need: bigint;
    readonly parties: readonly Uint8Array[];
} | {
    readonly $: 'witness';
    readonly need: bigint;
    readonly witnesses: readonly Uint8Array[];
} | {
    readonly $: 'lease';
    readonly lessee: Uint8Array;
};
/** The codec of `SealTerms`: its CBOR, its validity and its JSON. */
export declare const SealTermsCodec: Codec<SealTerms>;
/** `seal_rule` v1 (Macer.SealRule). */
export interface SealRule {
    readonly step: string;
    readonly terms: SealTerms;
    readonly given: Instant;
    readonly lapses?: Instant;
}
/** The codec of `SealRule`: its CBOR, its validity and its JSON. */
export declare const SealRuleCodec: Codec<SealRule>;
/** Macer.GroupStakes. */
export type GroupStakes = {
    readonly $: 'low';
} | {
    readonly $: 'health';
} | {
    readonly $: 'team';
} | {
    readonly $: 'family';
};
/** The codec of `GroupStakes`: its CBOR, its validity and its JSON. */
export declare const GroupStakesCodec: Codec<GroupStakes>;
/** Macer.GroupResolver. */
export type GroupResolver = {
    readonly $: 'strongRemove';
} | {
    readonly $: 'cosigned';
};
/** The codec of `GroupResolver`: its CBOR, its validity and its JSON. */
export declare const GroupResolverCodec: Codec<GroupResolver>;
/** Macer.GroupEncryption. */
export type GroupEncryption = {
    readonly $: 'none';
} | {
    readonly $: 'p2pandaEncryption';
} | {
    readonly $: 'mls';
};
/** The codec of `GroupEncryption`: its CBOR, its validity and its JSON. */
export declare const GroupEncryptionCodec: Codec<GroupEncryption>;
/** `group_rule` v1 (Macer.GroupRule). */
export interface GroupRule {
    readonly kind: string;
    readonly stakes: GroupStakes;
    readonly resolver: GroupResolver;
    readonly encryption: GroupEncryption;
    readonly sealRule: Ref;
}
/** The codec of `GroupRule`: its CBOR, its validity and its JSON. */
export declare const GroupRuleCodec: Codec<GroupRule>;
/** `frame` v1 (Macer.Frame). */
export interface Frame {
    readonly request: Ref;
    readonly parties: readonly Uint8Array[];
    readonly appeal: readonly Uint8Array[];
}
/** The codec of `Frame`: its CBOR, its validity and its JSON. */
export declare const FrameCodec: Codec<Frame>;
/** `repeal` v1 (Macer.Repeal). */
export interface Repeal {
    readonly rule: RecordId;
}
/** The codec of `Repeal`: its CBOR, its validity and its JSON. */
export declare const RepealCodec: Codec<Repeal>;
/** `suspend` v1 (Macer.Suspend). */
export interface Suspend {
    readonly grant: RecordId;
}
/** The codec of `Suspend`: its CBOR, its validity and its JSON. */
export declare const SuspendCodec: Codec<Suspend>;
/** Macer.Steward. */
export interface Steward {
    readonly key: Uint8Array;
    readonly role: string;
}
/** The codec of `Steward`: its CBOR, its validity and its JSON. */
export declare const StewardCodec: Codec<Steward>;
/** `stewards` v1 (Macer.Stewards). */
export interface Stewards {
    readonly stewards: readonly Steward[];
    readonly need: bigint;
    readonly supersedes?: Ref;
}
/** The codec of `Stewards`: its CBOR, its validity and its JSON. */
export declare const StewardsCodec: Codec<Stewards>;
/** Macer.HoldAction. */
export type HoldAction = {
    readonly $: 'hold';
} | {
    readonly $: 'fence';
} | {
    readonly $: 'lift';
};
/** The codec of `HoldAction`: its CBOR, its validity and its JSON. */
export declare const HoldActionCodec: Codec<HoldAction>;
/** `steward_decision` v1 (Macer.StewardDecision). */
export interface StewardDecision {
    readonly stewards: Ref;
    readonly hold: string;
    readonly action: HoldAction;
    readonly why: string;
    readonly supersedes?: Ref;
}
/** The codec of `StewardDecision`: its CBOR, its validity and its JSON. */
export declare const StewardDecisionCodec: Codec<StewardDecision>;
/** Macer.GlucoseContext. */
export type GlucoseContext = {
    readonly $: 'fasting';
} | {
    readonly $: 'beforeMeal';
} | {
    readonly $: 'afterMeal';
} | {
    readonly $: 'bedtime';
} | {
    readonly $: 'other';
};
/** The codec of `GlucoseContext`: its CBOR, its validity and its JSON. */
export declare const GlucoseContextCodec: Codec<GlucoseContext>;
/** Macer.GlucoseUnit. */
export type GlucoseUnit = {
    readonly $: 'mgPerDl';
} | {
    readonly $: 'mmolPerL';
};
/** The codec of `GlucoseUnit`: its CBOR, its validity and its JSON. */
export declare const GlucoseUnitCodec: Codec<GlucoseUnit>;
/** Macer.ValueSource. */
export type ValueSource = {
    readonly $: 'typed';
} | {
    readonly $: 'read';
} | {
    readonly $: 'classified';
} | {
    readonly $: 'corrected';
};
/** The codec of `ValueSource`: its CBOR, its validity and its JSON. */
export declare const ValueSourceCodec: Codec<ValueSource>;
/** `glucose` v2 (Macer.Glucose). */
export interface Glucose {
    readonly valueMgdl: Decimal;
    readonly context: GlucoseContext;
    readonly enteredUnit: GlucoseUnit;
    readonly valueSource?: ValueSource;
    readonly note?: string;
}
/** The codec of `Glucose`: its CBOR, its validity and its JSON. */
export declare const GlucoseCodec: Codec<Glucose>;
/** `blood_pressure` v2 (Macer.BloodPressure). */
export interface BloodPressure {
    readonly systolicMmhg: Decimal;
    readonly diastolicMmhg: Decimal;
    readonly pulseBpm?: Decimal;
    readonly valueSource?: ValueSource;
    readonly note?: string;
}
/** The codec of `BloodPressure`: its CBOR, its validity and its JSON. */
export declare const BloodPressureCodec: Codec<BloodPressure>;
/** Macer.WeightUnit. */
export type WeightUnit = {
    readonly $: 'kg';
} | {
    readonly $: 'lb';
};
/** The codec of `WeightUnit`: its CBOR, its validity and its JSON. */
export declare const WeightUnitCodec: Codec<WeightUnit>;
/** `weight` v2 (Macer.Weight). */
export interface Weight {
    readonly weightKg: Decimal;
    readonly enteredUnit: WeightUnit;
    readonly valueSource?: ValueSource;
    readonly note?: string;
}
/** The codec of `Weight`: its CBOR, its validity and its JSON. */
export declare const WeightCodec: Codec<Weight>;
/** Macer.InjectionSite. */
export type InjectionSite = {
    readonly $: 'abdomen';
} | {
    readonly $: 'thigh';
} | {
    readonly $: 'arm';
} | {
    readonly $: 'buttock';
} | {
    readonly $: 'other';
};
/** The codec of `InjectionSite`: its CBOR, its validity and its JSON. */
export declare const InjectionSiteCodec: Codec<InjectionSite>;
/** Macer.InsulinKind. */
export type InsulinKind = {
    readonly $: 'basal';
} | {
    readonly $: 'bolus';
} | {
    readonly $: 'mixed';
};
/** The codec of `InsulinKind`: its CBOR, its validity and its JSON. */
export declare const InsulinKindCodec: Codec<InsulinKind>;
/** `insulin` v2 (Macer.Insulin). */
export interface Insulin {
    readonly name: string;
    readonly units: Decimal;
    readonly site?: InjectionSite;
    readonly kind?: InsulinKind;
    readonly note?: string;
}
/** The codec of `Insulin`: its CBOR, its validity and its JSON. */
export declare const InsulinCodec: Codec<Insulin>;
/** Macer.MedicationStatus. */
export type MedicationStatus = {
    readonly $: 'taken';
} | {
    readonly $: 'skipped';
};
/** The codec of `MedicationStatus`: its CBOR, its validity and its JSON. */
export declare const MedicationStatusCodec: Codec<MedicationStatus>;
/** `medication` v2 (Macer.Medication). */
export interface Medication {
    readonly name: string;
    readonly doseText?: string;
    readonly status: MedicationStatus;
    readonly reminderId?: string;
    readonly note?: string;
}
/** The codec of `Medication`: its CBOR, its validity and its JSON. */
export declare const MedicationCodec: Codec<Medication>;
/** `medication_taken` v2 (Macer.MedicationTaken). */
export interface MedicationTaken {
    readonly status: MedicationStatus;
}
/** The codec of `MedicationTaken`: its CBOR, its validity and its JSON. */
export declare const MedicationTakenCodec: Codec<MedicationTaken>;
/** Macer.CalendarDate. */
export interface CalendarDate {
    readonly year: number;
    readonly month: number;
    readonly day: number;
}
/** The codec of `CalendarDate`: its CBOR, its validity and its JSON. */
export declare const CalendarDateCodec: Codec<CalendarDate>;
/** Macer.GlucoseRange. */
export interface GlucoseRange {
    readonly min: Decimal;
    readonly max: Decimal;
}
/** The codec of `GlucoseRange`: its CBOR, its validity and its JSON. */
export declare const GlucoseRangeCodec: Codec<GlucoseRange>;
/** Macer.PlanTargets. */
export interface PlanTargets {
    readonly fastingMgdl?: GlucoseRange;
    readonly postMealMgdl?: GlucoseRange;
}
/** The codec of `PlanTargets`: its CBOR, its validity and its JSON. */
export declare const PlanTargetsCodec: Codec<PlanTargets>;
/** Macer.ClockTime. */
export interface ClockTime {
    readonly hour: number;
    readonly minute: number;
}
/** The codec of `ClockTime`: its CBOR, its validity and its JSON. */
export declare const ClockTimeCodec: Codec<ClockTime>;
/** Macer.PlanMedicine. */
export interface PlanMedicine {
    readonly name: string;
    readonly doseText: string;
    readonly times: readonly ClockTime[];
    readonly note?: string;
}
/** The codec of `PlanMedicine`: its CBOR, its validity and its JSON. */
export declare const PlanMedicineCodec: Codec<PlanMedicine>;
/** Macer.LabsDue. */
export interface LabsDue {
    readonly date?: CalendarDate;
    readonly tests?: readonly string[];
}
/** The codec of `LabsDue`: its CBOR, its validity and its JSON. */
export declare const LabsDueCodec: Codec<LabsDue>;
/** Macer.EmergencyContact. */
export interface EmergencyContact {
    readonly name: string;
    readonly phone: string;
}
/** The codec of `EmergencyContact`: its CBOR, its validity and its JSON. */
export declare const EmergencyContactCodec: Codec<EmergencyContact>;
/** Macer.Plan. */
export interface Plan {
    readonly doctorName?: string;
    readonly clinic?: string;
    readonly targets?: PlanTargets;
    readonly medications?: readonly PlanMedicine[];
    readonly nextVisitDate?: CalendarDate;
    readonly nextLabsDue?: LabsDue;
    readonly ifIFeelLow?: string;
    readonly emergencyContact?: EmergencyContact;
    readonly note?: string;
}
/** The codec of `Plan`: its CBOR, its validity and its JSON. */
export declare const PlanCodec: Codec<Plan>;
/** Macer.Carried. */
export type Carried = {
    readonly $: 'noPlan';
} | {
    readonly $: 'signed';
} | {
    readonly $: 'carries';
    readonly version: Ref;
};
/** The codec of `Carried`: its CBOR, its validity and its JSON. */
export declare const CarriedCodec: Codec<Carried>;
/** `plan_version` v2 (Macer.PlanVersion). */
export interface PlanVersion {
    readonly effectiveFrom: CalendarDate;
    readonly plan: Plan;
    readonly carriedFrom?: Carried;
    readonly copyOf?: Ref;
}
/** The codec of `PlanVersion`: its CBOR, its validity and its JSON. */
export declare const PlanVersionCodec: Codec<PlanVersion>;
/** Macer.ClinicRole. */
export type ClinicRole = {
    readonly $: 'frontDesk';
} | {
    readonly $: 'nurse';
} | {
    readonly $: 'clinician';
} | {
    readonly $: 'pharmacist';
} | {
    readonly $: 'physio';
} | {
    readonly $: 'dietitian';
} | {
    readonly $: 'trainer';
} | {
    readonly $: 'counsellor';
} | {
    readonly $: 'owner';
} | {
    readonly $: 'labTechnician';
};
/** The codec of `ClinicRole`: its CBOR, its validity and its JSON. */
export declare const ClinicRoleCodec: Codec<ClinicRole>;
/** Macer.CouncilCode. */
export type CouncilCode = {
    readonly $: 'nmc';
} | {
    readonly $: 'npc';
} | {
    readonly $: 'nhpc';
} | {
    readonly $: 'nnc';
} | {
    readonly $: 'namc';
};
/** The codec of `CouncilCode`: its CBOR, its validity and its JSON. */
export declare const CouncilCodeCodec: Codec<CouncilCode>;
/** Macer.Council. */
export interface Council {
    readonly code: CouncilCode;
    readonly number: string;
}
/** The codec of `Council`: its CBOR, its validity and its JSON. */
export declare const CouncilCodec: Codec<Council>;
/** Macer.ClinicActor. */
export interface ClinicActor {
    readonly staffId: string;
    readonly role: ClinicRole;
    readonly name: string;
    readonly nmcNumber?: string;
    readonly council?: Council;
    readonly qualification?: string;
    readonly key: Ref;
    readonly signature: Uint8Array;
    readonly checkpoint?: Uint8Array;
}
/** The codec of `ClinicActor`: its CBOR, its validity and its JSON. */
export declare const ClinicActorCodec: Codec<ClinicActor>;
/** Macer.AckSubject. */
export type AckSubject = {
    readonly $: 'alert';
} | {
    readonly $: 'message';
} | {
    readonly $: 'checklistResponse';
};
/** The codec of `AckSubject`: its CBOR, its validity and its JSON. */
export declare const AckSubjectCodec: Codec<AckSubject>;
/** `clinic_ack` v2 (Macer.ClinicAck). */
export interface ClinicAck {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly subject: AckSubject;
    readonly target: Ref;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicAck`: its CBOR, its validity and its JSON. */
export declare const ClinicAckCodec: Codec<ClinicAck>;
/** Macer.Conflict. */
export type Conflict = {
    readonly $: 'planOverride';
    readonly about: CalendarDate;
};
/** The codec of `Conflict`: its CBOR, its validity and its JSON. */
export declare const ConflictCodec: Codec<Conflict>;
/** `clinic_resolution` v2 (Macer.ClinicResolution). */
export interface ClinicResolution {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly conflict: Conflict;
    readonly settles: readonly Ref[];
    readonly stands: RecordId;
    readonly reason: string;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicResolution`: its CBOR, its validity and its JSON. */
export declare const ClinicResolutionCodec: Codec<ClinicResolution>;
/** `clinic_cosign` v2 (Macer.ClinicCosign). */
export interface ClinicCosign {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly cosigns: Ref;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicCosign`: its CBOR, its validity and its JSON. */
export declare const ClinicCosignCodec: Codec<ClinicCosign>;
/** `clinic_veto` v2 (Macer.ClinicVeto). */
export interface ClinicVeto {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly refuses: Ref;
    readonly reasons: string;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicVeto`: its CBOR, its validity and its JSON. */
export declare const ClinicVetoCodec: Codec<ClinicVeto>;
/** `clinic_dispute` v2 (Macer.ClinicDispute). */
export interface ClinicDispute {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly disputes: Ref;
    readonly reason: string;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicDispute`: its CBOR, its validity and its JSON. */
export declare const ClinicDisputeCodec: Codec<ClinicDispute>;
/** `clinic_seal` v2 (Macer.ClinicSeal). */
export interface ClinicSeal {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly seals: readonly Ref[];
    readonly grounds: Ref;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicSeal`: its CBOR, its validity and its JSON. */
export declare const ClinicSealCodec: Codec<ClinicSeal>;
/** Macer.ThreadSettings. */
export interface ThreadSettings {
    readonly on: boolean;
    readonly readers: readonly string[];
    readonly expectation?: string;
    readonly away?: string;
}
/** The codec of `ThreadSettings`: its CBOR, its validity and its JSON. */
export declare const ThreadSettingsCodec: Codec<ThreadSettings>;
/** Macer.PayDeclineReason. */
export type PayDeclineReason = {
    readonly $: 'notOurs';
} | {
    readonly $: 'noTerms';
} | {
    readonly $: 'termsDiffer';
} | {
    readonly $: 'expired';
} | {
    readonly $: 'notHealth';
} | {
    readonly $: 'alreadyPaid';
};
/** The codec of `PayDeclineReason`: its CBOR, its validity and its JSON. */
export declare const PayDeclineReasonCodec: Codec<PayDeclineReason>;
/** Macer.ClinicMessageBody. */
export type ClinicMessageBody = {
    readonly $: 'text';
    readonly text: string;
} | {
    readonly $: 'thread';
    readonly settings: ThreadSettings;
} | {
    readonly $: 'payDecline';
    readonly request: RecordId;
    readonly declined: PayDeclineReason;
} | {
    readonly $: 'comment';
    readonly text: string;
    readonly about: Ref;
};
/** The codec of `ClinicMessageBody`: its CBOR, its validity and its JSON. */
export declare const ClinicMessageBodyCodec: Codec<ClinicMessageBody>;
/** `clinic_message` v2 (Macer.ClinicMessage). */
export interface ClinicMessage {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly message: ClinicMessageBody;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicMessage`: its CBOR, its validity and its JSON. */
export declare const ClinicMessageCodec: Codec<ClinicMessage>;
/** Macer.FormRevision. */
export interface FormRevision {
    readonly id: string;
    readonly revision: number;
    readonly digest: Uint8Array;
}
/** The codec of `FormRevision`: its CBOR, its validity and its JSON. */
export declare const FormRevisionCodec: Codec<FormRevision>;
/** Macer.FormTitle. */
export interface FormTitle {
    readonly en: string;
    readonly ne: string;
}
/** The codec of `FormTitle`: its CBOR, its validity and its JSON. */
export declare const FormTitleCodec: Codec<FormTitle>;
/** Macer.FormAnswer. */
export type FormAnswer = {
    readonly $: 'number';
    readonly value: Decimal;
} | {
    readonly $: 'text';
    readonly value: string;
} | {
    readonly $: 'flag';
    readonly value: boolean;
} | {
    readonly $: 'choices';
    readonly values: readonly string[];
};
/** The codec of `FormAnswer`: its CBOR, its validity and its JSON. */
export declare const FormAnswerCodec: Codec<FormAnswer>;
/** Macer.FormField. */
export interface FormField {
    readonly field: string;
    readonly answer: FormAnswer;
}
/** The codec of `FormField`: its CBOR, its validity and its JSON. */
export declare const FormFieldCodec: Codec<FormField>;
/** `clinic_form` v2 (Macer.ClinicForm). */
export interface ClinicForm {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly form: FormRevision;
    readonly title: FormTitle;
    readonly answers: readonly FormField[];
    readonly signature: Uint8Array;
}
/** The codec of `ClinicForm`: its CBOR, its validity and its JSON. */
export declare const ClinicFormCodec: Codec<ClinicForm>;
/** Macer.EducationSource. */
export type EducationSource = {
    readonly $: 'outside';
} | {
    readonly $: 'licensed';
} | {
    readonly $: 'own';
};
/** The codec of `EducationSource`: its CBOR, its validity and its JSON. */
export declare const EducationSourceCodec: Codec<EducationSource>;
/** Macer.EducationLang. */
export type EducationLang = {
    readonly $: 'en';
} | {
    readonly $: 'ne';
};
/** The codec of `EducationLang`: its CBOR, its validity and its JSON. */
export declare const EducationLangCodec: Codec<EducationLang>;
/** Macer.ClipFormat. */
export type ClipFormat = {
    readonly $: 'mp4';
} | {
    readonly $: 'webm';
};
/** The codec of `ClipFormat`: its CBOR, its validity and its JSON. */
export declare const ClipFormatCodec: Codec<ClipFormat>;
/** Macer.EducationClip. */
export interface EducationClip {
    readonly mime: ClipFormat;
    readonly sha256: Uint8Array;
    readonly byteSize: number;
    readonly durationMs: number;
}
/** The codec of `EducationClip`: its CBOR, its validity and its JSON. */
export declare const EducationClipCodec: Codec<EducationClip>;
/** Macer.IncidenceKind. */
export type IncidenceKind = {
    readonly $: 'entry';
} | {
    readonly $: 'key';
} | {
    readonly $: 'blob';
} | {
    readonly $: 'origin';
};
/** The codec of `IncidenceKind`: its CBOR, its validity and its JSON. */
export declare const IncidenceKindCodec: Codec<IncidenceKind>;
/** Macer.Incidence. */
export interface Incidence {
    readonly role: string;
    readonly to: string;
    readonly kind?: IncidenceKind;
    readonly heldAt?: string;
}
/** The codec of `Incidence`: its CBOR, its validity and its JSON. */
export declare const IncidenceCodec: Codec<Incidence>;
/** Macer.EducationItem. */
export interface EducationItem {
    readonly item: string;
    readonly source: EducationSource;
    readonly title: string;
    readonly text: string;
    readonly lang: EducationLang;
    readonly attribution?: string;
    readonly licence?: string;
    readonly published?: CalendarDate;
    readonly clip?: EducationClip;
    readonly refs: readonly Incidence[];
}
/** The codec of `EducationItem`: its CBOR, its validity and its JSON. */
export declare const EducationItemCodec: Codec<EducationItem>;
/** Macer.EducationBody. */
export type EducationBody = {
    readonly $: 'item';
    readonly piece: EducationItem;
} | {
    readonly $: 'retraction';
    readonly retracts: Ref;
};
/** The codec of `EducationBody`: its CBOR, its validity and its JSON. */
export declare const EducationBodyCodec: Codec<EducationBody>;
/** `clinic_education` v2 (Macer.ClinicEducation). */
export interface ClinicEducation {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly education: EducationBody;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicEducation`: its CBOR, its validity and its JSON. */
export declare const ClinicEducationCodec: Codec<ClinicEducation>;
/** `lab_result` v2 (Macer.LabResult). */
export interface LabResult {
    readonly analyte: string;
    readonly label?: string;
    readonly value: Decimal;
    readonly unit: string;
    readonly reportDate: CalendarDate;
    readonly document?: Ref;
    readonly valueSource?: ValueSource;
}
/** The codec of `LabResult`: its CBOR, its validity and its JSON. */
export declare const LabResultCodec: Codec<LabResult>;
/** Macer.Measurement. */
export type Measurement = {
    readonly $: 'bloodPressure';
    readonly value: BloodPressure;
} | {
    readonly $: 'weight';
    readonly value: Weight;
} | {
    readonly $: 'glucose';
    readonly value: Glucose;
} | {
    readonly $: 'temperature';
    readonly celsius: Decimal;
} | {
    readonly $: 'pulse';
    readonly bpm: Decimal;
} | {
    readonly $: 'height';
    readonly cm: Decimal;
} | {
    readonly $: 'oxygenSaturation';
    readonly percent: Decimal;
} | {
    readonly $: 'waist';
    readonly cm: Decimal;
} | {
    readonly $: 'hip';
    readonly cm: Decimal;
} | {
    readonly $: 'bodyFat';
    readonly percent: Decimal;
};
/** The codec of `Measurement`: its CBOR, its validity and its JSON. */
export declare const MeasurementCodec: Codec<Measurement>;
/** `clinic_measurement` v2 (Macer.ClinicMeasurement). */
export interface ClinicMeasurement {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly takenAt: Instant;
    readonly measurement: Measurement;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicMeasurement`: its CBOR, its validity and its JSON. */
export declare const ClinicMeasurementCodec: Codec<ClinicMeasurement>;
/** `clinic_plan_override` v2 (Macer.ClinicPlanOverride). */
export interface ClinicPlanOverride {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly effectiveFrom: CalendarDate;
    readonly plan: Plan;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicPlanOverride`: its CBOR, its validity and its JSON. */
export declare const ClinicPlanOverrideCodec: Codec<ClinicPlanOverride>;
/** `clinic_lab_result` v2 (Macer.ClinicLabResult). */
export interface ClinicLabResult {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly result: LabResult;
    readonly lab?: string;
    readonly collectedOn: CalendarDate;
    readonly confirms: readonly Ref[];
    readonly signature: Uint8Array;
}
/** The codec of `ClinicLabResult`: its CBOR, its validity and its JSON. */
export declare const ClinicLabResultCodec: Codec<ClinicLabResult>;
/** `clinic_diagnosis` v2 (Macer.ClinicDiagnosis). */
export interface ClinicDiagnosis {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly code: string;
    readonly title: string;
    readonly uri: string;
    readonly release: string;
    readonly main: boolean;
    readonly visit?: Ref;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicDiagnosis`: its CBOR, its validity and its JSON. */
export declare const ClinicDiagnosisCodec: Codec<ClinicDiagnosis>;
/** Macer.NcdRow. */
export type NcdRow = {
    readonly $: 'hypertension';
} | {
    readonly $: 'cvd';
} | {
    readonly $: 'diabetes';
} | {
    readonly $: 'cancer';
} | {
    readonly $: 'copd';
} | {
    readonly $: 'asthma';
} | {
    readonly $: 'ckd';
} | {
    readonly $: 'rhd';
} | {
    readonly $: 'stroke';
} | {
    readonly $: 'heartAttack';
} | {
    readonly $: 'sickleCellHemoglobinopathies';
} | {
    readonly $: 'congenitalHeartDisease';
} | {
    readonly $: 'thyroidDisease';
} | {
    readonly $: 'alcoholLiverDisease';
} | {
    readonly $: 'obesity';
} | {
    readonly $: 'otherNcd';
};
/** The codec of `NcdRow`: its CBOR, its validity and its JSON. */
export declare const NcdRowCodec: Codec<NcdRow>;
/** Macer.MentalHealthRow. */
export type MentalHealthRow = {
    readonly $: 'depression';
} | {
    readonly $: 'suicideAttempt';
} | {
    readonly $: 'epilepsy';
} | {
    readonly $: 'psychosis';
} | {
    readonly $: 'anxiety';
} | {
    readonly $: 'childAdolescentEmotionalBehavioural';
} | {
    readonly $: 'dementia';
} | {
    readonly $: 'conversion';
} | {
    readonly $: 'bipolarDisorder';
} | {
    readonly $: 'otherMentalDisorder';
} | {
    readonly $: 'alcoholUseDisorder';
} | {
    readonly $: 'otherSubstanceUseDisorder';
};
/** The codec of `MentalHealthRow`: its CBOR, its validity and its JSON. */
export declare const MentalHealthRowCodec: Codec<MentalHealthRow>;
/** Macer.InjuryRow. */
export type InjuryRow = {
    readonly $: 'rti';
} | {
    readonly $: 'fall';
} | {
    readonly $: 'burn';
} | {
    readonly $: 'drowning';
} | {
    readonly $: 'bites';
} | {
    readonly $: 'occupationalInjury';
} | {
    readonly $: 'violence';
} | {
    readonly $: 'selfHarm';
};
/** The codec of `InjuryRow`: its CBOR, its validity and its JSON. */
export declare const InjuryRowCodec: Codec<InjuryRow>;
/** Macer.RegisterLine. */
export type RegisterLine = {
    readonly $: 'ncd';
    readonly row: NcdRow;
} | {
    readonly $: 'mentalHealth';
    readonly row: MentalHealthRow;
} | {
    readonly $: 'injury';
    readonly row: InjuryRow;
};
/** The codec of `RegisterLine`: its CBOR, its validity and its JSON. */
export declare const RegisterLineCodec: Codec<RegisterLine>;
/** Macer.RegisterClient. */
export type RegisterClient = {
    readonly $: 'new';
} | {
    readonly $: 'old';
};
/** The codec of `RegisterClient`: its CBOR, its validity and its JSON. */
export declare const RegisterClientCodec: Codec<RegisterClient>;
/** Macer.RegisterServices. */
export interface RegisterServices {
    readonly medicine: boolean;
    readonly psychosocial: boolean;
    readonly counselling: boolean;
    readonly other: boolean;
}
/** The codec of `RegisterServices`: its CBOR, its validity and its JSON. */
export declare const RegisterServicesCodec: Codec<RegisterServices>;
/** Macer.DeathCause. */
export type DeathCause = {
    readonly $: 'cardiovascularDisease';
} | {
    readonly $: 'cancer';
} | {
    readonly $: 'diabetes';
} | {
    readonly $: 'chronicRespiratoryDiseases';
} | {
    readonly $: 'suicide';
} | {
    readonly $: 'otherNcd';
};
/** The codec of `DeathCause`: its CBOR, its validity and its JSON. */
export declare const DeathCauseCodec: Codec<DeathCause>;
/** Macer.CancerType. */
export type CancerType = {
    readonly $: 'cervical';
} | {
    readonly $: 'oral';
} | {
    readonly $: 'breast';
} | {
    readonly $: 'lungs';
} | {
    readonly $: 'others';
};
/** The codec of `CancerType`: its CBOR, its validity and its JSON. */
export declare const CancerTypeCodec: Codec<CancerType>;
/** `clinic_register_entry` v2 (Macer.ClinicRegisterEntry). */
export interface ClinicRegisterEntry {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly line: RegisterLine;
    readonly client: RegisterClient;
    readonly services: RegisterServices;
    readonly died: boolean;
    readonly deathCause?: DeathCause;
    readonly cancerType?: CancerType;
    readonly regular?: boolean;
    readonly improved?: boolean;
    readonly referredIn?: string;
    readonly referredOut?: string;
    readonly diagnosis?: Ref;
    readonly visit?: Ref;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicRegisterEntry`: its CBOR, its validity and its JSON. */
export declare const ClinicRegisterEntryCodec: Codec<ClinicRegisterEntry>;
/** Macer.ChecklistItemKind. */
export type ChecklistItemKind = {
    readonly $: 'test';
} | {
    readonly $: 'followUp';
} | {
    readonly $: 'visit';
} | {
    readonly $: 'refill';
};
/** The codec of `ChecklistItemKind`: its CBOR, its validity and its JSON. */
export declare const ChecklistItemKindCodec: Codec<ChecklistItemKind>;
/** Macer.RailAddress. */
export type RailAddress = {
    readonly $: 'vpa';
    readonly value: string;
} | {
    readonly $: 'email';
    readonly value: string;
} | {
    readonly $: 'mobile';
    readonly value: string;
};
/** The codec of `RailAddress`: its CBOR, its validity and its JSON. */
export declare const RailAddressCodec: Codec<RailAddress>;
/** Macer.Currency. */
export type Currency = {
    readonly $: 'npr';
} | {
    readonly $: 'usd';
};
/** The codec of `Currency`: its CBOR, its validity and its JSON. */
export declare const CurrencyCodec: Codec<Currency>;
/** Macer.PayAmount. */
export interface PayAmount {
    readonly minor: bigint;
    readonly currency: Currency;
}
/** The codec of `PayAmount`: its CBOR, its validity and its JSON. */
export declare const PayAmountCodec: Codec<PayAmount>;
/** Macer.PayTerms. */
export interface PayTerms {
    readonly account: RailAddress;
    readonly rails: readonly string[];
    readonly amount: PayAmount;
    readonly reference: string;
}
/** The codec of `PayTerms`: its CBOR, its validity and its JSON. */
export declare const PayTermsCodec: Codec<PayTerms>;
/** Macer.ChecklistPay. */
export type ChecklistPay = {
    readonly $: 'terms';
    readonly terms: PayTerms;
} | {
    readonly $: 'invoice';
    readonly invoice: RecordId;
};
/** The codec of `ChecklistPay`: its CBOR, its validity and its JSON. */
export declare const ChecklistPayCodec: Codec<ChecklistPay>;
/** Macer.ChecklistItem. */
export interface ChecklistItem {
    readonly id: string;
    readonly kind: ChecklistItemKind;
    readonly text: string;
    readonly link?: string;
    readonly due?: CalendarDate;
    readonly pay?: ChecklistPay;
}
/** The codec of `ChecklistItem`: its CBOR, its validity and its JSON. */
export declare const ChecklistItemCodec: Codec<ChecklistItem>;
/** `clinic_checklist` v2 (Macer.ClinicChecklist). */
export interface ClinicChecklist {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly title?: string;
    readonly items: readonly ChecklistItem[];
    readonly signature: Uint8Array;
}
/** The codec of `ClinicChecklist`: its CBOR, its validity and its JSON. */
export declare const ClinicChecklistCodec: Codec<ClinicChecklist>;
/** Macer.ToothCondition. */
export type ToothCondition = {
    readonly $: 'sound';
} | {
    readonly $: 'filled';
} | {
    readonly $: 'compromised';
} | {
    readonly $: 'rootCanalTreated';
} | {
    readonly $: 'missing';
} | {
    readonly $: 'rotated';
} | {
    readonly $: 'displaced';
} | {
    readonly $: 'gumRecession';
} | {
    readonly $: 'caries';
} | {
    readonly $: 'crown';
} | {
    readonly $: 'bridge';
} | {
    readonly $: 'implant';
} | {
    readonly $: 'fractured';
} | {
    readonly $: 'mobile';
} | {
    readonly $: 'abscess';
};
/** The codec of `ToothCondition`: its CBOR, its validity and its JSON. */
export declare const ToothConditionCodec: Codec<ToothCondition>;
/** Macer.ToothStatus. */
export type ToothStatus = {
    readonly $: 'existing';
} | {
    readonly $: 'planned';
} | {
    readonly $: 'done';
};
/** The codec of `ToothStatus`: its CBOR, its validity and its JSON. */
export declare const ToothStatusCodec: Codec<ToothStatus>;
/** Macer.ToothSeverity. */
export type ToothSeverity = {
    readonly $: 'mild';
} | {
    readonly $: 'moderate';
} | {
    readonly $: 'severe';
};
/** The codec of `ToothSeverity`: its CBOR, its validity and its JSON. */
export declare const ToothSeverityCodec: Codec<ToothSeverity>;
/** Macer.ToothSurface. */
export type ToothSurface = {
    readonly $: 'm';
} | {
    readonly $: 'd';
} | {
    readonly $: 'o';
} | {
    readonly $: 'b';
} | {
    readonly $: 'l';
};
/** The codec of `ToothSurface`: its CBOR, its validity and its JSON. */
export declare const ToothSurfaceCodec: Codec<ToothSurface>;
/** Macer.DentalTooth. */
export interface DentalTooth {
    readonly tooth: number;
    readonly condition: ToothCondition;
    readonly status: ToothStatus;
    readonly note?: string;
    readonly severity?: ToothSeverity;
    readonly date: CalendarDate;
    readonly surfaces?: readonly ToothSurface[];
}
/** The codec of `DentalTooth`: its CBOR, its validity and its JSON. */
export declare const DentalToothCodec: Codec<DentalTooth>;
/** `clinic_dental_chart` v2 (Macer.ClinicDentalChart). */
export interface ClinicDentalChart {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly revises?: Ref;
    readonly setsAside?: readonly RecordId[];
    readonly teeth: readonly DentalTooth[];
    readonly signature: Uint8Array;
}
/** The codec of `ClinicDentalChart`: its CBOR, its validity and its JSON. */
export declare const ClinicDentalChartCodec: Codec<ClinicDentalChart>;
/** Macer.PerioDepths. */
export interface PerioDepths {
    readonly mb?: number;
    readonly b?: number;
    readonly db?: number;
    readonly ml?: number;
    readonly l?: number;
    readonly dl?: number;
}
/** The codec of `PerioDepths`: its CBOR, its validity and its JSON. */
export declare const PerioDepthsCodec: Codec<PerioDepths>;
/** Macer.PerioSite. */
export type PerioSite = {
    readonly $: 'mb';
} | {
    readonly $: 'b';
} | {
    readonly $: 'db';
} | {
    readonly $: 'ml';
} | {
    readonly $: 'l';
} | {
    readonly $: 'dl';
};
/** The codec of `PerioSite`: its CBOR, its validity and its JSON. */
export declare const PerioSiteCodec: Codec<PerioSite>;
/** Macer.PerioTooth. */
export interface PerioTooth {
    readonly tooth: number;
    readonly depths: PerioDepths;
    readonly bleeding?: readonly PerioSite[];
    readonly note?: string;
}
/** The codec of `PerioTooth`: its CBOR, its validity and its JSON. */
export declare const PerioToothCodec: Codec<PerioTooth>;
/** `clinic_perio_chart` v2 (Macer.ClinicPerioChart). */
export interface ClinicPerioChart {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly revises?: Ref;
    readonly examinedOn: CalendarDate;
    readonly teeth: readonly PerioTooth[];
    readonly signature: Uint8Array;
}
/** The codec of `ClinicPerioChart`: its CBOR, its validity and its JSON. */
export declare const ClinicPerioChartCodec: Codec<ClinicPerioChart>;
/** Macer.StepStatus. */
export type StepStatus = {
    readonly $: 'planned';
} | {
    readonly $: 'done';
};
/** The codec of `StepStatus`: its CBOR, its validity and its JSON. */
export declare const StepStatusCodec: Codec<StepStatus>;
/** Macer.TreatmentItem. */
export interface TreatmentItem {
    readonly id: string;
    readonly name: string;
    readonly unitPaisa: bigint;
}
/** The codec of `TreatmentItem`: its CBOR, its validity and its JSON. */
export declare const TreatmentItemCodec: Codec<TreatmentItem>;
/** Macer.TreatmentStep. */
export interface TreatmentStep {
    readonly id: string;
    readonly tooth?: number;
    readonly procedure: string;
    readonly options?: readonly string[];
    readonly visit: number;
    readonly status: StepStatus;
    readonly item?: TreatmentItem;
}
/** The codec of `TreatmentStep`: its CBOR, its validity and its JSON. */
export declare const TreatmentStepCodec: Codec<TreatmentStep>;
/** Macer.PlanAcceptance. */
export interface PlanAcceptance {
    readonly consent: RecordId;
    readonly on: CalendarDate;
}
/** The codec of `PlanAcceptance`: its CBOR, its validity and its JSON. */
export declare const PlanAcceptanceCodec: Codec<PlanAcceptance>;
/** `clinic_treatment_plan` v2 (Macer.ClinicTreatmentPlan). */
export interface ClinicTreatmentPlan {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly revises?: Ref;
    readonly steps: readonly TreatmentStep[];
    readonly accepted?: PlanAcceptance;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicTreatmentPlan`: its CBOR, its validity and its JSON. */
export declare const ClinicTreatmentPlanCodec: Codec<ClinicTreatmentPlan>;
/** Macer.DentalImageKind. */
export type DentalImageKind = {
    readonly $: 'xray';
} | {
    readonly $: 'photo';
};
/** The codec of `DentalImageKind`: its CBOR, its validity and its JSON. */
export declare const DentalImageKindCodec: Codec<DentalImageKind>;
/** Macer.ImageFormat. */
export type ImageFormat = {
    readonly $: 'jpeg';
} | {
    readonly $: 'png';
};
/** The codec of `ImageFormat`: its CBOR, its validity and its JSON. */
export declare const ImageFormatCodec: Codec<ImageFormat>;
/** Macer.ImageFile. */
export interface ImageFile {
    readonly mime: ImageFormat;
    readonly sha256: Uint8Array;
    readonly byteSize: number;
}
/** The codec of `ImageFile`: its CBOR, its validity and its JSON. */
export declare const ImageFileCodec: Codec<ImageFile>;
/** `clinic_dental_image` v2 (Macer.ClinicDentalImage). */
export interface ClinicDentalImage {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly image: DentalImageKind;
    readonly tooth?: number;
    readonly takenOn: CalendarDate;
    readonly caption?: string;
    readonly file: ImageFile;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicDentalImage`: its CBOR, its validity and its JSON. */
export declare const ClinicDentalImageCodec: Codec<ClinicDentalImage>;
/** Macer.PhotoView. */
export type PhotoView = {
    readonly $: 'before';
} | {
    readonly $: 'after';
} | {
    readonly $: 'progress';
};
/** The codec of `PhotoView`: its CBOR, its validity and its JSON. */
export declare const PhotoViewCodec: Codec<PhotoView>;
/** `clinic_clinical_photo` v2 (Macer.ClinicClinicalPhoto). */
export interface ClinicClinicalPhoto {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly area: string;
    readonly view: PhotoView;
    readonly pairedWith?: Ref;
    readonly takenOn: CalendarDate;
    readonly caption?: string;
    readonly marketing: boolean;
    readonly file: ImageFile;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicClinicalPhoto`: its CBOR, its validity and its JSON. */
export declare const ClinicClinicalPhotoCodec: Codec<ClinicClinicalPhoto>;
/** Macer.InjectionPoint. */
export interface InjectionPoint {
    readonly area: string;
    readonly x: Decimal;
    readonly y: Decimal;
    readonly product: string;
    readonly units?: Decimal;
    readonly lot?: string;
    readonly expiry?: CalendarDate;
}
/** The codec of `InjectionPoint`: its CBOR, its validity and its JSON. */
export declare const InjectionPointCodec: Codec<InjectionPoint>;
/** `clinic_injection_map` v2 (Macer.ClinicInjectionMap). */
export interface ClinicInjectionMap {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly treatedOn: CalendarDate;
    readonly procedure: string;
    readonly points: readonly InjectionPoint[];
    readonly note?: string;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicInjectionMap`: its CBOR, its validity and its JSON. */
export declare const ClinicInjectionMapCodec: Codec<ClinicInjectionMap>;
/** Macer.InvoiceLineStep. */
export interface InvoiceLineStep {
    readonly plan: RecordId;
    readonly id: string;
}
/** The codec of `InvoiceLineStep`: its CBOR, its validity and its JSON. */
export declare const InvoiceLineStepCodec: Codec<InvoiceLineStep>;
/** Macer.InvoiceLine. */
export interface InvoiceLine {
    readonly itemId: string;
    readonly name: string;
    readonly unitPaisa: bigint;
    readonly quantity: number;
    readonly totalPaisa: bigint;
    readonly tax: string;
    readonly step?: InvoiceLineStep;
}
/** The codec of `InvoiceLine`: its CBOR, its validity and its JSON. */
export declare const InvoiceLineCodec: Codec<InvoiceLine>;
/** Macer.InvoiceTax. */
export interface InvoiceTax {
    readonly id: string;
    readonly name: string;
    readonly basisPoints: number;
    readonly taxablePaisa: bigint;
    readonly taxPaisa: bigint;
}
/** The codec of `InvoiceTax`: its CBOR, its validity and its JSON. */
export declare const InvoiceTaxCodec: Codec<InvoiceTax>;
/** Macer.PayAccept. */
export interface PayAccept {
    readonly account: RailAddress;
    readonly rails: readonly string[];
}
/** The codec of `PayAccept`: its CBOR, its validity and its JSON. */
export declare const PayAcceptCodec: Codec<PayAccept>;
/** `clinic_invoice` v2 (Macer.ClinicInvoice). */
export interface ClinicInvoice {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly series: string;
    readonly fiscalYear: string;
    readonly number: bigint;
    readonly issuedOn: CalendarDate;
    readonly lines: readonly InvoiceLine[];
    readonly taxes: readonly InvoiceTax[];
    readonly totalPaisa: bigint;
    readonly buyerPan?: string;
    readonly pay?: PayAccept;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicInvoice`: its CBOR, its validity and its JSON. */
export declare const ClinicInvoiceCodec: Codec<ClinicInvoice>;
/** Macer.CreditReason. */
export type CreditReason = {
    readonly $: 'error';
} | {
    readonly $: 'returned';
} | {
    readonly $: 'cancelled';
} | {
    readonly $: 'discount';
} | {
    readonly $: 'other';
};
/** The codec of `CreditReason`: its CBOR, its validity and its JSON. */
export declare const CreditReasonCodec: Codec<CreditReason>;
/** `clinic_credit_note` v2 (Macer.ClinicCreditNote). */
export interface ClinicCreditNote {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly series: string;
    readonly fiscalYear: string;
    readonly number: bigint;
    readonly invoice: Ref;
    readonly issuedOn: CalendarDate;
    readonly reason: CreditReason;
    readonly note?: string;
    readonly totalPaisa: bigint;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicCreditNote`: its CBOR, its validity and its JSON. */
export declare const ClinicCreditNoteCodec: Codec<ClinicCreditNote>;
/** Macer.PaymentMethod. */
export type PaymentMethod = {
    readonly $: 'cash';
} | {
    readonly $: 'card';
} | {
    readonly $: 'counterQr';
} | {
    readonly $: 'requestToPay';
};
/** The codec of `PaymentMethod`: its CBOR, its validity and its JSON. */
export declare const PaymentMethodCodec: Codec<PaymentMethod>;
/** `clinic_payment` v2 (Macer.ClinicPayment). */
export interface ClinicPayment {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly invoice: Ref;
    readonly amountPaisa: bigint;
    readonly method: PaymentMethod;
    readonly reference?: string;
    readonly paidOn: CalendarDate;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicPayment`: its CBOR, its validity and its JSON. */
export declare const ClinicPaymentCodec: Codec<ClinicPayment>;
/** Macer.MedicineQuantity. */
export interface MedicineQuantity {
    readonly count: number;
    readonly unit: string;
}
/** The codec of `MedicineQuantity`: its CBOR, its validity and its JSON. */
export declare const MedicineQuantityCodec: Codec<MedicineQuantity>;
/** Macer.PrescribedMedicine. */
export interface PrescribedMedicine {
    readonly generic: string;
    readonly form: string;
    readonly strength: string;
    readonly frequency: string;
    readonly duration: string;
    readonly instructions: string;
    readonly quantity?: MedicineQuantity;
}
/** The codec of `PrescribedMedicine`: its CBOR, its validity and its JSON. */
export declare const PrescribedMedicineCodec: Codec<PrescribedMedicine>;
/** `clinic_prescription` v2 (Macer.ClinicPrescription). */
export interface ClinicPrescription {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly medicines: readonly PrescribedMedicine[];
    readonly teleconsult: boolean;
    readonly note?: string;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicPrescription`: its CBOR, its validity and its JSON. */
export declare const ClinicPrescriptionCodec: Codec<ClinicPrescription>;
/** Macer.Prescriber. */
export interface Prescriber {
    readonly name: string;
    readonly nmcNumber: string;
}
/** The codec of `Prescriber`: its CBOR, its validity and its JSON. */
export declare const PrescriberCodec: Codec<Prescriber>;
/** Macer.DispensedLine. */
export interface DispensedLine {
    readonly generic: string;
    readonly batch: string;
    readonly expiry: CalendarDate;
    readonly quantity: MedicineQuantity;
}
/** The codec of `DispensedLine`: its CBOR, its validity and its JSON. */
export declare const DispensedLineCodec: Codec<DispensedLine>;
/** `clinic_dispensing` v2 (Macer.ClinicDispensing). */
export interface ClinicDispensing {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly prescription: Ref;
    readonly prescriber: Prescriber;
    readonly lines: readonly DispensedLine[];
    readonly dispensedOn: CalendarDate;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicDispensing`: its CBOR, its validity and its JSON. */
export declare const ClinicDispensingCodec: Codec<ClinicDispensing>;
/** Macer.AppointmentStatus. */
export type AppointmentStatus = {
    readonly $: 'booked';
} | {
    readonly $: 'arrived';
} | {
    readonly $: 'seen';
} | {
    readonly $: 'notSeen';
} | {
    readonly $: 'cancelled';
};
/** The codec of `AppointmentStatus`: its CBOR, its validity and its JSON. */
export declare const AppointmentStatusCodec: Codec<AppointmentStatus>;
/** `clinic_appointment` v2 (Macer.ClinicAppointment). */
export interface ClinicAppointment {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly revises?: Ref;
    readonly startsAt: Instant;
    readonly minutes: number;
    readonly seenBy?: string;
    readonly reason?: string;
    readonly status: AppointmentStatus;
    readonly token?: number;
    readonly room?: string;
    readonly setsAside?: readonly RecordId[];
    readonly order?: RecordId;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicAppointment`: its CBOR, its validity and its JSON. */
export declare const ClinicAppointmentCodec: Codec<ClinicAppointment>;
/** Macer.Slot. */
export interface Slot {
    readonly startsAt: Instant;
    readonly minutes: number;
    readonly seenBy?: string;
}
/** The codec of `Slot`: its CBOR, its validity and its JSON. */
export declare const SlotCodec: Codec<Slot>;
/** `clinic_slots` v2 (Macer.ClinicSlots). */
export interface ClinicSlots {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly service: string;
    readonly slots: readonly Slot[];
    readonly validUntil: Instant;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicSlots`: its CBOR, its validity and its JSON. */
export declare const ClinicSlotsCodec: Codec<ClinicSlots>;
/** Macer.ProgrammeType. */
export type ProgrammeType = {
    readonly $: 'exercise';
} | {
    readonly $: 'meal';
} | {
    readonly $: 'training';
};
/** The codec of `ProgrammeType`: its CBOR, its validity and its JSON. */
export declare const ProgrammeTypeCodec: Codec<ProgrammeType>;
/** Macer.ProgrammeItem. */
export interface ProgrammeItem {
    readonly text: string;
    readonly times?: readonly ClockTime[];
}
/** The codec of `ProgrammeItem`: its CBOR, its validity and its JSON. */
export declare const ProgrammeItemCodec: Codec<ProgrammeItem>;
/** `clinic_programme` v2 (Macer.ClinicProgramme). */
export interface ClinicProgramme {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly type: ProgrammeType;
    readonly title: string;
    readonly items: readonly ProgrammeItem[];
    readonly startsOn: CalendarDate;
    readonly endsOn?: CalendarDate;
    readonly revises?: Ref;
    readonly ended: boolean;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicProgramme`: its CBOR, its validity and its JSON. */
export declare const ClinicProgrammeCodec: Codec<ClinicProgramme>;
/** `clinic_admission` v2 (Macer.ClinicAdmission). */
export interface ClinicAdmission {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly admittedAt: Instant;
    readonly hospitalNumber: string;
    readonly ward: string;
    readonly reason: string;
    readonly under?: string;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicAdmission`: its CBOR, its validity and its JSON. */
export declare const ClinicAdmissionCodec: Codec<ClinicAdmission>;
/** `clinic_discharge_summary` v2 (Macer.ClinicDischargeSummary). */
export interface ClinicDischargeSummary {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly admission: Ref;
    readonly dischargedAt: Instant;
    readonly diagnoses: readonly string[];
    readonly summary: string;
    readonly medicines: readonly PrescribedMedicine[];
    readonly followUp?: string;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicDischargeSummary`: its CBOR, its validity and its JSON. */
export declare const ClinicDischargeSummaryCodec: Codec<ClinicDischargeSummary>;
/** Macer.OrderState. */
export type OrderState = {
    readonly $: 'accepted';
} | {
    readonly $: 'declined';
} | {
    readonly $: 'onTheWay';
} | {
    readonly $: 'collected';
} | {
    readonly $: 'delivered';
} | {
    readonly $: 'done';
};
/** The codec of `OrderState`: its CBOR, its validity and its JSON. */
export declare const OrderStateCodec: Codec<OrderState>;
/** `clinic_order_status` v2 (Macer.ClinicOrderStatus). */
export interface ClinicOrderStatus {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly order: Ref;
    readonly status: OrderState;
    readonly expectedAt?: Instant;
    readonly note?: string;
    readonly pay?: ChecklistPay;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicOrderStatus`: its CBOR, its validity and its JSON. */
export declare const ClinicOrderStatusCodec: Codec<ClinicOrderStatus>;
/** Macer.OfficeGrant. */
export interface OfficeGrant {
    readonly id: string;
    readonly staffId: string;
    readonly role: ClinicRole;
    readonly administrator: boolean;
    readonly key: Uint8Array;
    readonly validFrom: Instant;
    readonly validUntil?: Instant;
    readonly grantedBy?: string;
    readonly signature: Uint8Array;
}
/** The codec of `OfficeGrant`: its CBOR, its validity and its JSON. */
export declare const OfficeGrantCodec: Codec<OfficeGrant>;
/** Macer.OfficeCut. */
export interface OfficeCut {
    readonly previous?: Uint8Array;
    readonly madeAt: Instant;
    readonly grants: readonly OfficeGrant[];
    readonly suspended: readonly string[];
}
/** The codec of `OfficeCut`: its CBOR, its validity and its JSON. */
export declare const OfficeCutCodec: Codec<OfficeCut>;
/** Macer.OfficeSeal. */
export interface OfficeSeal {
    readonly key: Uint8Array;
    readonly signature: Uint8Array;
}
/** The codec of `OfficeSeal`: its CBOR, its validity and its JSON. */
export declare const OfficeSealCodec: Codec<OfficeSeal>;
/** `clinic_checkpoint` v2 (Macer.ClinicCheckpoint). */
export interface ClinicCheckpoint {
    readonly clinic: Ref;
    readonly patient: Ref;
    readonly actor: ClinicActor;
    readonly digest: Uint8Array;
    readonly cut: OfficeCut;
    readonly seals: readonly OfficeSeal[];
    readonly anchor?: Uint8Array;
    readonly signature: Uint8Array;
}
/** The codec of `ClinicCheckpoint`: its CBOR, its validity and its JSON. */
export declare const ClinicCheckpointCodec: Codec<ClinicCheckpoint>;
/** Macer.ChecklistAnswer. */
export type ChecklistAnswer = {
    readonly $: 'approved';
} | {
    readonly $: 'declined';
};
/** The codec of `ChecklistAnswer`: its CBOR, its validity and its JSON. */
export declare const ChecklistAnswerCodec: Codec<ChecklistAnswer>;
/** `checklist_response` v2 (Macer.ChecklistResponse). */
export interface ChecklistResponse {
    readonly clinic: Ref;
    readonly checklist: Ref;
    readonly item: string;
    readonly answer: ChecklistAnswer;
}
/** The codec of `ChecklistResponse`: its CBOR, its validity and its JSON. */
export declare const ChecklistResponseCodec: Codec<ChecklistResponse>;
/** Macer.ThreadState. */
export type ThreadState = {
    readonly $: 'opened';
} | {
    readonly $: 'closed';
};
/** The codec of `ThreadState`: its CBOR, its validity and its JSON. */
export declare const ThreadStateCodec: Codec<ThreadState>;
/** Macer.PatientSaid. */
export type PatientSaid = {
    readonly $: 'text';
    readonly text: string;
} | {
    readonly $: 'thread';
    readonly thread: ThreadState;
};
/** The codec of `PatientSaid`: its CBOR, its validity and its JSON. */
export declare const PatientSaidCodec: Codec<PatientSaid>;
/** `patient_message` v2 (Macer.PatientMessage). */
export interface PatientMessage {
    readonly clinic: Ref;
    readonly said: PatientSaid;
}
/** The codec of `PatientMessage`: its CBOR, its validity and its JSON. */
export declare const PatientMessageCodec: Codec<PatientMessage>;
/** Macer.OrderPlace. */
export type OrderPlace = {
    readonly $: 'home';
    readonly address: string;
} | {
    readonly $: 'premises';
};
/** The codec of `OrderPlace`: its CBOR, its validity and its JSON. */
export declare const OrderPlaceCodec: Codec<OrderPlace>;
/** `order` v2 (Macer.Order). */
export interface Order {
    readonly clinic: Ref;
    readonly listingIssuedAt: Instant;
    readonly service: string;
    readonly place: OrderPlace;
    readonly wantedAt?: Instant;
    readonly slot?: Instant;
    readonly tests?: readonly string[];
    readonly note?: string;
}
/** The codec of `Order`: its CBOR, its validity and its JSON. */
export declare const OrderCodec: Codec<Order>;
/** Macer.NoteTextSource. */
export type NoteTextSource = {
    readonly $: 'typed';
} | {
    readonly $: 'stt';
} | {
    readonly $: 'aiTranscribe';
} | {
    readonly $: 'voice';
};
/** The codec of `NoteTextSource`: its CBOR, its validity and its JSON. */
export declare const NoteTextSourceCodec: Codec<NoteTextSource>;
/** `note` v2 (Macer.Note). */
export interface Note {
    readonly text: string;
    readonly textSource?: NoteTextSource;
    readonly askDoctor?: boolean;
}
/** The codec of `Note`: its CBOR, its validity and its JSON. */
export declare const NoteCodec: Codec<Note>;
/** Macer.SymptomType. */
export type SymptomType = {
    readonly $: 'hypo';
} | {
    readonly $: 'hyper';
} | {
    readonly $: 'sickDay';
} | {
    readonly $: 'other';
};
/** The codec of `SymptomType`: its CBOR, its validity and its JSON. */
export declare const SymptomTypeCodec: Codec<SymptomType>;
/** `symptom` v2 (Macer.Symptom). */
export interface Symptom {
    readonly type: SymptomType;
    readonly note?: string;
}
/** The codec of `Symptom`: its CBOR, its validity and its JSON. */
export declare const SymptomCodec: Codec<Symptom>;
/** Macer.Joint. */
export type Joint = {
    readonly $: 'neck';
} | {
    readonly $: 'shoulder';
} | {
    readonly $: 'elbow';
} | {
    readonly $: 'wrist';
} | {
    readonly $: 'hand';
} | {
    readonly $: 'back';
} | {
    readonly $: 'hip';
} | {
    readonly $: 'knee';
} | {
    readonly $: 'ankle';
} | {
    readonly $: 'foot';
} | {
    readonly $: 'other';
    readonly name: string;
};
/** The codec of `Joint`: its CBOR, its validity and its JSON. */
export declare const JointCodec: Codec<Joint>;
/** Macer.JointSide. */
export type JointSide = {
    readonly $: 'left';
} | {
    readonly $: 'right';
} | {
    readonly $: 'both';
} | {
    readonly $: 'none';
};
/** The codec of `JointSide`: its CBOR, its validity and its JSON. */
export declare const JointSideCodec: Codec<JointSide>;
/** `joint_symptom` v2 (Macer.JointSymptom). */
export interface JointSymptom {
    readonly joint: Joint;
    readonly side: JointSide;
    readonly pain: number;
    readonly stiffnessMin?: number;
    readonly swelling?: boolean;
    readonly note?: string;
}
/** The codec of `JointSymptom`: its CBOR, its validity and its JSON. */
export declare const JointSymptomCodec: Codec<JointSymptom>;
/** Macer.ActivityIntensity. */
export type ActivityIntensity = {
    readonly $: 'low';
} | {
    readonly $: 'medium';
} | {
    readonly $: 'high';
};
/** The codec of `ActivityIntensity`: its CBOR, its validity and its JSON. */
export declare const ActivityIntensityCodec: Codec<ActivityIntensity>;
/** `activity` v2 (Macer.Activity). */
export interface Activity {
    readonly type: string;
    readonly durationMin: number;
    readonly intensity: ActivityIntensity;
    readonly note?: string;
}
/** The codec of `Activity`: its CBOR, its validity and its JSON. */
export declare const ActivityCodec: Codec<Activity>;
/** Macer.MealNote. */
export type MealNote = {
    readonly $: 'light';
} | {
    readonly $: 'usual';
} | {
    readonly $: 'heavy';
};
/** The codec of `MealNote`: its CBOR, its validity and its JSON. */
export declare const MealNoteCodec: Codec<MealNote>;
/** Macer.MealNoteBy. */
export type MealNoteBy = {
    readonly $: 'patient';
} | {
    readonly $: 'ai';
};
/** The codec of `MealNoteBy`: its CBOR, its validity and its JSON. */
export declare const MealNoteByCodec: Codec<MealNoteBy>;
/** `meal` v2 (Macer.Meal). */
export interface Meal {
    readonly description?: string;
    readonly note?: MealNote;
    readonly noteBy?: MealNoteBy;
}
/** The codec of `Meal`: its CBOR, its validity and its JSON. */
export declare const MealCodec: Codec<Meal>;
/** Macer.SupplyItem. */
export type SupplyItem = {
    readonly $: 'lancet';
} | {
    readonly $: 'penNeedle';
} | {
    readonly $: 'other';
    readonly name: string;
};
/** The codec of `SupplyItem`: its CBOR, its validity and its JSON. */
export declare const SupplyItemCodec: Codec<SupplyItem>;
/** `supply` v2 (Macer.Supply). */
export interface Supply {
    readonly item: SupplyItem;
    readonly changedAt: Instant;
}
/** The codec of `Supply`: its CBOR, its validity and its JSON. */
export declare const SupplyCodec: Codec<Supply>;
/** Macer.DocumentType. */
export type DocumentType = {
    readonly $: 'labReport';
} | {
    readonly $: 'prescription';
} | {
    readonly $: 'other';
};
/** The codec of `DocumentType`: its CBOR, its validity and its JSON. */
export declare const DocumentTypeCodec: Codec<DocumentType>;
/** `document` v2 (Macer.Document). */
export interface Document {
    readonly docType: DocumentType;
    readonly title?: string;
    readonly documentDate?: CalendarDate;
    readonly note?: string;
}
/** The codec of `Document`: its CBOR, its validity and its JSON. */
export declare const DocumentCodec: Codec<Document>;
/** Macer.Band. */
export type Band = {
    readonly $: 'below';
} | {
    readonly $: 'inBand';
} | {
    readonly $: 'above';
};
/** The codec of `Band`: its CBOR, its validity and its JSON. */
export declare const BandCodec: Codec<Band>;
/** Macer.BandSource. */
export type BandSource = {
    readonly $: 'plan';
} | {
    readonly $: 'whoPen';
} | {
    readonly $: 'ada2026';
};
/** The codec of `BandSource`: its CBOR, its validity and its JSON. */
export declare const BandSourceCodec: Codec<BandSource>;
/** Macer.Boundary. */
export type Boundary = {
    readonly $: 'underUrgent';
} | {
    readonly $: 'underLow';
} | {
    readonly $: 'atOrOverReferral';
};
/** The codec of `Boundary`: its CBOR, its validity and its JSON. */
export declare const BoundaryCodec: Codec<Boundary>;
/** `glucose_band` v2 (Macer.GlucoseBand). */
export interface GlucoseBand {
    readonly band?: Band;
    readonly source?: BandSource;
    readonly boundary?: Boundary;
}
/** The codec of `GlucoseBand`: its CBOR, its validity and its JSON. */
export declare const GlucoseBandCodec: Codec<GlucoseBand>;
/** `glucose_alert` v2 (Macer.GlucoseAlert). */
export interface GlucoseAlert {
    readonly boundary: Boundary;
    readonly source: BandSource;
}
/** The codec of `GlucoseAlert`: its CBOR, its validity and its JSON. */
export declare const GlucoseAlertCodec: Codec<GlucoseAlert>;
/** Macer.HolderAnswer. */
export type HolderAnswer = {
    readonly $: 'signed';
    readonly commit: Uint8Array;
    readonly receipt: string;
    readonly verifiedAt: Instant;
} | {
    readonly $: 'expired';
    readonly erasedAt?: string;
    readonly answeredAt: Instant;
};
/** The codec of `HolderAnswer`: its CBOR, its validity and its JSON. */
export declare const HolderAnswerCodec: Codec<HolderAnswer>;
/** `holder_receipt` v2 (Macer.HolderReceipt). */
export interface HolderReceipt {
    readonly subject: Ref;
    readonly answer: HolderAnswer;
}
/** The codec of `HolderReceipt`: its CBOR, its validity and its JSON. */
export declare const HolderReceiptCodec: Codec<HolderReceipt>;
/** Macer.EntrySource. */
export type EntrySource = {
    readonly $: 'manual';
} | {
    readonly $: 'photoAssisted';
} | {
    readonly $: 'imported';
} | {
    readonly $: 'system';
};
/** The codec of `EntrySource`: its CBOR, its validity and its JSON. */
export declare const EntrySourceCodec: Codec<EntrySource>;
/** `clinic_entry` v1 (Macer.ClinicEntry). */
export interface ClinicEntry {
    readonly entryId: RecordId;
    readonly kind: string;
    readonly occurredAt: Instant;
    readonly recordedAt: Instant;
    readonly deviceId: string;
    readonly source: EntrySource;
    readonly supersedes?: Ref;
    readonly retracts?: Ref;
    readonly version: number;
    readonly body: Uint8Array;
}
/** The codec of `ClinicEntry`: its CBOR, its validity and its JSON. */
export declare const ClinicEntryCodec: Codec<ClinicEntry>;
/** `entry` v1 (Macer.RecordEntry). */
export interface RecordEntry {
    readonly entryId: RecordId;
    readonly kind: string;
    readonly version: number;
    readonly supersedes?: Ref;
    readonly retracts?: Ref;
    readonly row: string;
}
/** The codec of `RecordEntry`: its CBOR, its validity and its JSON. */
export declare const RecordEntryCodec: Codec<RecordEntry>;
/** `group_key_package` v1 (Macer.GroupKeyPackage). */
export interface GroupKeyPackage {
    readonly package: Uint8Array;
    readonly lastResort: boolean;
}
/** The codec of `GroupKeyPackage`: its CBOR, its validity and its JSON. */
export declare const GroupKeyPackageCodec: Codec<GroupKeyPackage>;
/** Macer.GroupLevel. */
export type GroupLevel = {
    readonly $: 'pull';
} | {
    readonly $: 'read';
} | {
    readonly $: 'write';
} | {
    readonly $: 'manage';
};
/** The codec of `GroupLevel`: its CBOR, its validity and its JSON. */
export declare const GroupLevelCodec: Codec<GroupLevel>;
/** Macer.GroupMember. */
export interface GroupMember {
    readonly member: Uint8Array;
    readonly level: GroupLevel;
}
/** The codec of `GroupMember`: its CBOR, its validity and its JSON. */
export declare const GroupMemberCodec: Codec<GroupMember>;
/** Macer.GroupChange. */
export type GroupChange = {
    readonly $: 'create';
    readonly members: readonly GroupMember[];
} | {
    readonly $: 'add';
    readonly member: Uint8Array;
    readonly level: GroupLevel;
} | {
    readonly $: 'remove';
    readonly member: Uint8Array;
} | {
    readonly $: 'promote';
    readonly member: Uint8Array;
    readonly level: GroupLevel;
} | {
    readonly $: 'demote';
    readonly member: Uint8Array;
    readonly level: GroupLevel;
} | {
    readonly $: 'update';
};
/** The codec of `GroupChange`: its CBOR, its validity and its JSON. */
export declare const GroupChangeCodec: Codec<GroupChange>;
/** `group_commit` v1 (Macer.GroupCommit). */
export interface GroupCommit {
    readonly group: Uint8Array;
    readonly rule: Ref;
    readonly epoch: bigint;
    readonly follows: readonly RecordId[];
    readonly change: GroupChange;
    readonly commit: Uint8Array;
}
/** The codec of `GroupCommit`: its CBOR, its validity and its JSON. */
export declare const GroupCommitCodec: Codec<GroupCommit>;
/** `group_welcome` v1 (Macer.GroupWelcome). */
export interface GroupWelcome {
    readonly group: Uint8Array;
    readonly commit: Ref;
    readonly welcome: Uint8Array;
}
/** The codec of `GroupWelcome`: its CBOR, its validity and its JSON. */
export declare const GroupWelcomeCodec: Codec<GroupWelcome>;
/** `group_message` v1 (Macer.GroupMessage). */
export interface GroupMessage {
    readonly group: Uint8Array;
    readonly epoch: bigint;
    readonly body: Uint8Array;
}
/** The codec of `GroupMessage`: its CBOR, its validity and its JSON. */
export declare const GroupMessageCodec: Codec<GroupMessage>;
/** Every concept's codec, by `name@version`. */
export declare const CONCEPTS: Readonly<Record<string, Codec<unknown>>>;
/** Every type's codec, by its wire name (a concept's, or the type's in `snake_case`). */
export declare const TYPES: Readonly<Record<string, Codec<unknown>>>;
