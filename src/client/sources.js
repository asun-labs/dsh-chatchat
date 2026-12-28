import { sealAgentSessions } from '../core/client/sources.js'
export * from '../core/client/sources.js'

// Match the workspace browser's row visibility without changing session ownership or routing.
export function officeSessionRows(list, roster, teamIds, archivedIds, filter = 'default') {
  const archived = new Set(archivedIds)
  let current = Object.values(list.byId).find(row => row.retainedBy?.mainView > 0)
  const seen = new Set()
  while (current && (current.origin === 'side' || current.origin === 'subagent') && !seen.has(current.id)) {
    seen.add(current.id)
    current = list.byId[current.parentId]
  }
  const rows = []
  for (const row of sealAgentSessions(list, roster, teamIds)) {
    if (row.origin === 'side' || (row.blank && row.id !== current?.id)) continue
    const isArchived = archived.has(row.id)
    if (filter !== 'show' && isArchived !== (filter === 'only')) continue
    const item = {
      id: row.id, title: row.blank ? '' : (row.displayTitle ?? row.title ?? ''),
      at: row.updatedAt ?? row.createdAt ?? 0, archived: isArchived,
    }
    if (row.blank) rows.unshift(item)
    else rows.push(item)
  }
  return rows
}
