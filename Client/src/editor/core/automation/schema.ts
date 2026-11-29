/** The JSON-schema subset the automation bridge's commands declare their arguments in, and a
 * validator for exactly that subset (Plan/04 §2.3: `GET /automation/schema` serves these, so an
 * AI client reads the same schema the bridge enforces).
 *
 * Supported keywords: type (one or a list), enum, properties, required, additionalProperties
 * (false or a schema), items, minimum, maximum, minLength, maxLength, minItems, maxItems,
 * description, default. Nothing else - a keyword this validator doesn't know would be a lie
 * in the published schema, so `assertSupported` rejects it at registration time. Pure. */

export type JsonType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';

export interface JsonSchema {
  type?: JsonType | JsonType[];
  description?: string;
  enum?: ReadonlyArray<string | number | boolean | null>;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  default?: unknown;
}

const KNOWN = new Set([
  'type',
  'description',
  'enum',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'default',
]);

/** Throws when a schema uses a keyword the validator would silently ignore. */
export function assertSupported(schema: JsonSchema, at = '$'): void {
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`Unsupported schema keyword "${k}" at ${at}`);
  if (schema.properties) for (const [k, s] of Object.entries(schema.properties)) assertSupported(s, `${at}.${k}`);
  if (schema.items) assertSupported(schema.items, `${at}[]`);
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') assertSupported(schema.additionalProperties, `${at}.*`);
}

function typeOf(v: unknown): JsonType {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v as JsonType;
}

function typeMatches(want: JsonType, got: JsonType): boolean {
  return want === got || (want === 'number' && got === 'integer');
}

/** Every violation, as "path: message". Empty = valid. */
export function validate(schema: JsonSchema, value: unknown, at = '$'): string[] {
  const errors: string[] = [];
  if (value === undefined) return errors;
  const got = typeOf(value);
  if (typeof value === 'number' && !Number.isFinite(value)) return [`${at}: must be a finite number`];
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(t, got))) return [`${at}: expected ${types.join(' or ')}, got ${got}`];
  }
  if (schema.enum && !schema.enum.includes(value as string)) errors.push(`${at}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}`);
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: must be <= ${schema.maximum}`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: must be at least ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${at}: must be at most ${schema.maxLength} characters`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: needs at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${at}: allows at most ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items!, v, `${at}[${i}]`)));
  }
  if (got === 'object') {
    const obj = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (obj[k] === undefined) errors.push(`${at}.${k}: is required`);
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) errors.push(...validate(props[k], v, `${at}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${at}.${k}: is not a known argument`);
      else if (typeof schema.additionalProperties === 'object') errors.push(...validate(schema.additionalProperties, v, `${at}.${k}`));
    }
  }
  return errors;
}

// ------------------------------------------------------------------------------ shorthands
// Command definitions read better with these than with raw literals.

export const S = {
  str: (description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: 'string', ...(description ? { description } : {}), ...extra }),
  num: (description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: 'number', ...(description ? { description } : {}), ...extra }),
  int: (description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: 'integer', ...(description ? { description } : {}), ...extra }),
  bool: (description?: string): JsonSchema => ({ type: 'boolean', ...(description ? { description } : {}) }),
  oneOf: (values: ReadonlyArray<string>, description?: string): JsonSchema => ({ type: 'string', enum: values, ...(description ? { description } : {}) }),
  arr: (items: JsonSchema, description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: 'array', items, ...(description ? { description } : {}), ...extra }),
  /** A closed object: unknown keys are errors (typos must not be silently ignored). */
  obj: (properties: Record<string, JsonSchema>, required: string[] = [], description?: string): JsonSchema => ({
    type: 'object',
    properties,
    required,
    additionalProperties: false,
    ...(description ? { description } : {}),
  }),
  /** Any JSON value. */
  any: (description?: string): JsonSchema => (description ? { description } : {}),
};
