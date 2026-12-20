import { createFileRoute } from "@tanstack/react-router";

export const Route =
  createFileRoute("/api/test-no-db")({
    server: {
      handlers: {
        GET: () =>
          Response.json({
            ok: true,
            message: "No database",
          }),
      },
    },
  });