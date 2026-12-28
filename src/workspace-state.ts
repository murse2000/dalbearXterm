import { workspaceSchema, type Api, type Workspace } from './model';

export class WorkspaceTabs extends Map<string, string[]> {
  removeTab(id: string) {
    for (const [key, tabs] of this) {
      const index = tabs.indexOf(id);
      if (index < 0) continue;
      tabs.splice(index, 1);
      if (!tabs.length) this.delete(key);
    }
  }
}

export function encodeResume(workspace: Workspace, protectedValues: (string | undefined)[]) {
  const tabs = workspace.tabs.map((profile, i) => {
    if (profile.kind !== 'local' || !profile.environment) return profile;
    const protectedEnvironment = protectedValues[i];
    if (!protectedEnvironment) throw new Error('환경 변수 보호 실패');
    return { ...profile, environment: undefined, protectedEnvironment };
  });
  return JSON.stringify({ ...workspace, tabs });
}

export async function decodeResume(saved: string, api: Pick<Api, 'openEnvironment'>) {
  const raw = JSON.parse(saved);
  if (Array.isArray(raw?.tabs) && raw.tabs.length <= 50) {
    for (const tab of raw.tabs) {
      if (tab?.kind === 'local' && typeof tab.protectedEnvironment === 'string')
        tab.environment = await api.openEnvironment(tab.protectedEnvironment);
    }
  }
  return workspaceSchema.parse(raw);
}

// Preserve the original array response for small lists. An explicit offset
// always requests the paged response, including the final empty page.
export function listPage<T>(items: T[], offset?: number) {
  if (offset === undefined && JSON.stringify(items).length <= 16000) return items;
  const start = offset ?? 0;
  const entries: T[] = [];
  let size = 128;
  for (const item of items.slice(start, start + 100)) {
    size += JSON.stringify(item).length + 1;
    if (size > 16000) break;
    entries.push(item);
  }
  const nextOffset = start + entries.length;
  return { total: items.length, entries, nextOffset, more: nextOffset < items.length };
}
