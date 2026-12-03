import { z } from "./schema";
import type { Conditions, MockResponse, NonEmptyArray, ResponseVariant, Route } from "../types";

export const httpTokenSchema = z.string().regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, "must be a valid HTTP token");
export const importMethodsSchema = z.array(httpTokenSchema).nonempty()
  .transform((methods) => [...new Set(methods.map((method) => method.toUpperCase()))]).optional();
export const matcherFields = { matcherSource: z.string(), patternParams: z.array(z.string()) };
export const httpStatusSchema = z.number().int().min(200).max(599);

const delaySchema = z.union([
  z.number().nonnegative(),
  z
    .object({
      min: z.number().nonnegative(),
      max: z.number().nonnegative()
    })
    .refine(({ min, max }) => min <= max, "min must be <= max")
]);

export const baseResponseSchema = z.object({
  body: z.json({
    error: (issue) => issue.input === undefined ? "body is required" : undefined
  }),
  status: httpStatusSchema,
  statusText: z.string(),
  headers: z.record(z.string(), z.string()),
  delay: delaySchema.optional()
});

export const baseRuleSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  pattern: z.string(),
  methods: z.array(z.string()).optional(),
  delay: delaySchema,
  queryMap: z.record(z.string(), z.string()).optional()
});

export function createRuleSchema<Fields extends z.ZodRawShape>(
  fields: z.ZodObject<Fields>,
  schemas: {
    response: z.ZodType<MockResponse>;
    responseVariant: z.ZodType<ResponseVariant>;
    conditions: z.ZodType<Conditions>;
  }
) {
  const responsesSchema = z
    .array(schemas.responseVariant)
    .refine(
      (responses): responses is NonEmptyArray<ResponseVariant> => responses.length > 0,
      "responses must be a non-empty array"
    );

  const routeSchema = z.object({
    responseId: z.string(),
    query: schemas.conditions.optional(),
    params: schemas.conditions.optional()
  });

  const routesSchema = z
    .array(routeSchema)
    .refine(
      (routes): routes is NonEmptyArray<Route> => routes.length > 0,
      "routes must be a non-empty array"
    );

  return z.union([
    fields.extend({
      query: schemas.conditions.optional(),
      response: schemas.response,
      responses: z.never("response and responses cannot be combined").optional(),
      routes: z.never("routes requires responses").optional()
    }),
    fields.extend({
      query: z.never("query and routes cannot be used together").optional(),
      response: z.never("response and responses cannot be combined").optional(),
      responses: responsesSchema,
      routes: routesSchema
    }),
    fields.extend({
      query: schemas.conditions.optional(),
      response: z.never("response and responses cannot be combined").optional(),
      responses: responsesSchema,
      routes: z.never("routes cannot be combined with rule-level query").optional()
    })
  ]);
}
