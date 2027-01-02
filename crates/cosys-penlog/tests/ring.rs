//! Devices that each have a key of their own, and one that is lost. `ring.test.ts` does the same.

use std::cell::{Cell, RefCell};
use std::collections::BTreeSet;
use std::sync::Arc;

use cosys_penlog::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const RECOVERY: u8 = 1;
const PHONE: u8 = 2;
const DESKTOP: u8 = 3;
const TABLET: u8 = 4;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn unhex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap()).collect()
}
fn signer(n: u8) -> MemorySigner {
    MemorySigner::from_secret([n; 32])
}
fn key(n: u8) -> String {
    hex(&signer(n).author())
}

struct Family(Arc<Groups>);
impl Door for Family {
    fn may_write(&self, r: &Record) -> Verdict {
        self.0.may_write(r)
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

struct One {
    secret: [u8; 32],
    log: Log,
    groups: Arc<Groups>,
    group: RefCell<String>,
    reached: RefCell<Option<Reached>>,
    stamp: Cell<i64>,
}
impl One {
    fn new(n: u8, group: &str) -> One {
        let only = group.to_owned();
        let groups = Arc::new(Groups::new(move |id, _| only.is_empty() || only == id));
        let log = Log::open(Parts {
            engine: Box::<MemoryEngine>::default(),
            vault: Box::<MemoryVault>::default(),
            door: Box::new(Family(groups.clone())),
            signer: Some(Box::new(signer(n))),
            interest: None,
        })
        .unwrap();
        One { secret: [n; 32], log, groups, group: RefCell::new(group.into()), reached: RefCell::default(), stamp: Cell::new(0) }
    }
    fn mailbox<'k>(&self, keeper: &'k dyn Keeper) -> Mailbox<'k> {
        let (groups, group) = (self.groups.clone(), self.group.borrow().clone());
        Mailbox::of_device(keeper, Device::new(self.secret, move || devices_of(&groups, &group, None)))
    }
    fn heads(&self) -> Vec<String> {
        self.groups.now(&self.group.borrow()).map(|now| now.heads.into_iter().collect()).unwrap_or_default()
    }
    fn save(&self, what: &str) -> Result<Vec<String>, LogError> {
        self.stamp.set(self.stamp.get() + 1);
        let refs = self.heads().into_iter().map(|target| Relation { role: EPOCH.into(), target }).collect();
        self.log.append(&[Draft { concept: "note@1".into(), stamp: self.stamp.get(), entity: what.into(), refs, body: json!({ "what": what }) }])
    }
    fn sync(&self, keeper: &dyn Keeper) -> Synced {
        let done = self.log.sync(&self.mailbox(keeper), self.reached.borrow().as_ref()).unwrap();
        // As an app keeps it.
        let kept = Reached::from_json(&done.reached.to_json()).unwrap();
        assert_eq!(kept, done.reached);
        *self.reached.borrow_mut() = Some(kept);
        done
    }
    fn read(&self) -> Vec<String> {
        let mut out: Vec<String> = self.log.scan(&Scan { concepts: Some(vec!["note@1".into()]), ..Scan::default() }).unwrap().into_iter().map(|r| r.record.entity).collect();
        out.sort();
        out
    }
}

/// A change that the recovery key signs, left where `on` syncs.
fn change(recovery: &One, on: &One, refs: &[(&str, u8)]) -> String {
    let knows = recovery.heads().into_iter().map(|target| Relation { role: KNOWS.into(), target });
    let refs = knows.chain(refs.iter().map(|(role, n)| Relation { role: (*role).into(), target: key(*n) })).collect();
    let ids = recovery.log.append(&[Draft { concept: MEMBERSHIP.into(), stamp: 0, entity: "group".into(), refs, body: json!({}) }]).unwrap();
    on.log.pull(&recovery.log.served(), None).unwrap();
    ids[0].clone()
}
fn family() -> (MemoryKeeper, One, One, One, String) {
    let (recovery, phone) = (One::new(RECOVERY, ""), One::new(PHONE, ""));
    let group = change(&recovery, &phone, &[(ADDS, PHONE), (ADDS, DESKTOP)]);
    for d in [&recovery, &phone] {
        group.clone_into(&mut d.group.borrow_mut());
    }
    let desktop = One::new(DESKTOP, &group);
    (MemoryKeeper::default(), recovery, phone, desktop, group)
}
fn hand_overs(keeper: &MemoryKeeper) -> usize {
    keeper.list().unwrap().iter().filter(|name| name.starts_with("r-")).count()
}

#[test]
fn its_key_goes_to_each_device_that_belongs_and_to_no_other() {
    let (keeper, _, phone, desktop, group) = family();
    let stranger = One::new(TABLET, &group);
    assert!(phone.mailbox(&keeper).claim().unwrap());
    phone.save("one").unwrap();
    assert_eq!(phone.sync(&keeper).standing, Standing::In);
    assert_eq!(desktop.sync(&keeper).standing, Standing::In);
    assert_eq!(desktop.read(), ["one"]);
    desktop.save("two").unwrap();
    desktop.sync(&keeper);
    phone.sync(&keeper);
    assert_eq!(phone.read(), ["one", "two"]);
    assert_eq!(hand_overs(&keeper), 1);

    let said = stranger.sync(&keeper);
    assert_eq!((said.standing, said.sent, said.keys, said.pulled.refused.len()), (Standing::Waits, 0, 0, 0));
    assert!(!stranger.mailbox(&keeper).claim().unwrap());
}

