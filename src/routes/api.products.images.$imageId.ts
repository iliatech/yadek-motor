import { createFileRoute } from "@tanstack/react-router";
import { eq } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { db } from "../db";
import { productImages } from "../db/schema";

/*
 * =========================================================
 * Route
 * =========================================================
 */

export const Route = createFileRoute(
  "/api/products/images/$imageId",
)({
  server: {
    handlers: {
      GET: async ({ params }) => {
        /*
         * =================================================
         * Validate Image ID
         * =================================================
         */

        const imageIdParam = params.imageId;

        if (!/^\d+$/.test(imageIdParam)) {
          return new Response(
            "Invalid image ID",
            {
              status: 400,
            },
          );
        }

        const imageId = Number(imageIdParam);

        if (
          !Number.isSafeInteger(imageId) ||
          imageId <= 0
        ) {
          return new Response(
            "Invalid image ID",
            {
              status: 400,
            },
          );
        }

        try {
          /*
           * ===============================================
           * Find Image in Database
           * ===============================================
           */

          const image = db
            .select({
              id: productImages.id,
              productId: productImages.productId,
              image: productImages.image,
            })
            .from(productImages)
            .where(
              eq(productImages.id, imageId),
            )
            .limit(1)
            .get();

          if (!image) {
            return new Response(
              "Image not found",
              {
                status: 404,
                headers: {
                  "Cache-Control": "no-store",
                },
              },
            );
          }

          /*
           * ===============================================
           * Physical File Path
           *
           * uploads/products/{productId}/{imageId}.webp
           * ===============================================
           */

          const filePath = join(
            process.cwd(),
            "uploads",
            "products",
            String(image.productId),
            `${image.id}.webp`,
          );

          /*
           * ===============================================
           * Read Image File
           * ===============================================
           */

          const fileBuffer =
            await readFile(filePath);

          /*
           * ===============================================
           * Return Image
           * ===============================================
           */

          return new Response(
            new Uint8Array(fileBuffer),
            {
              status: 200,

              headers: {
                "Content-Type": "image/webp",

                "Content-Length":
                  String(fileBuffer.byteLength),

                "Cache-Control":
                  "public, max-age=0, must-revalidate",

                "X-Content-Type-Options":
                  "nosniff",
              },
            },
          );
        } catch (error) {
          const fsError =
            error as NodeJS.ErrnoException;

          /*
           * ===============================================
           * File Not Found
           * ===============================================
           */

          if (fsError.code === "ENOENT") {
            return new Response(
              "Image file not found",
              {
                status: 404,

                headers: {
                  "Cache-Control": "no-store",
                },
              },
            );
          }

          /*
           * ===============================================
           * Unexpected Error
           * ===============================================
           */

          console.error(
            "GET /api/products/images/$imageId error:",
            error,
          );

          return new Response(
            "Internal server error",
            {
              status: 500,

              headers: {
                "Cache-Control": "no-store",
              },
            },
          );
        }
      },
    },
  },
});