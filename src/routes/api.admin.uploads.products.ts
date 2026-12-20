import { createFileRoute } from "@tanstack/react-router";
import { desc, eq } from "drizzle-orm";
import {
  mkdir,
  writeFile,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";

import { db } from "@/db";
import {
  productImages,
  products,
} from "@/db/schema";
import { requireAdmin } from "@/lib/auth";

/*
 * =========================================================
 * Configuration
 * =========================================================
 */

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

const ALLOWED_IMAGE_TYPE = "image/webp";

/*
 * =========================================================
 * Errors
 * =========================================================
 */

class UploadError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "UploadError";
  }
}

/*
 * =========================================================
 * Admin Authentication
 * =========================================================
 */

async function requireAdminResponse(
  request: Request,
): Promise<Response | null> {
  const admin = await requireAdmin(request);

  if (!admin.authenticated) {
    return Response.json(
      {
        success: false,
        message: "احراز هویت لازم است.",
      },
      {
        status: 401,
      },
    );
  }

  if (!admin.authorized) {
    return Response.json(
      {
        success: false,
        message: "دسترسی به این بخش مجاز نیست.",
      },
      {
        status: 403,
      },
    );
  }

  return null;
}

/*
 * =========================================================
 * Parse Product ID
 * =========================================================
 */

function parseProductId(
  value: FormDataEntryValue | null,
): number | null {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value
    .trim()
    .replace(
      /[۰-۹]/g,
      (digit) =>
        String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)),
    )
    .replace(
      /[٠-٩]/g,
      (digit) =>
        String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)),
    );

  if (!/^\d+$/.test(normalized)) {
    return null;
  }

  const id = Number(normalized);

  if (
    !Number.isSafeInteger(id) ||
    id <= 0
  ) {
    return null;
  }

  return id;
}

/*
 * =========================================================
 * Validate WebP Signature
 * =========================================================
 */

function isValidWebP(
  buffer: Buffer,
): boolean {
  if (buffer.length < 12) {
    return false;
  }

  return (
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  );
}

/*
 * =========================================================
 * File Path
 * =========================================================
 */

function getUploadDirectory(
  productId: number,
): string {
  return join(
    process.cwd(),
    "uploads",
    "products",
    String(productId),
  );
}

function getImageFilePath(
  productId: number,
  imageId: number,
): string {
  return join(
    getUploadDirectory(productId),
    `${imageId}.webp`,
  );
}

/*
 * =========================================================
 * Delete File
 * =========================================================
 */

async function cleanupImageFile(
  filePath: string,
): Promise<void> {
  try {
    await unlink(filePath);
  } catch (error) {
    const fsError =
      error as NodeJS.ErrnoException;

    if (fsError.code === "ENOENT") {
      return;
    }

    console.error(
      "PRODUCT_IMAGE_CLEANUP_ERROR:",
      filePath,
      error,
    );
  }
}

/*
 * =========================================================
 * Check Product
 * =========================================================
 */

function ensureProductExists(
  productId: number,
): void {
  const product = db
    .select({
      id: products.id,
    })
    .from(products)
    .where(eq(products.id, productId))
    .get();

  if (!product) {
    throw new UploadError(
      "PRODUCT_NOT_FOUND",
      "محصول موردنظر پیدا نشد.",
      404,
    );
  }
}

/*
 * =========================================================
 * Rollback Image Record
 * =========================================================
 */

function cleanupImageRecord(
  productId: number,
  imageId: number,
): void {
  try {
    db.delete(productImages)
      .where(eq(productImages.id, imageId))
      .run();
  } catch (error) {
    console.error(
      "PRODUCT_IMAGE_RECORD_CLEANUP_ERROR:",
      productId,
      imageId,
      error,
    );
  }
}

/*
 * =========================================================
 * Route
 * =========================================================
 */

