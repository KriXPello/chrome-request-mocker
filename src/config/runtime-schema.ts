import { z } from "./schema";
import { baseResponseSchema, baseRuleSchema, createRuleSchema } from "./rule-schema";
import type { RuntimeConfig } from "../types";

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

const ruleFieldsSchema = baseRuleSchema.extend({
  matcherSource: z.string(),
  patternParams: z.array(z.string()),
  valueTemplates: z.array(valueTemplateSchema).optional(),
  responseFormatVersion: z.int().nonnegative(),
  configId: z.string(),
  ruleId: z.string()
});

const runtimeRuleSchema = createRuleSchema(ruleFieldsSchema, {
  response: responseSchema,
  responseVariant: responseVariantSchema,
  conditions: conditionsSchema
});

export const runtimeConfigSchema = z.object({
  rules: z.array(runtimeRuleSchema),
  logging: z.object({
    mode: z.enum(["off", "short", "detailed"]),
    includeResponse: z.boolean()
  })
}) satisfies z.ZodType<RuntimeConfig>;
