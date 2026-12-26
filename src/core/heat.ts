/** 0 means no color; 1 to 4 are the heat levels, coolest first. */
export function heatLevel(count: number, thresholds: readonly number[]): number {
  return Math.min(4, thresholds.filter((threshold) => count >= threshold).length);
}

/** VS Code rejects badges longer than two characters. */
export function badgeText(count: number): string {
  return count < 100 ? String(count) : '!!';
}

export function describeCounts(direct: number, all: number): string {
  if (direct === 0) return 'Not imported by any file';
  const files = direct === 1 ? '1 file' : `${direct} files`;
  return all > direct ? `Imported by ${files}, ${all} counting indirect imports` : `Imported by ${files}`;
}
