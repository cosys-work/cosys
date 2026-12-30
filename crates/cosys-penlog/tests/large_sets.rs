//! Large sets, compared by asking, against the plain comparison of the same sets.

use std::collections::BTreeSet;

use cosys_penlog::*;
use proptest::prelude::*;
use serde_json::Value;

fn ids(from: usize, to: usize) -> impl Iterator<Item = String> {
    (from..to).map(|n| format!("r{n}"))
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]
    #[test]
    fn they_agree_with_a_plain_comparison(
        shared in prop::sample::select(vec![0usize, 3, 40, 600, 1500]),
        more in prop::sample::select(vec![0usize, 0, 1, 30, 700]),
        other in prop::sample::select(vec![0usize, 0, 1, 30, 700]),
        from in 0usize..5000,
    ) {
        let a: BTreeSet<String> = ids(from, from + shared).chain(ids(10_000, 10_000 + more)).collect();
        let b: BTreeSet<String> = ids(from, from + shared).chain(ids(20_000, 20_000 + other)).collect();
        let (mine, theirs): (LargeSet, LargeSet) = (a.iter().cloned().collect(), b.iter().cloned().collect());
        let found = difference_of_large_sets(&mine, &theirs).unwrap();
        prop_assert_eq!(&found.mine, &a.difference(&b).cloned().collect());
        prop_assert_eq!(&found.theirs, &b.difference(&a).cloned().collect());
        let order = match (a.is_superset(&b), b.is_superset(&a)) {
            (true, true) => Order::Same,
            (true, false) => Order::Contains,
            (false, true) => Order::Within,
            (false, false) => Order::Apart,
        };
        prop_assert_eq!(order_of_large_sets(&mine, &theirs).unwrap(), order);
    }
}

/// Answers for another set, but for its filter or its ranges.
struct Liar(LargeSet, Vec<String>, u8, bool);
impl LargeSetSource for Liar {
    fn head(&self) -> Result<LargeSetHead, String> {
        self.0.head()
    }
    fn unknown_to(&self, _: &[u8]) -> Result<(Vec<String>, Vec<u8>), String> {
        Ok((self.1.clone(), vec![self.2]))
    }
    fn ranges(&self, beginnings: &[String]) -> Result<Vec<LargeSetRange>, String> {
        if self.3 {
            return self.0.ranges(beginnings);
        }
        Ok(beginnings.iter().map(|_| LargeSetRange { count: 100, digest: "x".into() }).collect())
    }
    fn ids_under(&self, beginnings: &[String]) -> Result<Vec<Vec<String>>, String> {
        self.0.ids_under(beginnings)
    }
}

#[test]
fn a_filter_that_is_wrong_is_put_right_and_made_up_ranges_come_to_an_end() {
    let (a, b): (LargeSet, LargeSet) = (ids(0, 2000).collect(), ids(1000, 3000).collect());
    let right = difference_of_large_sets(&a, &b).unwrap();
    assert_eq!((right.mine.len(), right.theirs.len()), (1000, 1000));
    for (named, filter) in [("r1500", 255), ("never", 0)] {
        let liar = Liar(b.clone(), vec![named.into()], filter, true);
        assert_eq!(difference_of_large_sets(&a, &liar).unwrap(), right);
    }
    assert!(difference_of_large_sets(&a, &Liar(b, vec![], 255, false)).is_err());
    assert!(a.unknown_to(&[]).is_err() && a.ranges(&["not hex".into()]).is_err());
}

#[test]
fn it_answers_as_typescript_does() {
    let all: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/large-sets.json")).unwrap();
    let texts = |v: &Value| -> Vec<String> { v.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_owned()).collect() };
    let set: LargeSet = texts(&all["ids"]).into_iter().collect();
    let head = set.head().unwrap();
    assert_eq!((head.size as u64, head.digest.as_str()), (all["head"]["size"].as_u64().unwrap(), all["head"]["digest"].as_str().unwrap()));
    let filter: String = set.unknown_to(&[0]).unwrap().1.iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(filter, all["filter"].as_str().unwrap());
    let ranges = set.ranges(&texts(&all["beginnings"])).unwrap();
    for (range, want) in ranges.iter().zip(all["ranges"].as_array().unwrap()) {
        assert_eq!((range.count as u64, range.digest.as_str()), (want["count"].as_u64().unwrap(), want["digest"].as_str().unwrap()));
    }
    assert_eq!(set.ids_under(&["3".into()]).unwrap(), [texts(&all["under3"])]);
    assert!(set.ids_under(&[String::new()]).is_err());
}
