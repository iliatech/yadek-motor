import { createFileRoute } from "@tanstack/react-router";
import { and, asc, eq } from "drizzle-orm";
import { unlink } from "node:fs/promises";
import { join } from "node:path";

import { db } from "@/db";
import { productImages, products } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";

/*
 * =========================================================
 * Errors
 * =========================================================
 */

class ImageRouteError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ImageRouteError";
  }
}

/*
 * =========================================================
 * Helpers
 * =========================================================
 */

function toPositiveInteger(
  value: unknown,
): number | null {
  if (
    typeof value !== "number" &&
    typeof value !== "string"
  ) {
    return null;
  }

  if (
    typeof value === "string" &&
    !/^\d+$/.test(value.trim())
  ) {
    return null;
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number <= 0
  ) {
    return null;
  }

  return number;
}

/*
 * =========================================================
 * Read JSON body
 * =========================================================
 */

async function readBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    throw new ImageRouteError(
      "INVALID_BODY",
      "داده ارسالی معتبر نیست.",
      400,
    );
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    throw new ImageRouteError(
      "INVALID_BODY",
      "داده ارسالی معتبر نیست.",
      400,
    );
  }

  return body as Record<string, unknown>;
}

/*
 * =========================================================
 * Check admin
 * =========================================================
 */

