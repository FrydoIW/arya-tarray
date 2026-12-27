"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getDefaultNavigationPath } from "@/config/navigation";
import { isAbortError, removeLegacySession } from "@/lib/api";
import { ScreenLoader } from "@/components/layout/ScreenLoader";
import { getCurrentUser } from "../api/auth.api";

export function LandingRedirect() {
  const router = useRouter();

  useEffect(() => {
    removeLegacySession();
    const controller = new AbortController();
    getCurrentUser(controller.signal)
      .then((user) => {
        if (!controller.signal.aborted) router.replace(getDefaultNavigationPath(user.menuCodes ?? []));
      })
      .catch((error) => {
        if (!isAbortError(error) && !controller.signal.aborted) router.replace("/login");
      });
    return () => controller.abort();
  }, [router]);

  return <ScreenLoader />;
}
