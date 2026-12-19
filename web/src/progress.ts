// Keep only identifiers and positions on this device. Resolve titles and thumbnails
// against the current catalogue so a removed broadcast cannot reappear on Home.
export type Position = { broadcast: string; id: string; seconds: number };

export function positions(viewer: string): Position[] {
  try {
    const rows = JSON.parse(localStorage.getItem(`zaal.resume.${viewer}`) ?? "[]");
    return rows
      .slice(0, 6)
      .filter(
        (row: Position) =>
          typeof row?.broadcast === "string" &&
          typeof row.id === "string" &&
          Number.isSafeInteger(row.seconds) &&
          row.seconds > 0,
      );
  } catch {
    return [];
  }
}

export function savePosition(viewer: string, position?: Position) {
  try {
    const key = `zaal.resume.${viewer}`;
    if (!position) return localStorage.removeItem(key);
    const rows = positions(viewer).filter(
      (row) => row.id !== position.id || row.broadcast !== position.broadcast,
    );
    if (position.seconds > 0) rows.unshift(position);
    localStorage.setItem(key, JSON.stringify(rows.slice(0, 6)));
  } catch {
    // Storage can be disabled or full. Playback must continue.
  }
}
