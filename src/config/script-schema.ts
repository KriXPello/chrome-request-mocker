import { inputIdSchema } from "./input-schema";
import { importMethodsSchema, matcherFields } from "./rule-schema";
import { nonEmptyStringSchema, z } from "./schema";

const inputFields = {
  name: nonEmptyStringSchema,
  description: z.string().optional(),
  type: z.enum(["string", "number", "boolean"]),
  masked: z.boolean(),
  required: z.boolean()
};
export const scriptInputSchema = z.strictObject({
  ...inputFields,
  name: inputFields.name.optional(),
  type: inputFields.type.default("string"),
  masked: inputFields.masked.optional(),
  required: inputFields.required.default(false)
}).superRefine((descriptor, context) => {
  if (descriptor.masked !== undefined && descriptor.type !== "string") {
    context.addIssue({ code: "custom", path: ["masked"], message: "masked is only valid for string inputs" });
  }
});

function scriptRecord<S extends z.ZodType>(valueSchema: S) {
  return z.unknown().transform((record, context): Record<string, z.output<S>> => {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      context.addIssue({ code: "custom", message: "must be an object" });
      return z.NEVER;
    }
    // Zod's ordinary record transform drops "__proto__". Retain all declared input IDs.
    const values: Record<string, z.output<S>> = Object.create(null);
    for (const [id, value] of Object.entries(record)) {
      if (!inputIdSchema.safeParse(id).success) {
        context.addIssue({ code: "custom", path: [id], message: "invalid input id" });
        continue;
      }
      const parsed = valueSchema.safeParse(value);
      if (parsed.success) values[id] = parsed.data;
      else for (const issue of parsed.error.issues) {
        context.addIssue({ code: "custom", path: [id, ...issue.path], message: issue.message });
      }
    }
    return values;
  });
}

const scriptInputsSchema = scriptRecord(z.strictObject(inputFields));
export const scriptValueSchema = z.union([z.string().min(1), z.number(), z.boolean()]);
export const scriptValuesSchema = scriptRecord(scriptValueSchema);
export type ScriptValues = z.output<typeof scriptValuesSchema>;

const apiVersionSchema = z.literal(1, "only script API version 1 is supported");
export const scriptModuleSchema = z.strictObject({
  apiVersion: apiVersionSchema.default(1),
  name: z.string().optional(),
  inputs: scriptRecord(scriptInputSchema).optional()
});

export const scriptVariantSchema = z.strictObject({
  id: nonEmptyStringSchema, name: nonEmptyStringSchema.optional()
});
export const scriptRuleFieldsSchema = scriptVariantSchema.extend({
  pattern: z.string().min(1),
  methods: importMethodsSchema
});
export const handlerIdSchema = z.int().nonnegative();
export const preparedRuleFields = scriptRuleFieldsSchema.extend({
  ...matcherFields,
  methods: z.array(z.string()).optional()
});
const scriptRuleSchema = z.union([
  preparedRuleFields.extend({ handlerId: handlerIdSchema }),
  preparedRuleFields.extend({ variants: z.array(scriptVariantSchema.extend({ handlerId: handlerIdSchema })).nonempty() })
]);
export type ScriptRule = z.output<typeof scriptRuleSchema>;
export type StoredScriptRule = ScriptRule & { enabled: boolean; selectedVariantId?: string };

export const preparedScriptSchema = z.strictObject({
  apiVersion: apiVersionSchema,
  name: z.string().optional(),
  inputs: scriptInputsSchema,
  values: scriptValuesSchema,
  state: z.enum(["waiting", "ready"]),
  rules: z.array(scriptRuleSchema)
});
export type PreparedScript = z.output<typeof preparedScriptSchema>;
