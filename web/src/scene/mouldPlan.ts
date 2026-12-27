// Where each mould stands, and where it ends up once ORDER BY has slid the ingots along.
export function mouldSlots(shown: number) {
  // Two rows beyond six, so that each value and name has room.
  const perRow = shown > 6 ? Math.ceil(shown / 2) : Math.max(1, shown);
  const spacing = Math.min(3.2, 19 / perRow);
  return {
    perRow,
    spacing,
    width: Math.min(2, spacing * 0.7),
    at: (slot: number) => ({ x: (((slot % perRow) - (perRow - 1) / 2) * spacing), z: Math.floor(slot / perRow) * 2.6 - (shown > 6 ? 0.8 : 0) }),
  };
}
