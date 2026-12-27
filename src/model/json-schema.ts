/**
 * Our response schemas in Gemini's form (`type: "OBJECT"`, `nullable`), as the
 * JSON Schema an OpenAI-compatible endpoint takes for `response_format:
 * {type: "json_schema", strict: true}`, and an answer checked against the
 * same schema when the endpoint ignored it (plan cd0de70).
 *
 * Strict mode wants every property required and no others allowed, so a
 * property our schema leaves optional is sent as required and nullable, and
 * `restoreOptional` takes its null back out: the answer reads as Gemini's
 * would, where an optional field the model had nothing for is absent.
 */

type GeminiSchema = {
  type?: string;
  properties?: Record<string, GeminiSchema>;
  required?: readonly string[];
  items?: GeminiSchema;
  enum?: readonly (string | number)[];
  nullable?: boolean;
  description?: string;
};

export type JsonSchema = Record<string, unknown>;

const TYPES: Record<string, string> = { OBJECT: "object", ARRAY: "array", STRING: "string", INTEGER: "integer", NUMBER: "number", BOOLEAN: "boolean" };

const typeOf = (schema: GeminiSchema): string => {
  const type = TYPES[(schema.type ?? "").toUpperCase()];
  if (!type) throw new Error(`a schema type this endpoint cannot be told: ${schema.type ?? "none"}`);
  return type;
};

/** The JSON Schema of a Gemini-form schema, strict: every property required, none other allowed. */
export function toJsonSchema(given: object, nullable = false): JsonSchema {
  const schema = given as GeminiSchema;
  const type = typeOf(schema);
  const orNull = nullable || schema.nullable === true;
  // A nullable enum as a choice of the enum or null: Anthropic's endpoint refuses an enum whose values do not all
  // match each type of a ["string", "null"] (plan 7d5c903's probe), and OpenAI's strict mode takes this form too.
  if (orNull && schema.enum) {
    return { ...(schema.description ? { description: schema.description } : {}), anyOf: [{ type, enum: [...schema.enum] }, { type: "null" }] };
  }
  const out: JsonSchema = { type: orNull ? [type, "null"] : type };
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = [...schema.enum];
  if (type === "array" && schema.items) out.items = toJsonSchema(schema.items);
  if (type === "object") {
    const required = new Set(schema.required ?? []);
    const properties = Object.entries(schema.properties ?? {});
    out.properties = Object.fromEntries(properties.map(([name, child]) => [name, toJsonSchema(child, !required.has(name))]));
    out.required = properties.map(([name]) => name);
    out.additionalProperties = false;
  }
  return out;
}

/** The answer with each null the strict schema allowed for an optional, non-nullable property taken out. */
export function restoreOptional(given: object, value: unknown): unknown {
  const schema = given as GeminiSchema;
  const type = TYPES[(schema.type ?? "").toUpperCase()];
  if (type === "array" && schema.items && Array.isArray(value)) return value.map((item) => restoreOptional(schema.items!, item));
  if (type !== "object" || !value || typeof value !== "object" || Array.isArray(value)) return value;
  const required = new Set(schema.required ?? []);
  const out: Record<string, unknown> = {};
  for (const [name, child] of Object.entries(value as Record<string, unknown>)) {
    const property = schema.properties?.[name];
    if (child === null && property && !required.has(name) && property.nullable !== true) continue;
    out[name] = property ? restoreOptional(property, child) : child;
  }
  return out;
}

/**
 * Where an answer misses its schema, "times.when: not one of …", at most `max`;
 * none when it fits. A property the schema does not name is let pass, as
 * Gemini's own answers are.
 */
export function schemaMisses(given: object, value: unknown, path = "", max = 5): string[] {
  const misses: string[] = [];
  const walk = (schema: GeminiSchema, at: unknown, where: string) => {
    if (misses.length >= max) return;
    const name = where || "the answer";
    if (at === null || at === undefined) {
      if (schema.nullable !== true) misses.push(`${name}: missing`);
      return;
    }
    const type = typeOf(schema);
    const fits =
      type === "object" ? typeof at === "object" && !Array.isArray(at)
      : type === "array" ? Array.isArray(at)
      : type === "integer" ? Number.isInteger(at)
      : typeof at === type;
    if (!fits) {
      misses.push(`${name}: not ${type === "integer" || type === "array" || type === "object" ? `an ${type}` : `a ${type}`}`);
      return;
    }
    if (schema.enum && !schema.enum.includes(at as string | number)) {
      misses.push(`${name}: not one of ${schema.enum.join(", ")}`);
      return;
    }
    if (type === "array" && schema.items) (at as unknown[]).forEach((item, i) => walk(schema.items!, item, `${where}[${i}]`));
    if (type === "object") {
      const record = at as Record<string, unknown>;
      for (const required of schema.required ?? []) {
        if (!(required in record) && schema.properties?.[required]?.nullable !== true) misses.push(`${where ? `${where}.` : ""}${required}: missing`);
      }
      for (const [key, child] of Object.entries(schema.properties ?? {})) {
        if (key in record) walk(child, record[key], where ? `${where}.${key}` : key);
      }
    }
  };
  walk(given as GeminiSchema, value, path);
  return misses.slice(0, max);
}
