import { NextRequest, NextResponse } from "next/server";
import archiver from "archiver";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { streamUploadToR2 } from "@/lib/r2";
import {
  setDownloadProgress,
  getDownloadProgress,
  clearDownloadProgress,
  setAbortController,
} from "@/lib/download-progress";
import sharp from "sharp";
import {
  splitIntoChunks,
  planContinuations,
  type Piece,
} from "@/lib/combine-utils";
import { parsePngDpi } from "@/lib/drip/png-dimensions";

// Allow up to 5 minutes for large image processing
export const maxDuration = 300;

// Minimize sharp memory: disable cache, single thread
sharp.cache(false);
sharp.concurrency(1);

const OUTPUT_DPI = 300;
const MAX_WIDTH = 6600; // 22 inches at 300 DPI
const ORDER_MARGIN = 90; // separator height in px

function orderSeparatorSvg(
  text: string,
  canvasWidth: number,
  height: number,
  fontSize = 48
): Buffer {
  const lineY = height * 0.3;
  const textY = height * 0.85;
  const svg = `<svg width="${canvasWidth}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${canvasWidth}" height="${height}" fill="none"/>
    <line x1="0" y1="${lineY}" x2="${canvasWidth}" y2="${lineY}" stroke="black" stroke-width="3" stroke-dasharray="20,12"/>
    <text x="20" y="${textY}" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="bold" fill="black">${text}</text>
  </svg>`;
  return Buffer.from(svg);
}

/**
 * The combined canvas is 300 DPI, but the gangsheet renderer downscales
 * long sheets' DPI to fit its memory budget (22in-wide sheets over ~128in
 * arrive at 180–295 DPI, pHYs honestly set). Pixels composite 1:1, so such
 * a piece would print under its physical size — resample it to 300 DPI
 * first. Only trusts the declared DPI when the implied width is plausible
 * for the 22in roll, so a garbage pHYs (e.g. a stock 72 DPI tag) on a
 * customer upload can't blow the canvas up.
 */
async function normalizeToOutputDpi(
  imgPath: string,
  headerBytes: Buffer,
  tmpDir: string,
  index: number
): Promise<void> {
  const srcDpi = parsePngDpi(headerBytes);
  if (!srcDpi || srcDpi === OUTPUT_DPI) return;

  const meta = await sharp(imgPath, { limitInputPixels: false }).metadata();
  if (!meta.width || meta.width / srcDpi > 23) return;

  const targetWidth = Math.round((meta.width * OUTPUT_DPI) / srcDpi);
  const scaledPath = path.join(tmpDir, `img-${index}-norm.png`);
  await sharp(imgPath, { limitInputPixels: false })
    .resize({ width: targetWidth })
    .withMetadata({ density: OUTPUT_DPI })
    .png({ compressionLevel: 1 })
    .toFile(scaledPath);
  await fs.rename(scaledPath, imgPath);
  console.log(
    `Normalized piece ${index}: ${srcDpi} DPI → ${OUTPUT_DPI} DPI (${meta.width}px → ${targetWidth}px wide)`
  );
}

/** Delete source files for a list of pieces (best-effort). */
async function cleanupFiles(pieces: Piece[]): Promise<void> {
  for (const p of pieces) {
    await fs.unlink(p.filePath).catch(() => {});
  }
}

/** Check abort signal and throw if cancelled. */
function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new DOMException("Combine cancelled", "AbortError");
  }
}

/**
 * Generate a single combined PNG from a list of pieces.
 */
