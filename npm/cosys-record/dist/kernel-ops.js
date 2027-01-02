/**
 * Each registered kind as a use of one kernel operation (ADR-41 §4; `docs/design/seven-rings.md`,
 * "One kernel signature across apps"). This is the adapter from the apps' kinds to `KERNEL` in
 * `@cosys/meta`: a natural transformation that sends every kind to exactly one operation, so a
 * kind's seal rule is read from the signature. Nothing merges yet; the map makes the table a test.
 *
 * Plain strings, so the substrate takes no dependency on `@cosys/meta`; `test/kernel` checks that
 * every registered kind is here, once, and that every operation named is one of `KERNEL`'s.
 *
 * A correction (`supersedesId`) is `strike_out` whatever its kind, and is read off the row, not
 * the kind.
 *
 * @module
 */
/** The kernel operation each registered kind is a use of, by kind. */
export const KIND_OPERATIONS = {
    // The substrate's own acts.
    grant: 'consent',
    revoke: 'consent',
    tombstone: 'destroy',
    erasure_request: 'destroy',
    erasure_receipt: 'destroy',
    erasure_held: 'emit',
    assert: 'emit',
    // Her adoption of a release consents to it; a later one replaces it (ADR-21 §7, PLAN M62-3).
    adopt: 'consent',
    // Her answer to a kept record a clinic hands her phone takes it or leaves it, as a grant does (PLAN M68-2).
    handover_answer: 'consent',
    // Bridges: rows a bridge writes as it relays.
    'bridge:ack': 'emit',
    'bridge:import': 'emit',
    'bridge:message': 'emit',
    'bridge:receipt': 'emit',
    // Derived rows are views emitted as records.
    'derived:aggregate': 'report',
    'derived:finding': 'report',
    'derived:model': 'report',
    'derived:simulation': 'report',
    // Forms: an answer adds; a signature consents to what it signs.
    'form:answer': 'emit',
    'form:signature': 'consent',
    // Payments.
    'pay:open': 'pay',
    'pay:request': 'pay',
    'pay:status': 'pay',
    // The patient's own health rows and the views she shares.
    activity: 'emit',
    blood_pressure: 'emit',
    document: 'emit',
    glucose: 'emit',
    holder_receipt: 'destroy',
    insulin: 'emit',
    joint_symptom: 'emit',
    lab_result: 'emit',
    meal: 'emit',
    medication: 'emit',
    note: 'emit',
    supply: 'emit',
    symptom: 'emit',
    weight: 'emit',
    'view:glucose_alert': 'notify',
    'view:glucose_band': 'report',
    'view:medication_taken': 'report',
    'view:plan': 'report',
    // Posts.
    'cohort:key': 'emit',
    'public:follows': 'emit',
    'public:outward': 'emit',
    'public:post': 'publish',
    'public:profile': 'emit',
    'public:reaction': 'emit',
    'public:reshare': 'emit',
    'public:view': 'report',
    'public:vote': 'vote',
    // The clinic's signed rows.
    checklist_response: 'emit',
    message: 'emit',
    order: 'emit',
    'clinic:ack': 'emit',
    'clinic:admission': 'emit',
    'clinic:appointment': 'book',
    'clinic:checklist': 'emit',
    'clinic:clinical_photo': 'emit',
    'clinic:cosign': 'cosign',
    'clinic:credit_note': 'pay',
    'clinic:dental_chart': 'emit',
    'clinic:dental_image': 'emit',
    'clinic:diagnosis': 'emit',
    'clinic:discharge_summary': 'emit',
    'clinic:dispensing': 'emit',
    'clinic:dispute': 'approve',
    'clinic:education': 'emit',
    // A visit, the encounter it holds, her enrolment, a problem on her list and a request for a test add to her record.
    'clinic:encounter': 'emit',
    'clinic:enrolment': 'emit',
    'clinic:form': 'emit',
    'clinic:injection_map': 'emit',
    'clinic:invoice': 'pay',
    // A record the clinic keeps and hands her phone, and takes back, adds to her record (PLAN M68-2).
    'clinic:kept_record': 'emit',
    'clinic:lab_result': 'emit',
    'clinic:measurement': 'emit',
    'clinic:message': 'emit',
    // An operation's note and a move between wards add to her record (PLAN M87-8).
    'clinic:operation_note': 'emit',
    'clinic:order_status': 'emit',
    'clinic:payment': 'pay',
    'clinic:perio_chart': 'emit',
    'clinic:plan_override': 'emit',
    'clinic:prescription': 'prescribe',
    'clinic:problem': 'emit',
    'clinic:programme': 'emit',
    'clinic:register_entry': 'register',
    // The appeal body's reopen of a decision is a decision too, once every member has signed (ADR-39 §5).
    'clinic:reopen': 'approve',
    'clinic:resolution': 'approve',
    'clinic:seal': 'seal',
    'clinic:service_request': 'emit',
    'clinic:checkpoint': 'emit',
    'clinic:slots': 'book',
    'clinic:transfer': 'emit',
    'clinic:treatment_plan': 'emit',
    'clinic:veto': 'approve',
    'clinic:visit': 'emit',
};
/** The kernel operation a kind uses, or `undefined` for a kind the map does not name. */
export const operationOf = (kind) => KIND_OPERATIONS[kind];