async function checkAdmin(
  request: Request,
): Promise<Response | null> {
  const admin = await requireAdmin(request);

  if (!admin.authenticated) {
    return Response.json(
      {
        success: false,
        message:
          "برای دسترسی به این بخش باید وارد حساب شوید.",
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
        message:
          "شما دسترسی مدیریت ندارید.",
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
 * Check product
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
    .where(
      eq(products.id, productId),
    )
    .get();

  if (!product) {
    throw new ImageRouteError(
      "PRODUCT_NOT_FOUND",
      "محصول پیدا نشد.",
      404,
    );
  }
}

/*
 * =========================================================
 * Get product images
 * =========================================================
 */

function getProductImages(
  productId: number,
) {
  return db
    .select({
      id: productImages.id,
      productId: productImages.productId,
      image: productImages.image,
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
      asc(productImages.sortOrder),
      asc(productImages.id),
    )
    .all();
}

/*
 * =========================================================
 * Check image references
 * =========================================================
 */

function isImageUsedElsewhere(
  image: string,
): boolean {
  const imageReference = db
    .select({
      id: productImages.id,
    })
    .from(productImages)
    .where(
      eq(productImages.image, image),
    )
    .get();

  if (imageReference) {
    return true;
  }

  const productReference = db
    .select({
      id: products.id,
    })
    .from(products)
    .where(
      eq(products.image, image),
    )
    .get();

  return Boolean(productReference);
}

/*
 * =========================================================
 * Delete physical image file
 *
 * uploads/products/{productId}/{imageId}.webp
 * =========================================================
 */

async function deleteProductImageFile(
  productId: number,
  imageId: number,
): Promise<void> {
  const filePath = join(
    process.cwd(),
    "uploads",
    "products",
    String(productId),
    `${imageId}.webp`,
  );

  try {
    await unlink(filePath);
  } catch (error) {
    const fileError =
      error as NodeJS.ErrnoException;

    /*
     * اگر فایل قبلاً حذف شده باشد،
     * نیازی به گزارش خطا نیست.
     */

    if (fileError.code === "ENOENT") {
      return;
    }

    console.error(
      "Could not delete product image:",
      filePath,
      error,
    );
  }
}

/*
 * =========================================================
 * Update image order
 *
 * باید داخل تراکنش فراخوانی شود.
 * =========================================================
 */

function updateImageOrder(
  productId: number,
  imageIds: number[],
): void {
  const now = new Date().toISOString();

  for (
    let index = 0;
    index < imageIds.length;
    index += 1
  ) {
    const imageId = imageIds[index];

    if (imageId === undefined) {
      continue;
    }

    db.update(productImages)
      .set({
        sortOrder: index,
        updatedAt: now,
      })
      .where(
        and(
          eq(
            productImages.id,
            imageId,
          ),
          eq(
            productImages.productId,
            productId,
          ),
        ),
      )
      .run();
  }
}

/*
 * =========================================================
 * Synchronize primary image
 * =========================================================
 */

function normalizeImageOrders(
  productId: number,
) {
  const images =
    getProductImages(productId);

  updateImageOrder(
    productId,
    images.map((image) => image.id),
  );

  const primaryImage =
    images[0]?.image ?? null;

  db.update(products)
    .set({
      image: primaryImage,
      updatedAt: new Date().toISOString(),
    })
    .where(
      eq(products.id, productId),
    )
    .run();

  return getProductImages(productId);
}

/*
 * =========================================================
 * Error response
 * =========================================================
 */

function handleError(
  error: unknown,
  route: string,
): Response {
  if (error instanceof ImageRouteError) {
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

  console.error(
    `${route} error:`,
    error,
  );

  return Response.json(
    {
      success: false,
      message:
        "عملیات مدیریت تصاویر انجام نشد.",
    },
    {
      status: 500,
    },
  );
}

/*
 * =========================================================
 * Route
 * =========================================================
 */

export const Route = createFileRoute(
  "/api/admin/products/images",
)({
  server: {
    handlers: {
      /*
       * ===================================================
       * DELETE
       * ===================================================
       */

      DELETE: async ({ request }) => {
        try {
          const adminError =
            await checkAdmin(request);

          if (adminError) {
            return adminError;
          }

          const body =
            await readBody(request);

          const productId =
            toPositiveInteger(
              body["productId"],
            );

          const imageId =
            toPositiveInteger(
              body["imageId"],
            );

          if (!productId) {
            throw new ImageRouteError(
              "INVALID_PRODUCT_ID",
              "شناسه محصول معتبر نیست.",
              400,
            );
          }

          if (!imageId) {
            throw new ImageRouteError(
              "INVALID_IMAGE_ID",
              "شناسه تصویر معتبر نیست.",
              400,
            );
          }

          /*
           * ===============================================
           * Database transaction
           * ===============================================
           */

          const result = db.transaction(() => {
            ensureProductExists(productId);

            const image = db
              .select({
                id: productImages.id,
                productId:
                  productImages.productId,
                image: productImages.image,
                sortOrder:
                  productImages.sortOrder,
              })
              .from(productImages)
              .where(
                and(
                  eq(
                    productImages.id,
                    imageId,
                  ),
                  eq(
                    productImages.productId,
                    productId,
                  ),
                ),
              )
              .get();

            if (!image) {
              throw new ImageRouteError(
                "IMAGE_NOT_FOUND",
                "تصویر موردنظر پیدا نشد.",
                404,
              );
            }

            /*
             * حذف رکورد تصویر
             */

            db.delete(productImages)
              .where(
                and(
                  eq(
                    productImages.id,
                    imageId,
                  ),
                  eq(
                    productImages.productId,
                    productId,
                  ),
                ),
              )
              .run();

            /*
             * مرتب‌سازی و هماهنگی تصویر اصلی
             */

            const remainingImages =
              normalizeImageOrders(productId);

            /*
             * بررسی استفاده از تصویر
             * در سایر رکوردها
             */

            const usedElsewhere =
              isImageUsedElsewhere(
                image.image,
              );

            return {
              image,
              remainingImages,
              usedElsewhere,
            };
          });

          /*
           * ===============================================
           * Physical file deletion
           *
           * فقط پس از موفقیت تراکنش
           * ===============================================
           */

          if (!result.usedElsewhere) {
            await deleteProductImageFile(
              productId,
              imageId,
            );
          }

          return Response.json({
            success: true,

            deletedImage: {
              id: result.image.id,
              image: result.image.image,
            },

            primaryImage:
              result.remainingImages[0]
                ?.image ?? null,

            images:
              result.remainingImages,

            message:
              "تصویر با موفقیت حذف شد.",
          });
        } catch (error) {
          return handleError(
            error,
            "DELETE /api/admin/products/images",
          );
        }
      },

      /*
       * ===================================================
       * PATCH
       *
       * set-primary
       * reorder
       * ===================================================
       */

      PATCH: async ({ request }) => {
        try {
          const adminError =
            await checkAdmin(request);

          if (adminError) {
            return adminError;
          }

          const body =
            await readBody(request);

          const productId =
            toPositiveInteger(
              body["productId"],
            );

          if (!productId) {
            throw new ImageRouteError(
              "INVALID_PRODUCT_ID",
              "شناسه محصول معتبر نیست.",
              400,
            );
          }

          const action =
            typeof body["action"] === "string"
              ? body["action"].trim()
              : "";

          if (
            action !== "set-primary" &&
            action !== "reorder"
          ) {
            throw new ImageRouteError(
              "INVALID_ACTION",
              "عملیات تصویر معتبر نیست.",
              400,
            );
          }

          /*
           * ===============================================
           * Database transaction
           * ===============================================
           */

          const result = db.transaction(() => {
            ensureProductExists(productId);

            const currentImages =
              getProductImages(productId);

            let newImageIds: number[];

            /*
             * =============================================
             * SET PRIMARY
             * =============================================
             */

            if (action === "set-primary") {
              const imageId =
                toPositiveInteger(
                  body["imageId"],
                );

              if (!imageId) {
                throw new ImageRouteError(
                  "INVALID_IMAGE_ID",
                  "شناسه تصویر معتبر نیست.",
                  400,
                );
              }

              const selectedImage =
                currentImages.find(
                  (image) =>
                    image.id === imageId,
                );

              if (!selectedImage) {
                throw new ImageRouteError(
                  "IMAGE_NOT_FOUND",
                  "تصویر موردنظر پیدا نشد.",
                  404,
                );
              }

              newImageIds = [
                selectedImage.id,

                ...currentImages
                  .filter(
                    (image) =>
                      image.id !== imageId,
                  )
                  .map(
                    (image) => image.id,
                  ),
              ];
            }

            /*
             * =============================================
             * REORDER
             * =============================================
             */

            else {
              const rawImageIds =
                body["imageIds"];

              if (
                !Array.isArray(rawImageIds)
              ) {
                throw new ImageRouteError(
                  "INVALID_IMAGE_LIST",
                  "لیست تصاویر معتبر نیست.",
                  400,
                );
              }

              const parsedIds =
                rawImageIds.map(
                  toPositiveInteger,
                );

              if (
                parsedIds.some(
                  (id) => id === null,
                )
              ) {
                throw new ImageRouteError(
                  "INVALID_IMAGE_ID",
                  "لیست تصاویر شامل شناسه نامعتبر است.",
                  400,
                );
              }

              const validIds =
                parsedIds.filter(
                  (id): id is number =>
                    id !== null,
                );

              if (
                validIds.length === 0
              ) {
                throw new ImageRouteError(
                  "EMPTY_IMAGE_LIST",
                  "لیست تصاویر نمی‌تواند خالی باشد.",
                  400,
                );
              }

              if (
                validIds.length !==
                currentImages.length
              ) {
                throw new ImageRouteError(
                  "INVALID_IMAGE_LIST",
                  "لیست تصاویر کامل نیست.",
                  400,
                );
              }

              const uniqueIds =
                new Set(validIds);

              if (
                uniqueIds.size !==
                validIds.length
              ) {
                throw new ImageRouteError(
                  "DUPLICATE_IMAGE_IDS",
                  "لیست تصاویر شامل شناسه تکراری است.",
                  400,
                );
              }

              const currentIds =
                new Set(
                  currentImages.map(
                    (image) => image.id,
                  ),
                );

              const allBelongToProduct =
                validIds.every(
                  (id) =>
                    currentIds.has(id),
                );

              if (!allBelongToProduct) {
                throw new ImageRouteError(
                  "IMAGE_NOT_BELONG_TO_PRODUCT",
                  "یکی از تصاویر متعلق به این محصول نیست.",
                  400,
                );
              }

              newImageIds = validIds;
            }

            /*
             * =============================================
             * Save new order
             * =============================================
             */

            updateImageOrder(
              productId,
              newImageIds,
            );

            /*
             * =============================================
             * Update primary image
             * =============================================
             */

            const firstImageId =
              newImageIds[0];

            const primaryImage =
              currentImages.find(
                (image) =>
                  image.id === firstImageId,
              );

            if (!primaryImage) {
              throw new ImageRouteError(
                "PRIMARY_IMAGE_NOT_FOUND",
                "تصویر اصلی پیدا نشد.",
                500,
              );
            }

            db.update(products)
              .set({
                image:
                  primaryImage.image,

                updatedAt:
                  new Date().toISOString(),
              })
              .where(
                eq(
                  products.id,
                  productId,
                ),
              )
              .run();

            return {
              primaryImage:
                primaryImage.image,

              images:
                getProductImages(productId),
            };
          });

          return Response.json({
            success: true,
            action,

            primaryImage:
              result.primaryImage,

            images:
              result.images,

            message:
              action === "set-primary"
                ? "تصویر اصلی با موفقیت تغییر کرد."
                : "ترتیب تصاویر با موفقیت ذخیره شد.",
          });
        } catch (error) {
          return handleError(
            error,
            "PATCH /api/admin/products/images",
          );
        }
      },
    },
  },
});