"use server";

import { refreshCostingData } from "@/lib/costing";
import { DatabaseSmartsheetService } from "@/services/databaseSmartsheetService";
import { decryptStoredPath, isPlainUrl } from "@/services/costingFileFinder.mjs";
import { publishTenderParsingTask } from "@/lib/tenderQueue";
import { syncSmartsheetToDb } from "@/lib/smartsheet-sync";
import { pool, prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { applyTenderAllocationPlan, createTenderAllocationPlan, readAssigneeNames, type TenderAllocationPlan } from "@/lib/tenderAllocation";

export interface TenderActionResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  summary?: { matched: number; total: number };
  updatedCount?: number;
  updatedDocketNumbers?: string[];
  allocationSummary?: TenderAllocationPlan["byCategory"];
  scanSummary?: { scanned: number; matched: number; notFound: number; total: number; remaining: number };
  queueSummary?: { total: number; published: number; failed: number; skippedNoUrl: number; skippedParsed: number };
}

export async function getSmartsheetTenders(): Promise<TenderActionResponse> {
  await requireUser();
  try {
    const data = await DatabaseSmartsheetService.getAllSmartsheetTenders();
    return { success: true, data };
  } catch (err) {
    console.error("[SmartsheetAPI] Error:", err);
    return {
      success: false,
      data: [],
      error: err instanceof Error ? err.message : "An unexpected server error occurred.",
    };
  }
}

export async function allocateTenders(): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const plan = await createTenderAllocationPlan();
    const result = await applyTenderAllocationPlan(plan);
    return {
      success: true,
      data: result.rows,
      updatedCount: result.totalUpdated,
      allocationSummary: result.byCategory,
    };
  } catch (err) {
    console.error("[TenderAllocation] Error:", err);
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to allocate tenders.",
    };
  }
}

/** Names for the "Allocated To" dropdown (table tender_assignee). */
export async function getAssigneeNames(): Promise<string[]> {
  await requireUser();
  return readAssigneeNames(pool);
}

export async function getCostingScanRuns(limit = 15): Promise<TenderActionResponse> {
  await requireUser();
  try {
    const runs = await prisma.costingScanRun.findMany({
      orderBy: { startedAt: "desc" },
      take: Math.max(1, Math.min(limit, 100)),
    });
    return { success: true, data: runs };
  } catch (err) {
    console.error("[CostingScanRuns] Error:", err);
    return {
      success: false,
      data: [],
      error: err instanceof Error ? err.message : "Failed to load costing scan history.",
    };
  }
}

export async function syncSmartsheetData(): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result: any = await syncSmartsheetToDb();
    // syncSmartsheetToDb returns {inserted, updated, skipped} or undefined on skip
    if (result && typeof result.inserted === "number") {
      return { success: true, data: result, summary: { matched: result.updated + result.inserted, total: result.inserted + result.updated + result.skipped } as any };
    }
    return { success: true, data: result };
  } catch (err) {
    console.error("[SyncSmartsheet] Error:", err);
    return { success: false, error: err instanceof Error ? err.message : "Failed to sync Smartsheet data." };
  }
}

export async function refreshCosting(): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result = await refreshCostingData();
    return {
      success: true,
      data: result.data,
      summary: { matched: result.matchedCount, total: result.totalCount },
    };
  } catch (err) {
    console.error("[CostingRefresh] Error:", err);
    return {
      success: false,
      data: [],
      error: err instanceof Error ? err.message : "Failed to refresh costing data.",
    };
  }
}

export async function scanCostingFiles(): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result = (await DatabaseSmartsheetService.scanAndUpdateCostingFiles(
      Number(process.env.COSTING_SCAN_LIMIT || 100)
    )) as {
      success: boolean;
      error?: string;
      scanned: number;
      matched: number;
      notFound: number;
      total: number;
      remaining: number;
    };
    if (!result.success) {
      return { success: false, data: [], error: result.error || "Failed to scan costing files." };
    }
    const data = await DatabaseSmartsheetService.getAllSmartsheetTenders();
    return {
      success: true,
      data,
      scanSummary: {
        scanned: result.scanned,
        matched: result.matched,
        notFound: result.notFound,
        total: result.total,
        remaining: result.remaining,
      },
    };
  } catch (err) {
    console.error("[CostingFileScan] Error:", err);
    return {
      success: false,
      data: [],
      error: err instanceof Error ? err.message : "Failed to scan costing files.",
    };
  }
}

export async function updateTenderAllocatedTo(
  docketNumber: string,
  allocatedTo: string | null
): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result = await DatabaseSmartsheetService.updateSmartsheetTenderAllocatedTo(docketNumber, allocatedTo ?? null);
    if (!result.success) return { success: false, error: result.error || "Record not found" };
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unexpected error" };
  }
}

export async function updateTenderStatus(docketNumber: string, status: string | null): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result = await DatabaseSmartsheetService.updateSmartsheetTenderStatus(docketNumber, status ?? null);
    if (!result.success) return { success: false, error: result.error || "Record not found" };
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unexpected error" };
  }
}

export async function updateTenderReverseAuction(docketNumber: string, value: string | null): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result = await DatabaseSmartsheetService.updateSmartsheetTenderReverseAuction(docketNumber, value ?? null);
    if (!result.success) return { success: false, error: result.error || "Record not found" };
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unexpected error" };
  }
}

