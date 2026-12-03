import type { InputDescriptor, InputDescriptors } from "../types";
import { resolveInputDefault } from "./inputs";
import { z } from "./schema";
import { VARIABLE_NAME_PATTERN } from "./templates";

export const inputIdSchema = z.string().regex(VARIABLE_NAME_PATTERN, "invalid input id");
const inputTypeSchema = z.enum(["string", "number", "boolean", "datetime", "relative-datetime"], "invalid input type")
  .nullish().transform((type) => type ?? "string");

const descriptorSchema = z.strictObject({
  name: z.string("must be non-empty").refine((name) => name.trim().length > 0, "must be non-empty").exactOptional(),
  description: z.string("must be a string").exactOptional(),
  type: inputTypeSchema,
  masked: z.boolean("masked is only valid for string inputs").nullish(),
  format: z.enum(["iso", "timestamp-ms", "timestamp-s"], "invalid format").exactOptional(),
  default: z.unknown().optional(),
}, { error: (issue) => issue.code === "invalid_type" ? "must be an object" : undefined }).transform((descriptor, context) => {
  const { name, description, type, masked, format } = descriptor;
  if ("masked" in descriptor && type !== "string") {
    context.addIssue({ code: "custom", path: ["masked"], message: "masked is only valid for string inputs" });
    return z.NEVER;
  }
  const result: Omit<InputDescriptor, "name"> & { name?: string } = {
    ...(name === undefined ? {} : { name }),
    type,
    masked: masked ?? false,
  };
  if (type === "datetime" || type === "relative-datetime") {
    result.format = format ?? "iso";
  } else if (format !== undefined) {
    context.addIssue({ code: "custom", path: ["format"], message: "format is only valid for datetime and relative-datetime inputs" });
    return z.NEVER;
  }
  if (description !== undefined) result.description = description;
  if ("default" in descriptor) {
    try {
      const value = resolveInputDefault({ type, default: descriptor.default }, Date.now());
      result.default = typeof value === "object" ? value.offsetSeconds : value;
    } catch (error) {
      context.addIssue({ code: "custom", path: ["default"], message: error instanceof Error ? error.message : String(error) });
      return z.NEVER;
    }
  }
  return result;
});

export const inputDescriptorsSchema = z.record(inputIdSchema, descriptorSchema).transform((descriptors): InputDescriptors => {
  const result: InputDescriptors = Object.create(null);
  for (const [id, descriptor] of Object.entries(descriptors)) {
    result[id] = { name: descriptor.name ?? id, ...descriptor };
  }
  return result;
}).optional();
