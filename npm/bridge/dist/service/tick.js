/**
 * A bridge run as a service: {@link tick} does one whole scheduled run, and {@link offer} issues a
 * pairing code.
 * @module
 */
import { answerErasures } from '../erasure.js';
import { runOnce } from '../loop.js';
import { createOutbox } from '../outbox.js';
import { collectInbound, offerPairing } from '../pairing.js';
import { bridgeKeyOf } from './network.js';
/**
 * Runs a bridge once: collect, answer erasures, run the loop, publish, in the order
 * {@link TickOptions} gives.
 */
export async function tick(options) {
    const now = options.now ?? Date.now;
    const { identity, network, state } = options;
    const outbox = createOutbox({
        identity,
        instance: options.instance,
        addressOf: (patient) => network.addressOf(patient),
        depositTo: (patient) => network.depositTo(patient),
        now: () => new Date(now()),
    });
    const rows = [];
    const pairing = { paired: 0, unpaired: 0, refused: 0 };
    let unreadable = 0;
    const settles = [];
    for (const mailbox of network.inbound(await state.heardFrom())) {
        const collected = await collectInbound({ identity, mailbox, state, now: now() });
        settles.push(collected.settle);
        rows.push(...collected.rows);
        unreadable += collected.unreadable;
        pairing.paired += collected.pairing.paired;
        pairing.unpaired += collected.pairing.unpaired;
        pairing.refused += collected.pairing.refused;
    }
    const erasures = await answerErasures({
        rows,
        identity,
        state,
        outbox,
        foreignKeeps: options.foreignKeeps,
        backupWindowDays: options.backupWindowDays,
        now: () => new Date(now()),
    });
    for (const settle of settles)
        await settle();
    const loop = await runOnce({
        inbox: options.inbox,
        codec: options.codec,
        outbox,
        state,
        ...(options.deferForDays === undefined ? {} : { deferForDays: options.deferForDays }),
        now,
    });
    await network.publish(await state.patients(), await state.openOffers(now()));
    return { pairing, unreadable, erasures, loop };
}
/**
 * A one-time pairing code for one foreign subject, to print on that subject's report (PLAN
 * M19-3). The code is returned once, to the operator's tooling, and kept only as its digest; the
 * record is published at once, so the code opens the intake before the next run.
 */
export async function offer(options) {
    const now = (options.now ?? Date.now)();
    const code = await offerPairing({
        bridgeKey: bridgeKeyOf(options.identity),
        subject: options.subject,
        state: options.state,
        expiresAt: now + options.days * 86_400_000,
    });
    await options.network.publish(await options.state.patients(), await options.state.openOffers(now));
    return code;
}
