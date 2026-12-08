import { z } from "zod";
const sourcePath = z
  .string()
  .regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.-]+)*$/)
  .refine(
    (value) => !value.split("/").some((part) => part === "." || part === ".."),
  );
export const backendDeclaration = z
  .object({
    contractVersion: z.literal(1),
    entry: sourcePath,
    migrations: sourcePath,
  })
  .strict();
export type BackendDeclaration = z.infer<typeof backendDeclaration>;
export const starterBackend: BackendDeclaration = {
  contractVersion: 1,
  entry: "server/backend.ts",
  migrations: "migrations",
};