export const Route = createFileRoute(
  "/api/admin/uploads/products",
)({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let createdImageId: number | null = null;
        let createdFilePath: string | null = null;

        try {
          /*
           * ===============================================
           * Admin Authentication
           * ===============================================
           */

          const adminError =
            await requireAdminResponse(request);

          if (adminError) {
            return adminError;
          }

          /*
           * ===============================================
           * Validate Content Type
           * ===============================================
           */

          const contentType =
            request.headers.get("content-type") ?? "";

          if (
            !contentType
              .toLowerCase()
              .startsWith("multipart/form-data")
          ) {
            throw new UploadError(
              "INVALID_CONTENT_TYPE",
              "فرمت درخواست آپلود معتبر نیست.",
              400,
            );
          }

          /*
           * ===============================================
           * Read Form Data
           * ===============================================
           */

          let formData: FormData;

          try {
            formData = await request.formData();
          } catch {
            throw new UploadError(
              "INVALID_FORM_DATA",
              "اطلاعات ارسالی معتبر نیست.",
              400,
            );
          }

          const productId = parseProductId(
            formData.get("productId"),
          );

          const file = formData.get("file");

          /*
           * ===============================================
           * Validate Product ID
           * ===============================================
           */

          if (!productId) {
            throw new UploadError(
              "INVALID_PRODUCT_ID",
              "شناسه محصول معتبر نیست.",
              400,
            );
          }

          /*
           * ===============================================
           * Validate File
           * ===============================================
           */

          if (!(file instanceof File)) {
            throw new UploadError(
              "FILE_NOT_FOUND",
              "فایل تصویر ارسال نشده است.",
              400,
            );
          }

          if (file.size <= 0) {
            throw new UploadError(
              "EMPTY_FILE",
              "فایل تصویر خالی است.",
              400,
            );
          }

          if (file.size > MAX_IMAGE_SIZE) {
            throw new UploadError(
              "FILE_TOO_LARGE",
              "حجم تصویر نباید بیشتر از ۵ مگابایت باشد.",
              413,
            );
          }

          if (file.type !== ALLOWED_IMAGE_TYPE) {
            throw new UploadError(
              "INVALID_IMAGE_TYPE",
              "فایل تصویر باید WebP باشد.",
              400,
            );
          }

          /*
           * ===============================================
           * Read and Validate Image
           * ===============================================
           */

          const imageBuffer = Buffer.from(
            await file.arrayBuffer(),
          );

          if (!isValidWebP(imageBuffer)) {
            throw new UploadError(
              "INVALID_WEBP_FILE",
              "محتوای فایل WebP معتبر نیست.",
              400,
            );
          }

          /*
           * ===============================================
           * Check Product
           * ===============================================
           */

          ensureProductExists(productId);

          /*
           * ===============================================
           * Create Image Record
           * ===============================================
           */

          const now = new Date().toISOString();

          const inserted = db.transaction(() => {
            ensureProductExists(productId);

            const lastImage = db
              .select({
                sortOrder: productImages.sortOrder,
              })
              .from(productImages)
              .where(
                eq(
                  productImages.productId,
                  productId,
                ),
              )
              .orderBy(
                desc(productImages.sortOrder),
              )
              .limit(1)
              .get();

            const sortOrder = lastImage
              ? lastImage.sortOrder + 1
              : 0;

            const image = db
              .insert(productImages)
              .values({
                productId,
                image: "",
                sortOrder,
                createdAt: now,
                updatedAt: now,
              })
              .returning({
                id: productImages.id,
                sortOrder: productImages.sortOrder,
              })
              .get();

            if (!image) {
              throw new Error(
                "PRODUCT_IMAGE_INSERT_FAILED",
              );
            }

            return image;
          });

          createdImageId = inserted.id;

          const imageId = inserted.id;

          /*
           * ===============================================
           * Public Image URL
           * ===============================================
           */

          const imageUrl =
            `/api/products/images/${imageId}`;

          /*
           * ===============================================
           * Create Upload Directory
           * ===============================================
           */

          const uploadDir =
            getUploadDirectory(productId);

          await mkdir(uploadDir, {
            recursive: true,
          });

          const filePath = getImageFilePath(
            productId,
            imageId,
          );

          /*
           * ===============================================
           * Save Physical Image
           * ===============================================
           */

          await writeFile(
            filePath,
            imageBuffer,
            {
              flag: "wx",
            },
          );

          createdFilePath = filePath;

          /*
           * ===============================================
           * Finalize Database Transaction
           * ===============================================
           */

          const result = db.transaction(() => {
            ensureProductExists(productId);

            const updated = db
              .update(productImages)
              .set({
                image: imageUrl,
                updatedAt: new Date().toISOString(),
              })
              .where(eq(productImages.id, imageId))
              .run();

            if (updated.changes !== 1) {
              throw new Error(
                "PRODUCT_IMAGE_UPDATE_FAILED",
              );
            }

            /*
             * =============================================
             * Synchronize Primary Image
             * =============================================
             */

            const firstImage = db
              .select({
                id: productImages.id,
                image: productImages.image,
              })
              .from(productImages)
              .where(
                eq(
                  productImages.productId,
                  productId,
                ),
              )
              .orderBy(
                productImages.sortOrder,
                productImages.id,
              )
              .limit(1)
              .get();

            if (!firstImage) {
              throw new Error(
                "PRIMARY_IMAGE_NOT_FOUND",
              );
            }

            db.update(products)
              .set({
                image: firstImage.image,
                updatedAt: new Date().toISOString(),
              })
              .where(eq(products.id, productId))
              .run();

            return {
              isPrimary: firstImage.id === imageId,
            };
          });

          /*
           * ===============================================
           * Upload Completed
           * ===============================================
           */

          return Response.json({
            success: true,
            productId,
            imageId,
            image: imageUrl,
            fileName: `${imageId}.webp`,
            sortOrder: inserted.sortOrder,
            isPrimary: result.isPrimary,
          });
        } catch (error) {
          /*
           * ===============================================
           * Cleanup Failed Upload
           * ===============================================
           */

          if (createdImageId !== null) {
            try {
              db.delete(productImages)
                .where(
                  eq(
                    productImages.id,
                    createdImageId,
                  ),
                )
                .run();
            } catch (cleanupError) {
              console.error(
                "PRODUCT_IMAGE_RECORD_CLEANUP_ERROR:",
                cleanupError,
              );
            }
          }

          if (createdFilePath !== null) {
            await cleanupImageFile(createdFilePath);
          }

          /*
           * ===============================================
           * Known Errors
           * ===============================================
           */

          if (error instanceof UploadError) {
            return Response.json(
              {
                success: false,
                code: error.code,
                message: error.message,
              },
              {
                status: error.status,
              },
            );
          }

          /*
           * ===============================================
           * Unknown Errors
           * ===============================================
           */

          console.error(
            "POST /api/admin/uploads/products error:",
            error,
          );

          return Response.json(
            {
              success: false,
              message: "آپلود تصویر انجام نشد.",
            },
            {
              status: 500,
            },
          );
        }
      },
    },
  },
});