export async function batchUpdateAllocatedTo(
  sourceDocketNumber: string,
  allocatedTo: string
): Promise<TenderActionResponse> {
  try {
    await requireUser();
    if (!sourceDocketNumber || !allocatedTo.trim()) {
      return { success: false, error: "A source docket and assignee are required" };
    }
    const result = await DatabaseSmartsheetService.batchUpdateSmartsheetTenderAllocatedTo(
      sourceDocketNumber,
      allocatedTo
    );
    if (!result.success) return { success: false, error: result.error || "Update failed" };
    return {
      success: true,
      updatedCount: result.updatedCount,
      updatedDocketNumbers: result.updatedDocketNumbers,
    };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unexpected error" };
  }
}

export async function updateTenderContactNo(
  docketNumber: string,
  contactNo: string | null
): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result = await DatabaseSmartsheetService.updateSmartsheetTenderContactNo(docketNumber, contactNo ?? null);
    if (!result.success) return { success: false, error: result.error || "Record not found" };
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unexpected error" };
  }
}

export async function updateTenderEmailId(
  docketNumber: string,
  emailId: string | null
): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result = await DatabaseSmartsheetService.updateSmartsheetTenderEmailId(docketNumber, emailId ?? null);
    if (!result.success) return { success: false, error: result.error || "Record not found" };
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unexpected error" };
  }
}

export async function updateTenderEmailSubjectLine(
  docketNumber: string,
  emailSubjectLine: string | null
): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result = await DatabaseSmartsheetService.updateSmartsheetTenderEmailSubjectLine(docketNumber, emailSubjectLine ?? null);
    if (!result.success) return { success: false, error: result.error || "Record not found" };
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unexpected error" };
  }
}

export async function updateTenderLostStillScope(
  docketNumber: string,
  value: string | null
): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const result = await DatabaseSmartsheetService.updateSmartsheetTenderLostStillScope(docketNumber, value ?? null);
    if (!result.success) return { success: false, error: result.error || "Record not found" };
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Unexpected error" };
  }
}

export async function pushCostingToQueue(opts?: { docketNumbers?: string[]; testMode?: boolean }): Promise<TenderActionResponse> {
  try {
    await requireUser();
    const tenders = await DatabaseSmartsheetService.getAllSmartsheetTenders();

    const docketFilter = opts?.testMode && opts?.docketNumbers && opts.docketNumbers.length > 0
      ? new Set(opts.docketNumbers.map(d => (d || "").trim().toLowerCase()).filter(Boolean))
      : null;

    let published = 0;
    let failed = 0;
    let skippedNoUrl = 0;
    let skippedParsed = 0;
    const filteredTenders = docketFilter
      ? tenders.filter(t => docketFilter.has((t.docketNumber || "").trim().toLowerCase()))
      : tenders;

    const hasParsedCosting = (t: any): boolean => {
      const cva = (t.cvaValue || "").trim();
      if (cva && cva !== "-") return true;
      const qty = (t.proposedQty || "").trim();
      if (qty && qty !== "-") return true;
      return false;
    };

    const eligible = filteredTenders.filter((t) => {
      const url = (t.attachmentUrl || "").trim();
      if (!url || url === "-") { skippedNoUrl++; return false; }
      if (hasParsedCosting(t)) { skippedParsed++; return false; }
      return true;
    });

    const total = eligible.length;

    const clientId = (process.env.AUTOMATION_V2_CLIENT_ID || "").trim();

    for (const tender of eligible) {
      const stored = (tender.attachmentUrl || "").trim();

      let fileLink: string | null = null;
      let fileType: "network" | "external" = "network";
      if (isPlainUrl(stored)) {
        // Drive / AppSheet plain URL — used as-is.
        fileLink = stored;
        fileType = "external";
      } else {
        const decrypted = decryptStoredPath(stored);
        if (decrypted) {
          // Network path — decrypted relative path ("costing|...").
          fileLink = decrypted;
          fileType = "network";
        }
      }

      if (!fileLink) continue;

      // automation-v2 payload: network files use file_type:"network" +
      // decrypted_fileId ("costing|<rel>"); external files use file_link.
      const payload: {
        type: "COSTING_ATTACHMENT_PARSING";
        referenceNo: string;
        client_id?: string;
        file_link?: string;
        file_type?: "network" | "external";
        decrypted_fileId?: string;
        sender: "laser_cost";
        timestamp: number;
      } = {
        type: "COSTING_ATTACHMENT_PARSING",
        referenceNo: tender.docketNumber || "",
        sender: "laser_cost",
        timestamp: Date.now(),
      };
      if (clientId) payload.client_id = clientId;
      if (fileType === "external") {
        payload.file_link = fileLink;
        payload.file_type = "external";
      } else {
        payload.file_type = "network";
        payload.decrypted_fileId = fileLink;
      }

      console.log("[QueuePush]", JSON.stringify(payload));

      const sent = await publishTenderParsingTask(payload);
      if (sent) published++; else failed++;
    }

    return {
      success: true,
      data: tenders,
      queueSummary: { total, published, failed, skippedNoUrl, skippedParsed },
    };
  } catch (err) {
    console.error("[QueuePush] Error:", err);
    return {
      success: false,
      data: [],
      error: err instanceof Error ? err.message : "Failed to push costing to queue.",
    };
  }
}
