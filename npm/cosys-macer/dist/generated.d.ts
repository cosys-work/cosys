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
} | {
    readonly $: 'least';
} | {
    readonly $: 'any';
} | {
    readonly $: 'every';
} | {
    readonly $: 'ranked';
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
} | {
    readonly $: 'least';
} | {
    readonly $: 'any';
} | {
    readonly $: 'every';
} | {
    readonly $: 'ranked';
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
/** Macer.Marked. */
export type Marked = {
    readonly $: 'plain';
} | {
    readonly $: 'agentic';
} | {
    readonly $: 'plainAgentic';
};
/** The codec of `Marked`: its CBOR, its validity and its JSON. */
export declare const MarkedCodec: Codec<Marked>;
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
    readonly marks?: Marked;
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
/** Macer.CalendarDate. */
export interface CalendarDate {
    readonly year: number;
    readonly month: number;
    readonly day: number;
}
/** The codec of `CalendarDate`: its CBOR, its validity and its JSON. */
export declare const CalendarDateCodec: Codec<CalendarDate>;
/** Macer.ClockTime. */
export interface ClockTime {
    readonly hour: number;
    readonly minute: number;
}
/** The codec of `ClockTime`: its CBOR, its validity and its JSON. */
export declare const ClockTimeCodec: Codec<ClockTime>;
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
/** Macer.PayAccept. */
export interface PayAccept {
    readonly account: RailAddress;
    readonly rails: readonly string[];
}
/** The codec of `PayAccept`: its CBOR, its validity and its JSON. */
export declare const PayAcceptCodec: Codec<PayAccept>;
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
