# Changelog

A version here is the release of this package that carries the change. Up to 1.3.2 every `@cosys`
package was released at one version. Since then each has its own, and a release of `@cosys/crypto` or
`@cosys/record` gives them all the same one.

## 1.4.0

- **`Archetype` and `PlainArchetype` gain `least`, `any`, `every` and `ranked`**, the joins of `@cosys/meta` 1.4.0, after
  the cases there were, so what was encoded before keeps its bytes. Versions before this one refuse a concept that has one.

## 1.2.0

- **`ConceptRecord` gains `marks`**: `plain` for records that are signed and not encrypted, `agentic` for records whose
  text a model reads or wrote, or `plainAgentic` for both. It is absent when nothing is marked, which means encrypted, so
  a record without it keeps its bytes. Versions before this one refuse a record that has it.

## 1.0.0: breaking

- **Only the general records are here.** The health records left the package: their types, their codecs
  and their entries in `CONCEPTS` and `TYPES`. Versions up to 0.7.0 keep them.
- **`@cosys/macer/runtime`** exports the building blocks the generated codecs use, for a package that
  generates records of its own.
- **`Archetype` gains `versioned` and `product`, and `Metatype` gains `allOf`**, after the cases there were,
  so what was encoded before keeps its bytes. A product's parts are a list, each with its path.
- **`ConceptRecord` gains `kinds`**, the metatypes and archetypes that users declare. A record without them
  keeps its bytes.

## 0.3.0 (2026-12-26): breaking, while 0.x

- **`SealTerms`' witness is a set with a count**: `{ $: 'witness', need, witnesses }` in place of
  `{ $: 'witness', witness }`. A seal rule appoints several witnesses and needs `need` of them, so a
  `witnessed_time` rule can name timestamp authorities, and no one of several decides alone. The
  validator asks the witnesses to be a set and `need` to run from one to their number. `seal_rule`'s
  encoding changes with it; no row of it exists before the test release.
