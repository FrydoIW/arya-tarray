import multer from "multer";
import type { Request, RequestHandler, Response } from "express";
import { HttpError } from "../lib/http.js";

let activeUploads = 0;

export function createMemoryUpload(maxFileSizeMb: number, handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
  const receive = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxFileSizeMb * 1024 * 1024, files: 1, fields: 8, parts: 10, fieldSize: 16 * 1024 }
  }).single("file");

  return async (req, res, next) => {
    if (activeUploads >= 2) {
      res.setHeader("Retry-After", "5");
      next(new HttpError(503, "Upload capacity is busy. Try again in a few seconds."));
      return;
    }
    activeUploads++;
    try {
      await new Promise<void>((resolve, reject) => receive(req, res, error => error ? reject(error) : resolve()));
      if (!res.destroyed) await handler(req, res);
    } finally {
      activeUploads--;
    }
  };
}
