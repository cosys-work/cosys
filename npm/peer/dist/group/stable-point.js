export function stablePoint(members, self, ownClock, heard) {
    const active = members.filter((member) => member.retiredAt === null && member.deviceId !== self);
    const never = active.filter((member) => !heard.has(member.deviceId));
    if (never.length > 0)
        return { point: null, waitingFor: never.map((member) => ({ deviceId: member.deviceId, lastHeardAt: null })) };
    let point = ownClock;
    for (const member of active)
        point = Math.min(point, heard.get(member.deviceId).clock);
    const waitingFor = active.filter((member) => heard.get(member.deviceId).clock === point).map((member) => ({ deviceId: member.deviceId, lastHeardAt: heard.get(member.deviceId).at }));
    return { point, waitingFor };
}
/** How far behind this computer's clock the stable point is, or null while it waits for a first word. */
export function stableAge(stable, ownClock) {
    return stable.point === null ? null : Math.max(0, ownClock - stable.point);
}
