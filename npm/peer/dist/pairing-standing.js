export function pairingStanding(input) {
    if (input.endedHere)
        return 'ended';
    return input.listedThere === true ? 'stands' : 'waiting';
}
