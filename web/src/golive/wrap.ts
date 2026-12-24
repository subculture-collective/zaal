// Breaks a chat message into rows for the picture, where no browser layout does it. No DOM, so it
// runs under `node --test`.

export interface Piece {
  width: number;
}

/** Puts as many pieces in each row as fit in `most`. A wider piece gets a row of its own. */
export function wrap<T extends Piece>(pieces: T[], most: number): T[][] {
  const rows: T[][] = [];
  let left = 0;
  for (const piece of pieces) {
    if (!rows.length || piece.width > left) {
      rows.push([]);
      left = most;
    }
    rows.at(-1)?.push(piece);
    left -= piece.width;
  }
  return rows;
}
