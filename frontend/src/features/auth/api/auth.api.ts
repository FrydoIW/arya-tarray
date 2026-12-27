import { apiFetch } from "@/lib/api";
import type { User } from "../types";

export type LoginPayload = {
  email: string;
  password: string;
};

export type LoginResponse = {
  token: string;
  user: User;
};

export function login(payload: LoginPayload): Promise<LoginResponse> {
  return apiFetch<LoginResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify(payload)
  }, { publicRequest: true });
}

export function getCurrentUser(signal?: AbortSignal): Promise<User> {
  return apiFetch<User>("/auth/me", { signal });
}
