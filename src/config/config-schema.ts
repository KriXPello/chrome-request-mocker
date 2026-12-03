import { nonEmptyStringSchema, z } from "./schema";
import { isValidHttpText } from "./http";
import { inputDescriptorsSchema } from "./input-schema";
import { baseResponseSchema, baseRuleSchema, createRuleSchema, httpTokenSchema, importMethodsSchema } from "./rule-schema";
import { VARIABLE_NAME_PATTERN } from "./templates";
import type { MockResponse } from "../types";

const httpText = z.string().refine(isValidHttpText, "must be valid HTTP text");

const conditionPatternSchema = z.string().refine(
  (value) => {
    for (let index = 0; index < value.length; index += 1) {
      if (value[index] !== "\\") continue;
      const next = value[++index];
      if (!next || !"*?+\\".includes(next)) return false;
    }
    return true;
  },
  "wildcard contains an invalid escape"
);

const conditionValueSchema = z
  .union([
    conditionPatternSchema,
    z.array(conditionPatternSchema).nonempty()
  ])
  .transform((value) => typeof value === "string" ? [value] : value);

const conditionsSchema = z
  .array(
    z
      .record(nonEmptyStringSchema, conditionValueSchema)
      .refine((value) => Object.keys(value).length > 0, "must be a non-empty object")
  )
  .nonempty();

const responseFieldsSchema = baseResponseSchema
  .extend({
    status: baseResponseSchema.shape.status.default(200),
    statusText: httpText.default(""),
    headers: z.record(httpTokenSchema, httpText).optional()
  })
  .refine(
    (response) => ![204, 205, 304].includes(response.status) || response.body === null,
    { path: ["body"], error: "body must be null for status 204, 205 or 304" }
  );

function normalizeResponse<T extends { headers?: Record<string, string> }>(
  response: T
): T & Pick<MockResponse, "headers"> {
  const headers: Record<string, string> = Object.create(null);
  headers["Content-Type"] = "application/json";
  for (const [name, value] of Object.entries(response.headers ?? {})) {
    const previous = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
    if (previous) delete headers[previous];
    headers[name] = value;
  }
  return { ...response, headers };
}

const responseSchema = responseFieldsSchema.transform(normalizeResponse);

const responseVariantSchema = responseFieldsSchema
  .safeExtend({
    id: nonEmptyStringSchema,
    name: nonEmptyStringSchema.optional()
  })
  .transform(normalizeResponse);

const ruleFieldsSchema = baseRuleSchema.extend({
  id: nonEmptyStringSchema,
  pattern: z.string().min(1),
  methods: importMethodsSchema,
  delay: baseRuleSchema.shape.delay.default(0),
  queryMap: z
    .record(
      nonEmptyStringSchema,
      z.string().regex(VARIABLE_NAME_PATTERN, "invalid variable name")
    )
    .optional()
});

const ruleSchema = createRuleSchema(ruleFieldsSchema, {
  response: responseSchema,
  responseVariant: responseVariantSchema,
  conditions: conditionsSchema
});

export const configSchema = z.object({
  name: z.string().optional(),
  inputs: inputDescriptorsSchema,
  rules: z.array(ruleSchema)
});
