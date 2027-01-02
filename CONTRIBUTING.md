# Contributing

Thank you for helping. Issues and pull requests are welcome for the packages, the crates, `cosyswork`, the documentation and the proofs.

Report a security problem privately, as [SECURITY.md](SECURITY.md) describes, and never in a public issue.

## Before a large change

Open an issue first for a new feature, a breaking change, or anything that touches a wire format, a stored format or cryptography. A bug fix with a test can go straight to a pull request.

## Where things are

| Folder | What it holds |
| --- | --- |
| `packages/` | The TypeScript source of the `@cosys` packages. Make changes here. |
| `npm/` | The copy published to npm, written from `packages/` by a script. Do not edit it by hand, except each `package.json`. |
| `crates/` | The Rust crates and the native addons. |
| `cosyswork/` | The toolkit: the catalogue, the installer, the skills and the starter app. |
| `proofs/` | The Lean 4 proofs. |

## Check your change

You need Node.js 24. Install what the packages and their tests use, with the command in the step "Install what the packages and their suites need" of [`checks.yml`](.github/workflows/checks.yml). Then:

```sh
npx vitest run packages/peer    # the tests of the package you changed
npx vitest run                  # all of them, with the examples in the skills
node scripts/build-npm.mjs      # write the npm copies again
node scripts/check-readmes.mjs  # every README carries the same package list
```

Commit the npm copies with your change. The same checks run on every pull request, with a few more that need Deno.

For `cosyswork`:

```sh
cd cosyswork
npm test
```

For a crate:

```sh
cargo test --manifest-path crates/prelay/Cargo.toml
```

For the proofs, follow [proofs/README.md](proofs/README.md).

## What a pull request needs

- One subject. Two unrelated fixes are easier to review as two pull requests.
- A test that fails without the change, for a bug fix. Tests go in `packages/<name>/tests/`.
- The package's README and its skill file brought up to date, when behaviour or an interface changes.
- No new dependency without a reason in the description. Several packages have none on purpose.
- No personal or health data, in tests as well. Use invented values.
- A sign-off on each commit.

## Sign your commits off

A sign-off says that you wrote the change or have the right to submit it, under the terms of the [Developer Certificate of Origin](https://developercertificate.org). Git adds it for you:

```sh
git commit -s
```

You keep the copyright in your work, and it is published under Apache-2.0. There is no contributor agreement to sign.

## Work done with an AI assistant

It is welcome under the same rules. Say in the pull request that you used one. You are the author: read every line, run the checks yourself, and be ready to explain the change.

## Review and release

A maintainer reviews the change. [GOVERNANCE.md](GOVERNANCE.md) says which changes need two reviews. Maintainers aim to give a first answer within seven days; please leave a comment if you have waited longer.

Maintainers release from `main` with the workflow in `.github/workflows/publish.yml`, which publishes with provenance. It publishes each package whose version is not on npm or JSR yet, and skips the rest.

Each package has its own version, so a change to one releases that one alone. `@cosys/crypto` and `@cosys/record` are the exception: a release of either gives every package in `npm/` the same new version, because an app must not hold two copies of them. Set the versions in the pull request:

```sh
node scripts/build-npm.mjs --version 1.3.3 --package peer   # @cosys/peer alone
node scripts/build-npm.mjs --version 1.4.0 --package crypto # every package
node scripts/check-readmes.mjs --write                      # the versions in the root README
```

The script prints what it gave a version. It adds a package that would otherwise refuse the new version of one it uses, such as after a new major. `@cosys/inq` is never added this way: it names the exact `@cosys/penlog` it was tested with, so a newer PenLog reaches its users when you release InQ. It stops if a package you release uses another that has changed and is not in the release. Commit your changes to the sources before you run it or together with what it writes, and not after, so that the version is of the sources it names. The packages with native addons keep their versions in their own `deno.json`.

## Conduct

Be considerate, and criticise the work and not the person. Maintainers may edit or remove comments that insult or harass, and may block people who continue. To report a problem privately, write to hello@cosys.work.
