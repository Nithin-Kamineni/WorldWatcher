/** Flat colours of the battle ground materials (their textures' means), for the New map schematic. */
const GROUND_FLAT: Record<string, string> = {
  grass: '#6f8f4e',
  'dry-grass': '#a59a5e',
  dirt: '#7a6247',
  mud: '#5d4a36',
  sand: '#d1bb8a',
  rock: '#7d7a73',
  cobble: '#8a847a',
  snow: '#e9eef0',
  ice: '#bcd6e0',
  'forest-floor': '#4d5a35',
  swamp: '#4b5a3c',
  lava: '#8a3418',
  flagstone: '#77706a',
  planks: '#8a5a32',
  water: '#3f6f8f',
};
export const groundFlat = (m: string | null) => (m ? (GROUND_FLAT[m] ?? '#6b6256') : '#24211d');
