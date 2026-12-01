import { z } from "./schema";
import { isValidHttpText } from "./http";
import { inputDescriptorsSchema } from "./input-schema";
import { baseResponseSchema, baseRuleSchema, createRuleSchema } from "./rule-schema";
import { VARIABLE_NAME_PATTERN } from "./templates";
import type { MockResponse } from "../types";

const nonEmptyString = z
  .string()
  .refine((value) => Boolean(value.trim()), "must be a non-empty string");

const httpToken = z
  .string()
  .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, "must be a valid HTTP token");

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
      .record(nonEmptyString, conditionValueSchema)
      .refine((value) => Object.keys(value).length > 0, "must be a non-empty object")
  )
  .nonempty();

const responseFieldsSchema = baseResponseSchema
  .extend({
    status: baseResponseSchema.shape.status.default(200),
    statusText: httpText.default(""),
    headers: z.record(httpToken, httpText).optional()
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
    id: nonEmptyString,
    name: nonEmptyString.optional()
  })
  .transform(normalizeResponse);

const ruleFieldsSchema = baseRuleSchema.extend({
  id: nonEmptyString,
  pattern: z.string().min(1),
  methods: z
    .array(httpToken)
    .nonempty()
    .transform((values) => [...new Set(values.map((value) => value.toUpperCase()))])
    .optional(),
  delay: baseRuleSchema.shape.delay.default(0),
  queryMap: z
    .record(
      nonEmptyString,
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
  id: nonEmptyString,
  name: z.string().optional(),
  inputs: inputDescriptorsSchema,
  rules: z.array(ruleSchema)
});
