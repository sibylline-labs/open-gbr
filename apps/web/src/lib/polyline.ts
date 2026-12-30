/** A list of places as short text: each is the step from the one before, in hundred-thousandths of a degree. */

/** Longitude, then latitude, as GeoJSON has it. */
export type Position = readonly [lon: number, lat: number];

const SCALE = 100_000;
const FIRST_CHARACTER = 63;

export function encodeLine(line: readonly Position[]): string {
  let text = "";
  let [lastLon, lastLat] = [0, 0];
  const write = (step: number): void => {
    let rest = step < 0 ? ~(step << 1) : step << 1;
    for (; rest >= 32; rest >>>= 5) text += String.fromCharCode((32 | (rest & 31)) + FIRST_CHARACTER);
    text += String.fromCharCode(rest + FIRST_CHARACTER);
  };
  for (const [lon, lat] of line) {
    const [nextLon, nextLat] = [Math.round(lon * SCALE), Math.round(lat * SCALE)];
    write(nextLon - lastLon);
    write(nextLat - lastLat);
    [lastLon, lastLat] = [nextLon, nextLat];
  }
  return text;
}

export function decodeLine(text: string): Position[] {
  const line: Position[] = [];
  let at = 0;
  let [lon, lat] = [0, 0];
  const read = (): number => {
    let value = 0;
    for (let shift = 0; ; shift += 5) {
      const bits = text.charCodeAt(at++) - FIRST_CHARACTER;
      value |= (bits & 31) << shift;
      if (bits < 32) return value & 1 ? ~(value >> 1) : value >> 1;
    }
  };
  while (at < text.length) {
    lon += read();
    lat += read();
    line.push([lon / SCALE, lat / SCALE]);
  }
  return line;
}
