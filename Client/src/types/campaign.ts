export interface Campaign {
  id: string;
  worldId: string;
  name: string;
  /** URL spelling (R8) - see routes/paths.ts. Undefined until the server has sent it. */
  slug?: string;
  imageSrc: string;
  description: string;
  ruleset: string;
  createdAt: number;
  updatedAt: number;
}
