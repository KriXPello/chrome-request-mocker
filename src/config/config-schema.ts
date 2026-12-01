import { z } from "./schema";
import { isValidHttpText } from "./http";
import { inputDescriptorsSchema } from "./input-schema";
import { VARIABLE_NAME_PATTERN } from "./templates";
import type { MockResponse, NonEmptyArray, ResponseVariant, Route } from "../types";

const nonEmptyString = z.string().refine((value) => Boolean(value.trim()), "must be a non-empty string");
const httpToken = z.string().regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, "must be a valid HTTP token");
const httpText = z.string().refine(isValidHttpText, "must be valid HTTP text");

const delaySchema = z.union([
  z.number().nonnegative(),
  z.object({ min: z.number().nonnegative(), max: z.number().nonnegative() })
    .refine(({ min, max }) => min <= max, "min must be <= max")
]);

const conditionPatternSchema = z.string().refine((value) => {
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== "\\") continue;
    const next = value[++index];
    if (!next || !"*?+\\".includes(next)) return false;
  }
  return true;
}, "wildcard contains an invalid escape");
const conditionValueSchema = z.union([conditionPatternSchema, z.array(conditionPatternSchema).nonempty()])
  .transform((value) => typeof value === "string" ? [value] : value);
const conditionsSchema = z.array(
  z.record(nonEmptyString, conditionValueSchema)
    .refine((value) => Object.keys(value).length > 0, "must be a non-empty object")
).nonempty();

const responseFieldsSchema = z.object({
  body: z.json({ error: (issue) => issue.input === undefined ? "body is required" : undefined }),
  status: z.number().int().min(200).max(599).default(200),
  statusText: httpText.default(""),
  headers: z.record(httpToken, httpText).optional(),
  delay: delaySchema.optional()
}).refine((response) => ![204, 205, 304].includes(response.status) || response.body === null,
  { path: ["body"], error: "body must be null for status 204, 205 or 304" });

function normalizeResponse<T extends { headers?: Record<string, string> }>(response: T): T & Pick<MockResponse, "headers"> {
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
const responseVariantSchema = responseFieldsSchema.safeExtend({
  id: nonEmptyString,
  name: nonEmptyString.optional()
}).transform(normalizeResponse);
const responsesSchema = z.array(responseVariantSchema)
  .refine((responses): responses is NonEmptyArray<ResponseVariant> => responses.length > 0, "responses must be a non-empty array");

const routeSchema = z.object({
  responseId: z.string(),
  query: conditionsSchema.optional(),
  params: conditionsSchema.optional()
});

const routesSchema = z.array(routeSchema)
  .refine((routes): routes is NonEmptyArray<Route> => routes.length > 0, "routes must be a non-empty array");

const ruleFieldsSchema = z.object({
  id: nonEmptyString,
  name: z.string().optional(),
  pattern: z.string().min(1),
  methods: z.array(httpToken).nonempty()
    .transform((values) => [...new Set(values.map((value) => value.toUpperCase()))]).optional(),
  delay: delaySchema.default(0),
  queryMap: z.record(nonEmptyString, z.string().regex(VARIABLE_NAME_PATTERN, "invalid variable name")).optional(),
});

const ruleSchema = z.union([
  ruleFieldsSchema.extend({
    query: conditionsSchema.optional(),
    response: responseSchema,
    responses: z.never("response and responses cannot be combined").optional(),
    routes: z.never("routes requires responses").optional()
  }),
  ruleFieldsSchema.extend({
    query: z.never("query and routes cannot be used together").optional(),
    response: z.never("response and responses cannot be combined").optional(),
    responses: responsesSchema,
    routes: routesSchema
  }),
  ruleFieldsSchema.extend({
    query: conditionsSchema.optional(),
    response: z.never("response and responses cannot be combined").optional(),
    responses: responsesSchema,
    routes: z.never("routes cannot be combined with rule-level query").optional()
  })
]);

export const configSchema = z.object({
  id: nonEmptyString,
  name: z.string().optional(),
  inputs: inputDescriptorsSchema,
  rules: z.array(ruleSchema)
});
