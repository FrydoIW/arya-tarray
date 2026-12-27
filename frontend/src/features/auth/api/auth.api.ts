import { apiFetch } from "@/lib/api";
import type { User } from "../types";

export type LoginPayload = {
  email: string;
  password: string;
  remember: boolean;
};

export type LoginResponse = {
  user: User;
};

export function login(payload: LoginPayload): Promise<LoginResponse> {
  return apiFetch<LoginResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify(payload)
  }, { publicRequest: true });
}

export function getCurrentUser(signal?: AbortSignal): Promise<User> {
  return apiFetch<User>("/auth/me", { signal }, { sessionProbe: true });
}

export function logout() {
  return apiFetch<{ ok: true }>("/auth/logout", { method: "POST" }, { publicRequest: true });
}
