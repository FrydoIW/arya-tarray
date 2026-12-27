import { z } from "zod";

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(1024),
  remember: z.boolean().default(false)
});

export type LoginInput = z.infer<typeof loginSchema>;
