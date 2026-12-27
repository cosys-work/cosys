/**
 * Every row addressed to `me` or to one of `cohorts`, each once, newest first by id, with its
 * author. A row the index holds no author for is left out. Whether each row is still current is
 * not decided here (see `IncidenceIndex`).
 */
export async function feedOf(index, me, cohorts = []) {
    const ids = new Set();
    for (const unit of [me, ...cohorts]) {
        for (const { entryId } of await index.naming(unit, ['audience']))
            ids.add(entryId);
    }
    const items = [];
    for (const entryId of ids) {
        const author = (await index.incidencesOf(entryId)).find((ref) => ref.role === 'author');
        if (author !== undefined)
            items.push({ entryId, author: author.to });
    }
    return items.sort((a, b) => (a.entryId < b.entryId ? 1 : a.entryId > b.entryId ? -1 : 0));
}
