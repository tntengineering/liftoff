export type JsonSchema = {
  type?: "object" | "array" | "string" | "number" | "integer" | "boolean" | "null";
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: readonly (string | number | boolean | null)[];
  anyOf?: readonly JsonSchema[];
  minLength?: number;
  minimum?: number;
  maximum?: number;
  description?: string;
};

/**
 * Lightweight, zero-dependency JSON Schema validator tailored for OpenAI / Anthropic
 * Structured Output schemas (`additionalProperties: false`, `required`, `enum`, `anyOf`, etc.).
 */
export function validateJsonSchema(
  value: unknown,
  schema: JsonSchema,
  path = "$",
): string[] {
  const errors: string[] = [];

  if (schema.anyOf && schema.anyOf.length > 0) {
    const matched = schema.anyOf.some((sub) => validateJsonSchema(value, sub, path).length === 0);
    if (!matched) {
      errors.push(`${path}: value did not match any allowed schema in anyOf`);
    }
    return errors;
  }

  if (schema.enum) {
    if (!schema.enum.some((allowed) => Object.is(allowed, value))) {
      errors.push(
        `${path}: expected one of ${JSON.stringify(schema.enum)}, received ${JSON.stringify(value)}`,
      );
      return errors;
    }
  }

  if (!schema.type) {
    return errors;
  }

  switch (schema.type) {
    case "null": {
      if (value !== null) {
        errors.push(`${path}: expected null, received ${typeof value}`);
      }
      break;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        errors.push(`${path}: expected boolean, received ${typeof value}`);
      }
      break;
    }
    case "string": {
      if (typeof value !== "string") {
        errors.push(`${path}: expected string, received ${typeof value}`);
      } else if (schema.minLength !== undefined && value.length < schema.minLength) {
        errors.push(`${path}: string length ${value.length} is below minLength ${schema.minLength}`);
      }
      break;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push(`${path}: expected ${schema.type}, received ${typeof value}`);
      } else {
        if (schema.type === "integer" && !Number.isInteger(value)) {
          errors.push(`${path}: expected integer, received ${value}`);
        }
        if (schema.minimum !== undefined && value < schema.minimum) {
          errors.push(`${path}: ${value} is less than minimum ${schema.minimum}`);
        }
        if (schema.maximum !== undefined && value > schema.maximum) {
          errors.push(`${path}: ${value} exceeds maximum ${schema.maximum}`);
        }
      }
      break;
    }
    case "array": {
      if (!Array.isArray(value)) {
        errors.push(`${path}: expected array, received ${typeof value}`);
      } else if (schema.items) {
        for (let i = 0; i < value.length; i++) {
          errors.push(...validateJsonSchema(value[i], schema.items, `${path}[${i}]`));
        }
      }
      break;
    }
    case "object": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        errors.push(`${path}: expected object, received ${value === null ? "null" : typeof value}`);
        break;
      }
      const obj = value as Record<string, unknown>;
      for (const reqKey of schema.required ?? []) {
        if (!(reqKey in obj) || obj[reqKey] === undefined) {
          errors.push(`${path}: missing required property "${reqKey}"`);
        }
      }
      const props = schema.properties ?? {};
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(obj)) {
          if (!(key in props)) {
            errors.push(`${path}: unexpected additional property "${key}"`);
          }
        }
      }
      for (const [key, propSchema] of Object.entries(props)) {
        if (key in obj && obj[key] !== undefined) {
          errors.push(...validateJsonSchema(obj[key], propSchema, `${path}.${key}`));
        }
      }
      break;
    }
  }

  return errors;
}
