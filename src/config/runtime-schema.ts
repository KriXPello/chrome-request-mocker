import { z } from "./schema";
import { baseResponseSchema, baseRuleSchema, createRuleSchema, matcherFields } from "./rule-schema";
import type { RuntimeConfig } from "../types";
import { scriptRefSchema } from "./file-schema";
import { handlerIdSchema, preparedRuleFields, scriptVariantSchema } from "./script-schema";

// Snapshots are already normalized; validate their transport shape without applying import defaults.
const conditionsSchema = z.array(
  z.record(z.string(), z.array(z.string()))
);

const responseSchema = baseResponseSchema.extend({
  id: z.string().optional(),
  name: z.string().optional(),
  body: baseResponseSchema.shape.body
    .refine(
      (value) => {
        try {
          JSON.stringify(value);
          return true;
        } catch {
          return false;
        }
      },
      "body must be JSON-serializable"
    )
});

const responseVariantSchema = responseSchema.extend({ id: z.string() });

const valueTemplateSchema = z.object({
  path: z.array(
    z.union([
      z.string(),
      z.int().nonnegative()
    ])
  ).nonempty(),
  parts: z.array(
    z.union([
      z.object({ id: z.string() }),
      z.object({ literal: z.string() })
    ])
  ),
  query: z.boolean(),
  header: z.boolean(),
  exactTyped: z.boolean()
});

const ruleAddressFields = {
  configId: z.string(),
  ruleId: z.string()
};
const ruleFieldsSchema = baseRuleSchema.extend({
  ...matcherFields, ...ruleAddressFields,
  kind: z.literal("json"),
  valueTemplates: z.array(valueTemplateSchema).optional(),
  responseFormatVersion: z.int().nonnegative()
});

const runtimeRuleSchema = createRuleSchema(ruleFieldsSchema, {
  response: responseSchema,
  responseVariant: responseVariantSchema,
  conditions: conditionsSchema
});

const runtimeScriptRuleSchema = preparedRuleFields.extend({
  ...ruleAddressFields,
  kind: z.literal("script"),
  ref: scriptRefSchema,
  handlerId: handlerIdSchema,
  variant: scriptVariantSchema.optional()
});
export type RuntimeScriptRule = z.output<typeof runtimeScriptRuleSchema>;

export const runtimeConfigSchema = z.object({
  rules: z.array(z.union([runtimeRuleSchema, runtimeScriptRuleSchema])),
  logging: z.object({
    mode: z.enum(["off", "short", "detailed"]),
    includeResponse: z.boolean()
  })
}) satisfies z.ZodType<RuntimeConfig>;