#[test]
fn a_device_reads_all_that_is_there_once_it_is_added() {
    let (keeper, recovery, phone, desktop, group) = family();
    let tablet = One::new(TABLET, &group);
    phone.save("one").unwrap();
    phone.sync(&keeper);
    tablet.sync(&keeper);
    change(&recovery, &desktop, &[(ADDS, TABLET)]);
    desktop.sync(&keeper);
    assert_eq!(tablet.sync(&keeper).standing, Standing::In);
    assert_eq!(tablet.read(), ["one"]);
    tablet.save("two").unwrap();
    tablet.sync(&keeper);
    phone.sync(&keeper);
    assert_eq!(phone.read(), ["one", "two"]);
    for d in [&phone, &desktop, &tablet] {
        d.sync(&keeper);
    }
    assert_eq!(hand_overs(&keeper), 2);
}

#[test]
fn a_lost_device_reads_nothing_newer_and_leaves_nothing() {
    let (keeper, recovery, phone, desktop, group) = family();
    phone.save("before").unwrap();
    phone.sync(&keeper);
    desktop.sync(&keeper);
    change(&recovery, &desktop, &[(REMOVES, PHONE)]);
    desktop.save("after").unwrap();
    desktop.sync(&keeper);

    let said = phone.sync(&keeper);
    assert_eq!(phone.read(), ["before"]);
    assert!(!said.pulled.refused.is_empty());

    let tablet = One::new(TABLET, &group);
    change(&recovery, &desktop, &[(ADDS, TABLET)]);
    desktop.sync(&keeper);
    tablet.sync(&keeper);
    assert_eq!(tablet.read(), ["after", "before"]);

    phone.log.pull(&recovery.log.served(), None).unwrap();
    let said = phone.sync(&keeper);
    assert_eq!((said.standing, said.sent), (Standing::Out, 0));
}

#[test]
fn what_two_devices_sealed_under_two_new_keys_at_once_is_read() {
    let (keeper, recovery, phone, desktop, group) = family();
    let apart = MemoryKeeper::default();
    phone.save("one").unwrap();
    desktop.log.pull(&recovery.log.served(), None).unwrap();
    desktop.save("two").unwrap();
    phone.sync(&keeper);
    desktop.sync(&apart);
    for name in apart.list().unwrap() {
        keeper.put(&name, &apart.get(&name).unwrap().unwrap()).unwrap();
    }
    assert_eq!(hand_overs(&keeper), 2);
    phone.sync(&keeper);
    assert_eq!(phone.read(), ["one", "two"]);
    let tablet = One::new(TABLET, &group);
    change(&recovery, &phone, &[(ADDS, TABLET)]);
    phone.sync(&keeper);
    tablet.sync(&keeper);
    assert_eq!(tablet.read(), ["one", "two"]);
    assert_eq!(hand_overs(&keeper), 3);
}

#[test]
fn nothing_is_sealed_with_a_key_from_someone_who_does_not_belong() {
    let (keeper, _, phone, desktop, _) = family();
    let to: Vec<String> = BTreeSet::from([key(PHONE), key(DESKTOP)]).into_iter().collect();
    let planted = write_hand_over(&[9; 32], &to, &["00".repeat(32)], &[7; 64]).unwrap();
    keeper.put(&format!("r-{}", hex(&Sha256::digest(&planted))), &planted).unwrap();
    phone.save("one").unwrap();
    phone.sync(&keeper);
    desktop.sync(&keeper);
    assert_eq!(desktop.read(), ["one"]);
    let thief = One::new(9, "");
    let spied = Mailbox::new(&keeper, &Key::from_bytes([0; 32]));
    assert_eq!(thief.log.sync(&spied, None).unwrap().pulled.taken, 0);
}

#[test]
fn a_hand_over_is_written_as_the_other_implementation_does() {
    let all: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/ring.json")).unwrap();
    for x in all.as_array().unwrap() {
        let list = |of: &str| -> Vec<String> { x[of].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_owned()).collect() };
        let secret: [u8; 32] = unhex(x["secret"].as_str().unwrap()).try_into().unwrap();
        let once: [u8; 64] = unhex(x["once"].as_str().unwrap()).try_into().unwrap();
        let (to, keys) = (list("to"), list("keys"));
        let bytes = write_hand_over(&secret, &to, &keys, &once).unwrap();
        assert_eq!(hex(&bytes), x["bytes"].as_str().unwrap());
        let by = hex(&MemorySigner::from_secret(secret).author());
        for n in [RECOVERY, PHONE, DESKTOP, TABLET] {
            let said = to.contains(&key(n)).then(|| HandOver { by: by.clone(), to: to.clone(), keys: keys.clone() });
            assert_eq!(read_hand_over(&[n; 32], &bytes), said);
        }
        for cut in 0..bytes.len() {
            assert_eq!(read_hand_over(&secret, &bytes[..cut]), None);
        }
    }
}
