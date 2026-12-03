import { isValidHttpText } from "./http";
import { httpStatusSchema, httpTokenSchema } from "./rule-schema";
import { z } from "./schema";

// z.record omits "__proto__"; these are dictionaries of data with arbitrary names.
function dictionary<S extends z.ZodType>(valueSchema: S) {
  return z.unknown().transform((value, context): Record<string, z.output<S>> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      context.addIssue({ code: "custom", message: "Expected a dictionary" });
      return z.NEVER;
    }
    const fields: Record<string, z.output<S>> = Object.create(null);
    for (const [key, entry] of Object.entries(value)) {
      const parsed = valueSchema.safeParse(entry);
      if (!parsed.success) {
        context.addIssue({ code: "custom", path: [key], message: "Invalid dictionary value" });
        continue;
      }
      fields[key] = parsed.data;
    }
    return fields;
  });
}

const headersSchema = dictionary(z.string().refine(isValidHttpText)).refine((headers) =>
  Object.keys(headers).every((name) => name === name.toLowerCase() && httpTokenSchema.safeParse(name).success)
);

// Chrome 125 extension messaging uses JSON. The tag is internal; QuickJS receives a Uint8Array.
// Validate without copying the full array at every messaging boundary.
const binaryBodySchema = z.strictObject({
  bytes: z.custom<number[]>((value) => {
    if (!Array.isArray(value)) return false;
    for (const byte of value) {
      if (typeof byte !== "number" || !Number.isInteger(byte) || byte < 0 || byte > 255) return false;
    }
    return true;
  }, "Expected an array of bytes")
});

export const scriptRequestSchema = z.strictObject({
  method: httpTokenSchema,
  url: z.url(),
  headers: headersSchema,
  body: z.union([z.string(), binaryBodySchema]).nullable()
});
export type ScriptRequest = z.output<typeof scriptRequestSchema>;

export const scriptArgumentsSchema = z.strictObject({
  request: scriptRequestSchema,
  params: dictionary(z.string()),
  query: dictionary(z.array(z.string()).nonempty())
});
export type ScriptArguments = z.output<typeof scriptArgumentsSchema>;

export const scriptResponseSchema = z.strictObject({
  status: httpStatusSchema,
  headers: headersSchema,
  body: z.string().nullable() // null on the wire means no body, not the JSON text "null".
});
export type ScriptResponse = z.output<typeof scriptResponseSchema>;

export const scriptOutcomeSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), response: scriptResponseSchema }),
  z.strictObject({ ok: z.literal(false), error: z.string() })
]);
export type ScriptOutcome = z.output<typeof scriptOutcomeSchema>;

export function queryValues(url: string): Record<string, string[]> {
  const query: Record<string, string[]> = Object.create(null);
  for (const [name, value] of new URL(url).searchParams) {
    (query[name] ??= []).push(value);
  }
  return query;
}
