# Changelog

## 0.6.2

- The first release npm accepts from the public repository's workflow itself, with no stored token. No
  change in code.

## 0.6.1

- No change here: the `@cosys` packages are released together.

## 0.6.0

- No change here: the `@cosys` packages are released together.

## 0.5.1

- The npm package has compiled JavaScript, so plain Node.js runs it. The API is the same.

## 0.5.0

- No change here: the `@cosys` packages are released together.

## 0.4.2

- The README lists all the `@cosys` packages. No code changed.

## 0.4.1 (2026-12-27)

- Every export, field and namespace has a doc comment, and curried functions state the type of the
  function they give back. Nothing behaves differently.

## 0.4.0 (2026-12-27): rewritten (breaking)

Versions 0.0.1 and 0.0.2 held services that kept one graph in an observable store, the first of them
for Angular. Version 0.0.4 replaced them with an early copy of `@cosys/func`'s functor, applicative
and monad classes. Those are in `@cosys/func` now, and this package has the graphs.

The graph types come from `@cosys/func` 0.3.0, with these faults corrected:

- `HGraph` and `HyperGraph` kept a list of nodes and a list of edges with no link between them, so an
  edge did not say what it joined. `Graph` and `Hypergraph` edges name their ends, and are refused
  when a node is missing.
- `makeGraphoid` ignored the edges it was asked about and paired nodes to edges by position.
- `CartesianPlaneIndex.t` added times by way of `number`, and lost precision. `Space` adds `bigint`.
- `Groupoid.id()` gave back the value itself, and `inv` took its inverse from the caller. `walks` is a
  groupoid whose identity and inverse keep the laws, and `groupoidLaws` checks them.

RxJS, `tslib` and `@codewithdan/observable-store` are no longer dependencies.
