import { loadToolSnapshot } from './config';
import type { ToolSnapshot } from './types';

export async function loadServerSnapshot(file: string, serverName: string): Promise<ToolSnapshot> {
  const snapshot = await loadToolSnapshot(file);
  // Legacy arrays have no server identity.
  if (snapshot.serverName !== 'unknown' && snapshot.serverName !== serverName) {
    throw new Error(`Tool snapshot is for "${snapshot.serverName}", not "${serverName}"`);
  }
  return snapshot;
}
