import { z } from "zod";

z.config({ jitless: true });

export { z };

export const nonEmptyStringSchema = z.string()
  .refine((value) => Boolean(value.trim()), "must be a non-empty string");

function specificIssue(issue: z.core.$ZodIssue, prefix: PropertyKey[] = []): { path: PropertyKey[]; message: string } {
  const path = [...prefix, ...issue.path];
  const nested = issue.code === "invalid_union" && issue.message === "Invalid input"
    ? [...issue.errors].sort((left, right) => left.length - right.length).flat()
    : issue.code === "invalid_key" || issue.code === "invalid_element" ? issue.issues : [];
  if (nested.length === 0) return { path, message: issue.message };
  return nested.map((item) => specificIssue(item, path))
    .reduce((best, item) => item.path.length > best.path.length ? item : best);
}

export function parseSchema<T extends z.ZodType>(schema: T, value: unknown, prefix: string): z.output<T> {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issue = specificIssue(error.issues[0]);
      const path = z.core.toDotPath(issue.path);
      throw new Error(`${prefix}${path ? `: ${path}` : ""}: ${issue.message}`, { cause: error });
    }
    throw new Error(`${prefix}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