async function generateChunkPng(
  pieces: Piece[],
  outputPath: string,
  canvasWidth: number
): Promise<void> {
  let totalHeight = 0;
  const compositeInputs: sharp.OverlayOptions[] = [];

  for (const piece of pieces) {
    compositeInputs.push({
      input: piece.filePath,
      limitInputPixels: false,
      top: totalHeight,
      left: 0,
    });
    totalHeight += piece.height;
  }

  await sharp({
    limitInputPixels: false,
    create: {
      width: canvasWidth,
      height: totalHeight,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(compositeInputs)
    .withMetadata({ density: OUTPUT_DPI })
    .png({ compressionLevel: 1 })
    .toFile(outputPath);
}

/**
 * Execute the continuation-separator plan produced by `planContinuations`:
 *  - Insert new separator Piece entries at the start of continuation chunks
 *  - (Re-)generate all separator PNGs for split orders with paginated labels
 */
async function applyContinuationPlan(
  chunks: Piece[][],
  canvasWidth: number,
  tmpDir: string,
  orderLabels: Map<string, string>
): Promise<void> {
  const plan = planContinuations(chunks, orderLabels);
  if (plan.inserts.length === 0) return;

  // 1. Insert placeholder pieces (iterate in reverse so indices stay valid)
  for (let i = plan.inserts.length - 1; i >= 0; i--) {
    const ins = plan.inserts[i];
    const sepPath = path.join(tmpDir, `cont-sep-${i}.png`);
    await sharp(orderSeparatorSvg("...", canvasWidth, ORDER_MARGIN))
      .png()
      .toFile(sepPath);
    chunks[ins.chunkIndex].unshift({
      filePath: sepPath,
      width: canvasWidth,
      height: ORDER_MARGIN,
      isSeparator: true,
      orderId: ins.orderId,
    });
  }

  // 2. (Re-)generate PNGs with paginated labels
  for (const lbl of plan.labels) {
    const piece = chunks[lbl.chunkIndex][lbl.pieceIndex];
    await sharp(orderSeparatorSvg(lbl.paginatedLabel, canvasWidth, ORDER_MARGIN))
      .png()
      .toFile(piece.filePath);
  }
}

/**
 * Helper to update DB progress (batched — only writes when change is significant)
 */
async function updateDbProgress(
  groupId: string,
  progress: number,
  phase: string
) {
  await prisma.printGroup.update({
    where: { id: groupId },
    data: { downloadProgress: progress },
  });
  // Also update in-memory for real-time polling
  setDownloadProgress(groupId, {
    progress,
    phase: phase as "downloading" | "generating" | "zipping" | "uploading",
  });
}

/**
 * POST /api/print-groups/:id/download
 *
 * Starts a background combine job. Returns immediately.
 * Progress is tracked in DB (downloadProgress, downloadStatus) and in-memory.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  const group = await prisma.printGroup.findUnique({
    where: { id },
    include: {
      items: {
        include: {
          order: {
            select: { shopifyOrderNumber: true, customerName: true },
          },
        },
        orderBy: { position: "asc" },
      },
    },
  });

  if (!group) {
    return NextResponse.json({ error: "Group not found" }, { status: 404 });
  }

  if (group.items.length === 0) {
    return NextResponse.json({ error: "Group has no files" }, { status: 400 });
  }

  // If already combined, return cached URL
  if (group.combinedFileUrl) {
    return NextResponse.json({ url: group.combinedFileUrl });
  }

  // Concurrency guard: check DB status
  if (group.downloadStatus === "PROCESSING") {
    return NextResponse.json(
      { error: "Download already in progress" },
      { status: 409 }
    );
  }

  // Also check in-memory progress
  if (getDownloadProgress(id)) {
    return NextResponse.json(
      { error: "Download already in progress" },
      { status: 409 }
    );
  }

  // Mark as PROCESSING in DB and return immediately
  await prisma.printGroup.update({
    where: { id },
    data: {
      downloadStatus: "PROCESSING",
      downloadProgress: 0,
      downloadError: null,
      downloadStartedAt: new Date(),
    },
  });

  const totalImages = group.items.length;
  setDownloadProgress(id, {
    progress: 0,
    phase: "downloading",
    totalImages,
    currentImage: 0,
  });

  // Create AbortController for cancellation support
  const abortController = new AbortController();
  setAbortController(id, abortController);

  // Fire-and-forget: run the actual combine work in a detached promise
  runCombineJob(id, group, abortController.signal).catch((e) => {
    console.error(`Background combine failed for group ${id}:`, e);
  });

  return NextResponse.json({ status: "started" });
}

/**
 * Background combine job — runs detached from the HTTP request.
 */
async function runCombineJob(
  groupId: string,
  group: {
    name: string;
    items: Array<{
      orderId: string;
      fileUrl: string;
      filename: string;
      order: {
        shopifyOrderNumber: string | null;
        customerName: string | null;
      };
    }>;
  },
  signal: AbortSignal
) {
  const totalImages = group.items.length;

  // Use persistent disk if available (COMBINE_TMP_DIR=/data/tmp), fallback to OS /tmp
  const tmpBase = process.env.COMBINE_TMP_DIR || os.tmpdir();
  await fs.mkdir(tmpBase, { recursive: true }).catch(() => {});

  // Clean up stale combine dirs from previous crashed jobs
  try {
    const entries = await fs.readdir(tmpBase);
    for (const entry of entries) {
      if (entry.startsWith("combine-")) {
        const full = path.join(tmpBase, entry);
        const stat = await fs.stat(full).catch(() => null);
        // Remove dirs older than 10 minutes
        if (stat?.isDirectory() && Date.now() - stat.mtimeMs > 10 * 60 * 1000) {
          await fs.rm(full, { recursive: true, force: true }).catch(() => {});
          console.log(`Cleaned stale tmp dir: ${entry}`);
        }
      }
    }
  } catch { /* ignore cleanup errors */ }

  const tmpDir = await fs.mkdtemp(path.join(tmpBase, "combine-"));
  let lastDbUpdate = 0; // track last DB update to batch writes

  try {
    checkAborted(signal);

    // Step 1: Download all images and collect metadata
    const pieces: Piece[] = [];
    const orderLabels = new Map<string, string>(); // orderId -> label text
    const downloaded = new Map<string, string>(); // fileUrl -> local path (Ready to Print copies)

    for (let i = 0; i < group.items.length; i++) {
      checkAborted(signal);

      const item = group.items[i];
      const imgPath = path.join(tmpDir, `img-${i}.png`);

      // Download to disk (copy a file already fetched for this job — a
      // Ready to Print sheet ordered ×N appears N times with the same URL)
      const cached = downloaded.get(item.fileUrl);
      if (cached) {
        await fs.copyFile(cached, imgPath);
      } else {
        const res = await fetch(item.fileUrl, { signal });
        if (!res.ok) {
          throw new Error(`Failed to fetch ${item.filename}: ${res.status}`);
        }
        const buffer = Buffer.from(await res.arrayBuffer());
        await fs.writeFile(imgPath, buffer);
        await normalizeToOutputDpi(imgPath, buffer, tmpDir, i);
        downloaded.set(item.fileUrl, imgPath);
      }

      const meta = await sharp(imgPath, { limitInputPixels: false }).metadata();

      // If this is the start of a new order, add a separator
      const isNewOrder =
        i === 0 || item.orderId !== group.items[i - 1].orderId;

      if (isNewOrder) {
        const orderNum = item.order.shopifyOrderNumber || "";
        const customer = item.order.customerName || "";
        const label = [orderNum ? `#${orderNum}` : "", customer]
          .filter(Boolean)
          .join("  —  ");

        orderLabels.set(item.orderId, label);

        const canvasWidth = Math.min(meta.width!, MAX_WIDTH);
        const sepPath = path.join(tmpDir, `sep-${i}.png`);
        await sharp(orderSeparatorSvg(label, canvasWidth, ORDER_MARGIN))
          .png()
          .toFile(sepPath);

        pieces.push({ filePath: sepPath, width: canvasWidth, height: ORDER_MARGIN, isSeparator: true, orderId: item.orderId });
      }

      pieces.push({ filePath: imgPath, width: meta.width!, height: meta.height!, orderId: item.orderId });

      const progress = Math.round(((i + 1) / totalImages) * 60);

      // Update in-memory progress always
      setDownloadProgress(groupId, {
        progress,
        phase: "downloading",
        totalImages,
        currentImage: i + 1,
      });

      // Update DB every 2 images or on last image
      if (i - lastDbUpdate >= 2 || i === group.items.length - 1) {
        await prisma.printGroup.update({
          where: { id: groupId },
          data: { downloadProgress: progress },
        });
        lastDbUpdate = i;
      }
    }

    const canvasWidth = Math.max(...pieces.map((p) => p.width));
    const totalHeight = pieces.reduce((sum, p) => sum + p.height, 0);
    console.log(`Total: ${pieces.length} pieces, ${canvasWidth}x${totalHeight}px`);

    // Step 2: Split into chunks if needed
    const chunks = splitIntoChunks(pieces);

    // Step 2b: Add continuation separators for orders that span multiple chunks
    if (chunks.length > 1) {
      await applyContinuationPlan(chunks, canvasWidth, tmpDir, orderLabels);
    }

    console.log(`Split into ${chunks.length} chunk(s)`);

    checkAborted(signal);
    await updateDbProgress(groupId, 60, "generating");

    const baseName = group.name.replace(/[^a-zA-Z0-9]/g, "-");

    if (chunks.length === 1) {
      // Single chunk
      const outputPath = path.join(tmpDir, "output.png");

      setDownloadProgress(groupId, {
        progress: 65,
        phase: "generating",
        totalChunks: 1,
        currentChunk: 1,
      });

      await generateChunkPng(chunks[0], outputPath, canvasWidth);
      checkAborted(signal);

      // Free source images immediately — only keep the output
      await cleanupFiles(chunks[0]);

      const stat = await fs.stat(outputPath);
      console.log(`Output: ${(stat.size / 1024 / 1024).toFixed(1)}MB`);

      await updateDbProgress(groupId, 90, "uploading");
      checkAborted(signal);

      const r2Key = `combined/${Date.now()}-${baseName}.png`;
      const uploadStream = createReadStream(outputPath);
      const r2Url = await streamUploadToR2(uploadStream, r2Key, "image/png", stat.size);

      // Mark complete
      await prisma.printGroup.update({
        where: { id: groupId },
        data: {
          combinedFileUrl: r2Url,
          downloadStatus: null,
          downloadProgress: 0,
          downloadError: null,
        },
      });
    } else {
      // Multiple chunks — generate PNGs then ZIP
      const chunkPaths: string[] = [];

      for (let c = 0; c < chunks.length; c++) {
        checkAborted(signal);

        const chunkPath = path.join(tmpDir, `${baseName}-part${c + 1}.png`);
        const chunkHeight = chunks[c].reduce((sum, p) => sum + p.height, 0);
        console.log(`Generating chunk ${c + 1}/${chunks.length}: ${canvasWidth}x${chunkHeight}px`);

        const progress = 60 + Math.round(((c + 1) / chunks.length) * 25);
        setDownloadProgress(groupId, {
          progress,
          phase: "generating",
          totalChunks: chunks.length,
          currentChunk: c + 1,
        });
        await prisma.printGroup.update({
          where: { id: groupId },
          data: { downloadProgress: progress },
        });

        await generateChunkPng(chunks[c], chunkPath, canvasWidth);

        // Free source images for this chunk immediately
        await cleanupFiles(chunks[c]);

        const stat = await fs.stat(chunkPath);
        console.log(`Chunk ${c + 1}: ${(stat.size / 1024 / 1024).toFixed(1)}MB`);
        chunkPaths.push(chunkPath);
      }

      checkAborted(signal);

      // Create ZIP
      await updateDbProgress(groupId, 86, "zipping");

      const zipPath = path.join(tmpDir, `${baseName}.zip`);
      await new Promise<void>((resolve, reject) => {
        const output = createWriteStream(zipPath);
        const archive = archiver("zip", { zlib: { level: 1 } });
        output.on("close", resolve);
        archive.on("error", reject);
        archive.pipe(output);
        for (const cp of chunkPaths) {
          archive.file(cp, { name: path.basename(cp) });
        }
        archive.finalize();
      });

      checkAborted(signal);

      // Free chunk PNGs now that they're in the ZIP
      for (const cp of chunkPaths) {
        await fs.unlink(cp).catch(() => {});
      }

      const zipStat = await fs.stat(zipPath);
      console.log(`ZIP: ${(zipStat.size / 1024 / 1024).toFixed(1)}MB`);

      await updateDbProgress(groupId, 90, "uploading");

      const r2Key = `combined/${Date.now()}-${baseName}.zip`;
      const uploadStream = createReadStream(zipPath);
      const r2Url = await streamUploadToR2(uploadStream, r2Key, "application/zip", zipStat.size);

      // Mark complete
      await prisma.printGroup.update({
        where: { id: groupId },
        data: {
          combinedFileUrl: r2Url,
          downloadStatus: null,
          downloadProgress: 0,
          downloadError: null,
        },
      });
    }

    clearDownloadProgress(groupId);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    console.log(`Background combine completed for group ${groupId}`);
  } catch (e) {
    clearDownloadProgress(groupId);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});

    const isCancelled = e instanceof DOMException && e.name === "AbortError";

    if (isCancelled) {
      console.log(`Combine cancelled for group ${groupId}`);
      // DB is already reset by the cancel endpoint
      return;
    }

    const message = e instanceof Error ? e.message : "Failed to generate combined image";
    console.error(`Background combine error for group ${groupId}:`, message);

    // Mark as failed in DB
    await prisma.printGroup.update({
      where: { id: groupId },
      data: {
        downloadStatus: "FAILED",
        downloadProgress: 0,
        downloadError: message,
      },
    });
  }
}
