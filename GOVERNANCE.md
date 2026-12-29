# Governance

This file says who decides what in `cosys-work/cosys`: the `@cosys` packages, `cosyswork`, the Rust crates and the proofs. It is a first version, meant to change as more organizations join.

The project covers code, protocol specifications and tests. Apps and networks built on the packages, including nep.work relays and the CoSys health apps, are run by their own operators and are outside it.

## Roles

**Contributors** are people who open issues, send pull requests, write documentation or answer questions.

**Maintainers** review and merge changes to the packages they are named for, and answer security reports about them. `MAINTAINERS.md` lists each one with their packages and the organization they work for.

A contributor can become a maintainer after a few merged changes to a package. An existing maintainer proposes them in an issue, and they are added if no maintainer objects within seven days. A maintainer who has been inactive for six months is asked whether they want to stay, and steps down if they do not answer in a month. They can come back the same way.

**Core maintainers** are the organizations that look after the project as a whole. CoSys Work Pvt Ltd is the first, and others may join. `MAINTAINERS.md` lists them and the people who act for each.

**The council** settles what maintainers cannot, and decides the matters listed below.

## The council

The council has three seats for now: two for core maintainer organizations, one each, and one for a person independent of them. A person who acts for more than one organization has one vote. While the independent seat is empty, the council decides only what cannot wait, and says so in the decision.

When two organizations unrelated to the core maintainers have maintainers here, the council grows to five seats. Each core maintainer keeps one, and the maintainers elect the other three each year. No group of related organizations may hold more than two of the five. Organizations are related when one owns the other or when they share a founder or a director. If a change of job breaks the limit, the group has 30 days to give up a seat.

## How decisions are made

Most changes need one approving review from a maintainer other than the author. These need two approvals and seven days open for comment:

- a change to a wire format, a stored format or a cryptographic routine;
- a breaking change to a public interface;
- a new package, or the retirement of one.

An approval counts once per person, whichever organizations they act for. When a package has a single maintainer, a maintainer of another package reviews in their place. While the whole project has a single maintainer, they may merge their own changes once the checks pass, and the changes listed above still stay open for seven days.

The council decides, by a majority of its filled seats:

- disputes that a pull request or an issue has not settled;
- which packages the `cosyswork` catalogue lists;
- the budget and any payment, until the foundation described below has a board;
- changes to this file.

A change of licence needs every council seat filled and in favour, and the agreement of the copyright holders it affects.

Decisions are recorded in a public issue with their reasons. Security reports and personal matters are the exceptions; the council publishes what it can once they are closed.

## Conflicts of interest

Anyone with a personal or business interest in a decision says so and does not vote on it. Nobody approves a payment to themselves. A payment to an organization that a council member works for or owns needs the approval of the independent seat.

## Money

The project holds no money today. The CoSys Foundation, a nonprofit, is to be registered in Nepal to hold its money and contracts. The foundation's members choose its board, and the board decides the budget and payments from then on. The council keeps the technical decisions. Income and spending will be public. Dues, donations and sponsorships buy no say in technical decisions.

## Copyright, licence and name

The code is under Apache-2.0. Contributors keep the copyright in their work. The CoSys name belongs to CoSys Work Pvt Ltd. The licence of the code gives no right to the name, and forks should use their own.
