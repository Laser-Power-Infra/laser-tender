"use client";
import React, { useState, useMemo, useEffect } from "react";
import { useSmartsheetTenders } from "@/hooks/useSmartsheetTenders";
import { SmartsheetTender } from "@/types/smartsheetTender";
import TenderDetailSheet from "@/components/TenderDetailSheet";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { runDraftCosting } from "@/actions/costing";
import { ColumnFilter } from "@/components/ColumnFilter";
import { MultiSelectDropdown } from "@/components/MultiSelectDropdown";
import {
  updateTenderAllocatedTo,
  updateTenderStatus,
  updateTenderReverseAuction,
  batchUpdateAllocatedTo,
  scanCostingFiles,
  pushCostingToQueue,
  syncSmartsheetData,
  updateTenderContactNo,
  refreshCosting,
  updateTenderEmailId,
  updateTenderEmailSubjectLine,
  updateTenderLostStillScope,
  getCostingScanRuns,
  allocateTenders,
  getAssigneeNames,
} from "@/actions/tenders";

type SortField = keyof SmartsheetTender;
type SortDir = "asc" | "desc";

// Sentinel option value shown in every column filter dropdown. Selecting it
// filters the column's blank/empty cells. Kept as a plain string so it rides
// through the existing MultiSelectDropdown/ColumnFilter as a normal option.
const BLANK = "(Blank)";

// "Allocated To" can hold several people, e.g. "PRITIKANA, TASHMITA".
const splitNames = (val: string | null | undefined): string[] =>
  (val ?? "").split(",").map(name => name.trim()).filter(Boolean);

interface ColDef {
  key: SortField;
  label: string;
  width: number;
}

const COLUMNS: ColDef[] = [
  { key: "enquiryDate",     label: "Enquiry Date",      width: 200 },
  { key: "partyName",       label: "Party Name",         width: 220 },
  { key: "docketNumber",    label: "Docket Number",      width: 160 },
  { key: "utility",         label: "Location / Utility", width: 200 },
  { key: "quotationNumber", label: "Quotation Number",   width: 170 },
  { key: "contractNo",      label: "Contract Number",    width: 220 },
  { key: "LostStillScope" as SortField,  label: "Lost / Still Scope", width: 170 },
  { key: "quotationDate",   label: "Quotation Date",     width: 190 },
  { key: "accountHolder",   label: "Account Holder",     width: 180 },
  { key: "allocatedTo",     label: "Allocated To",       width: 180 },
  { key: "status",          label: "Status",             width: 180 },
  { key: "emailId",         label: "Email Id",           width: 220 },
  { key: "emailSubjectLine",label: "Email Subject Line", width: 280 },
  { key: "contactNo",       label: "Contact No",         width: 160 },
  { key: "reverseAuctionApplicable", label: "Reverse Auction",  width: 150 },
  { key: "cvaValue",            label: "CVA Value",          width: 120 },
  { key: "tenderPurchase",      label: "Tender / Purchase / Budgetary / Laser Tender", width: 300 },
  { key: "proposedErpItemName", label: "Item Name",          width: 250 },
  { key: "proposedQty",         label: "Tender Qty",         width: 140 },
  { key: "attachmentUrl",       label: "Attachment",         width: 150 },
  { key: "priceBasis",          label: "Price Basis",        width: 130 },
  { key: "rawMaterials",        label: "Raw Materials / Rate (₹/kg)", width: 260 },
];

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200];

function cmp(a: string | null, b: string | null, dir: SortDir): number {
  const va = (a ?? "").toLowerCase();
  const vb = (b ?? "").toLowerCase();
  if (va < vb) return dir === "asc" ? -1 : 1;
  if (va > vb) return dir === "asc" ? 1 : -1;
  return 0;
}

/** Format raw date string "YYYY-MM-DD" → "DD-MMM-YY" for display */
function formatDate(raw: string | null): string | null {
  if (!raw) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim());
  const d = iso ? new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) : new Date(raw);
  if (isNaN(d.getTime())) return raw;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" });
}

/** Derive badge class from tender/purchase type value */
function purchaseBadgeClass(val: string): string {
  const v = val.toLowerCase();
  if (v.includes("tender")) return "tender";
  if (v.includes("purchase")) return "purchase";
  if (v.includes("budgetary") || v.includes("bugetary")) return "budgetary";
  if (v.includes("laser")) return "laser";
  return "purchase";
}

function getEffectiveLostStillScope(row: SmartsheetTender, overrides?: Record<string, string | null>): string {
  const hasContract = !!row.contractNo && row.contractNo.trim() !== "";
  if (hasContract) return "Awarded";
  if (row.docketNumber && overrides && overrides.hasOwnProperty(row.docketNumber)) {
    const ov = overrides[row.docketNumber];
    if (ov && ov.trim() !== "") return ov.trim();
    return "";
  }
  const raw = (row as any).LostStillScope as string | null | undefined;
  if (raw && String(raw).trim() !== "") return String(raw).trim();
  return "";
}

function lostStillScopeBadgeClass(val: string): string {
  const v = (val || "").toLowerCase();
  if (v === "awarded") return "awarded";
  if (v === "lost") return "lost";
  if (v === "still scope") return "still-scope";
  return "";
}

function parseQuantities(qtyStr: string | null): number[] {
  if (!qtyStr) return [];
  const parts = qtyStr.split(/[\n,;]+/).map(p => p.trim()).filter(Boolean);
  const nums: number[] = [];
  parts.forEach(part => {
    const cleaned = part.replace(/,/g, "");
    const match = cleaned.match(/[\d.]+/);
    if (match) {
      const val = parseFloat(match[0]);
      if (!isNaN(val)) {
        nums.push(val);
      }
    }
  });
  return nums;
}

/** Return a single normalized string representation for a column's cell value,
 *  used for text-search and dropdown unique-value extraction. */
function cellText(row: SmartsheetTender, key: string): string {
  if (key === "enquiryDate" || key === "quotationDate") {
    return formatDate((row as any)[key]) || "";
  }
  if (key === "rawMaterials") {
    const activeRates = [
      { label: "Al", price: row.aluminiumPrice },
      { label: "Al Alloy", price: row.aluminiumAlloyPrice },
      { label: "Cu", price: row.copperTapePrice },
      { label: "Semicon", price: row.extrudedSemiconductivePrice },
      { label: "XLPE", price: row.htXlpePrice },
      { label: "ST-2", price: row.pvcTypeSt2Price },
      { label: "Steel", price: row.galvanisedSteelFlatStripPrice },
      { label: "Filler", price: row.fillerPrice },
    ].filter(m => m.price !== null && m.price !== undefined && m.price !== 0);
    return activeRates.map(m => `${m.label}: ${m.price}`).join(" | ");
  }
  if (key === "LostStillScope") {
    const hasContract = !!row.contractNo && row.contractNo.trim() !== "";
    if (hasContract) return "Awarded";
    const raw = (row as any).LostStillScope;
    if (raw === null || raw === undefined || String(raw).trim() === "") return "";
    return String(raw).trim();
  }
  const v = (row as any)[key];
  if (v === null || v === undefined || v === "") return "";
  return String(v).trim();
}

const TenderDashboardPage: React.FC = () => {
  const { data, loading, error } = useSmartsheetTenders();

  const [search, setSearch]           = useState("");
  const [sortField, setSortField]     = useState<SortField>("enquiryDate");
  const [sortDir, setSortDir]         = useState<SortDir>("desc");
  const [costingRefreshing, setCostingRefreshing] = useState(false);
  const [costingSummary, setCostingSummary] = useState<{ matched: number; total: number } | null>(null);
  const [scanningCosting, setScanningCosting] = useState(false);
  const [scanSummary, setScanSummary] = useState<{ scanned: number; matched: number; notFound: number; total: number; remaining: number } | null>(null);
  const [scanHistory, setScanHistory] = useState<any[]>([]);
  const [pushingQueue, setPushingQueue] = useState(false);
  const [allocatingTenders, setAllocatingTenders] = useState(false);
  const [queueSummary, setQueueSummary] = useState<{ total: number; published: number; failed: number; skippedNoUrl: number; skippedParsed: number } | null>(null);
  const [queueTestMode, setQueueTestMode] = useState(true);
  const [queueTestDockets, setQueueTestDockets] = useState("");
  const [page, setPage]           = useState(1);
  const [pageSize, setPageSize]   = useState(50);

  const [savingAllocated, setSavingAllocated] = useState<Record<string, boolean>>({});
  const [allocatedToOverrides, setAllocatedToOverrides] = useState<Record<string, string | null>>({});
  // "Allocated To" dropdown choices come from the tender_assignee table.
  const [assigneeNames, setAssigneeNames] = useState<string[]>([]);
  useEffect(() => {
    getAssigneeNames().then(setAssigneeNames).catch((err) => console.error("Failed to load assignees:", err));
  }, []);

  // Inline editing state for Status
  const [editingStatus, setEditingStatus] = useState<string | null>(null);
  const [editStatusValue, setEditStatusValue] = useState("");
  const [savingStatus, setSavingStatus] = useState<Record<string, boolean>>({});
  const [statusOverrides, setStatusOverrides] = useState<Record<string, string | null>>({});

  // Inline editing state for Reverse Auction
  const [savingReverseAuction, setSavingReverseAuction] = useState<Record<string, boolean>>({});
  const [reverseAuctionOverrides, setReverseAuctionOverrides] = useState<Record<string, string | null>>({});

  // Inline editing state for Contact No
  const [editingContactNo, setEditingContactNo] = useState<string | null>(null);
  const [editContactValue, setEditContactValue] = useState("");
  const [savingContact, setSavingContact] = useState<Record<string, boolean>>({});
  const [contactNoOverrides, setContactNoOverrides] = useState<Record<string, string | null>>({});

  // Inline editing state for Email Id
  const [editingEmailId, setEditingEmailId] = useState<string | null>(null);
  const [editEmailIdValue, setEditEmailIdValue] = useState("");
  const [savingEmailId, setSavingEmailId] = useState<Record<string, boolean>>({});
  const [emailIdOverrides, setEmailIdOverrides] = useState<Record<string, string | null>>({});

  // Inline editing state for Email Subject Line
  const [editingEmailSubject, setEditingEmailSubject] = useState<string | null>(null);
  const [editEmailSubjectValue, setEditEmailSubjectValue] = useState("");
  const [savingEmailSubject, setSavingEmailSubject] = useState<Record<string, boolean>>({});
  const [emailSubjectOverrides, setEmailSubjectOverrides] = useState<Record<string, string | null>>({});

  // Lost / Still Scope
  const [savingLostStillScope, setSavingLostStillScope] = useState<Record<string, boolean>>({});
  const [lostStillScopeOverrides, setLostStillScopeOverrides] = useState<Record<string, string | null>>({});

  const [syncing, setSyncing] = useState(false);

  const [sheetOpen, setSheetOpen] = useState(false);

  // Draft costing button (admin only): docket -> "running" or the error text
  const router = useRouter();
  const isAdmin = useSession().data?.user.role === "ADMIN";
  const [costingState, setCostingState] = useState<Record<string, string>>({});
  const handleDraftCosting = async (docket: string) => {
    setCostingState(s => ({ ...s, [docket]: "running" }));
    const res = await runDraftCosting(docket);
    if (res.success) router.push(`/costing/${encodeURIComponent(docket)}`);
    setCostingState(s => ({ ...s, [docket]: res.success ? "" : res.error ?? "Draft costing failed" }));
  };
  const [selectedTender, setSelectedTender] = useState<SmartsheetTender | null>(null);

  // Column width states for manual expansion/resize
  const [colWidths, setColWidths] = useState<Record<string, number>>(() => {
    const widths: Record<string, number> = {};
    COLUMNS.forEach(col => {
      widths[col.key] = col.width;
    });
    return widths;
  });

  // Column search states (text search per column)
  const [colSearches, setColSearches] = useState<Record<string, string>>(
    () => Object.fromEntries(COLUMNS.map(c => [c.key, ""]))
  );

  // Column multi-select filter states (selected values per column)
  const [colFilterSelected, setColFilterSelected] = useState<Record<string, string[]>>({});

  // Open dropdown per column + inner panel search per column
  const [openColDropdown, setOpenColDropdown] = useState<string | null>(null);
  const [colPanelSearch, setColPanelSearch] = useState<Record<string, string>>({});

  // Specialized filters states
  const [enquiryStartDate, setEnquiryStartDate] = useState("");
  const [enquiryEndDate, setEnquiryEndDate] = useState("");
  const [quotationStartDate, setQuotationStartDate] = useState("");
  const [quotationEndDate, setQuotationEndDate] = useState("");
  const [alMin, setAlMin] = useState("");
  const [alMax, setAlMax] = useState("");
  const [cuMin, setCuMin] = useState("");
  const [cuMax, setCuMax] = useState("");

  // Tender Qty min/max states
  const [qtyMin, setQtyMin] = useState("");
  const [qtyMax, setQtyMax] = useState("");

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (!openColDropdown) return;
      const target = event.target as Element | null;
      if (target?.closest(".custom-multiselect-container")) return;
      setOpenColDropdown(null);
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [openColDropdown]);

  const handleColSearchChange = (key: string, val: string) => {
    setColSearches(prev => ({ ...prev, [key]: val }));
    setPage(1);
  };

  const handleColFilterToggle = (key: string, value: string) => {
    setColFilterSelected(prev => {
      const current = prev[key] || [];
      const next = current.includes(value)
        ? current.filter(v => v !== value)
        : [...current, value];
      return { ...prev, [key]: next };
    });
    setPage(1);
  };

  const handleColFilterClear = (key: string) => {
    setColFilterSelected(prev => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setPage(1);
  };

  const handleResizeStart = (e: React.MouseEvent, colKey: string) => {
    e.preventDefault();
    e.stopPropagation();
    
    const startX = e.clientX;
    const startWidth = colWidths[colKey];
    
    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      setColWidths(prev => ({
        ...prev,
        [colKey]: Math.max(60, startWidth + deltaX) // Min width of 60px
      }));
    };
    
    const handleMouseUp = () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
    
    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
  };

  const handleAssignAllocatedTo = async (docketNumber: string, newValue: string) => {
    if (!newValue.trim() || savingAllocated[docketNumber]) return;
    setSavingAllocated(prev => ({ ...prev, [docketNumber]: true }));
    try {
      const json = await updateTenderAllocatedTo(docketNumber, newValue);
      if (json.success) {
        setAllocatedToOverrides(prev => ({ ...prev, [docketNumber]: newValue }));
        const batchResult = await batchUpdateAllocatedTo(docketNumber, newValue);
        if (batchResult.success && batchResult.updatedDocketNumbers?.length) {
          setAllocatedToOverrides(prev => {
            const next = { ...prev };
            batchResult.updatedDocketNumbers!.forEach(dn => { next[dn] = newValue; });
            return next;
          });
        } else if (!batchResult.success) {
          console.error("Same-party auto-fill failed:", batchResult.error);
        }
      } else {
        window.alert(json.error || "Could not save the change.");
      }
    } catch (err) {
      console.error("Failed to assign Allocated To:", err);
    } finally {
      setSavingAllocated(prev => ({ ...prev, [docketNumber]: false }));
    }
  };

  const handleSaveStatus = async (docketNumber: string) => {
    if (savingStatus[docketNumber]) return;
    const newValue = editStatusValue;
    setSavingStatus(prev => ({ ...prev, [docketNumber]: true }));
    try {
      const json = await updateTenderStatus(docketNumber, newValue || null);
      if (json.success) {
        setStatusOverrides(prev => ({ ...prev, [docketNumber]: newValue }));
      } else window.alert(json.error || "Could not save the change.");
    } catch (err) {
      console.error("Failed to update Status:", err);
    } finally {
      setSavingStatus(prev => ({ ...prev, [docketNumber]: false }));
      setEditingStatus(null);
    }
  };

  const handleSaveReverseAuction = async (docketNumber: string, value: string | null) => {
    if (savingReverseAuction[docketNumber]) return;
    setSavingReverseAuction(prev => ({ ...prev, [docketNumber]: true }));
    try {
      const json = await updateTenderReverseAuction(docketNumber, value);
      if (json.success) {
        setReverseAuctionOverrides(prev => ({ ...prev, [docketNumber]: value }));
      } else window.alert(json.error || "Could not save the change.");
    } catch (err) {
      console.error("Failed to update Reverse Auction:", err);
    } finally {
      setSavingReverseAuction(prev => ({ ...prev, [docketNumber]: false }));
    }
  };

  const handleSaveContactNo = async (docketNumber: string) => {
    if (savingContact[docketNumber]) return;
    const newValue = editContactValue;
    setSavingContact(prev => ({ ...prev, [docketNumber]: true }));
    try {
      const json = await updateTenderContactNo(docketNumber, newValue || null);
      if (json.success) {
        setContactNoOverrides(prev => ({ ...prev, [docketNumber]: newValue }));
      } else window.alert(json.error || "Could not save the change.");
    } catch (err) {
      console.error("Failed to update Contact No:", err);
    } finally {
      setSavingContact(prev => ({ ...prev, [docketNumber]: false }));
      setEditingContactNo(null);
    }
  };

  const handleSaveEmailId = async (docketNumber: string) => {
    if (savingEmailId[docketNumber]) return;
    const newValue = editEmailIdValue;
    setSavingEmailId(prev => ({ ...prev, [docketNumber]: true }));
    try {
      const json = await updateTenderEmailId(docketNumber, newValue || null);
      if (json.success) setEmailIdOverrides(prev => ({ ...prev, [docketNumber]: newValue }));
      else window.alert(json.error || "Could not save the change.");
    } catch (err) {
      console.error("Failed to update Email Id:", err);
    } finally {
      setSavingEmailId(prev => ({ ...prev, [docketNumber]: false }));
      setEditingEmailId(null);
    }
  };

  const handleSaveEmailSubject = async (docketNumber: string) => {
    if (savingEmailSubject[docketNumber]) return;
    const newValue = editEmailSubjectValue;
    setSavingEmailSubject(prev => ({ ...prev, [docketNumber]: true }));
    try {
      const json = await updateTenderEmailSubjectLine(docketNumber, newValue || null);
      if (json.success) setEmailSubjectOverrides(prev => ({ ...prev, [docketNumber]: newValue }));
      else window.alert(json.error || "Could not save the change.");
    } catch (err) {
      console.error("Failed to update Email Subject:", err);
    } finally {
      setSavingEmailSubject(prev => ({ ...prev, [docketNumber]: false }));
      setEditingEmailSubject(null);
    }
  };

  const handleSaveLostStillScope = async (docketNumber: string, value: string | null) => {
    if (savingLostStillScope[docketNumber]) return;
    setSavingLostStillScope(prev => ({ ...prev, [docketNumber]: true }));
    try {
      const json = await updateTenderLostStillScope(docketNumber, value);
      if (json.success) {
        setLostStillScopeOverrides(prev => ({ ...prev, [docketNumber]: value }));
      } else {
        window.alert(json.error || "Could not save the change.");
      }
    } catch (err) {
      console.error("Failed to update Lost/Still Scope:", err);
    } finally {
      setSavingLostStillScope(prev => ({ ...prev, [docketNumber]: false }));
    }
  };

  const handleRefresh = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const json = await syncSmartsheetData();
      if (!json.success) {
        window.alert(json.error || "Sync failed.");
      }
      // Polling will pick up new data within 30s; force reload to see immediately
      window.location.reload();
    } catch (err) {
      console.error("Sync failed:", err);
    } finally {
      setSyncing(false);
    }
  };

  const handleAllocateTenders = async () => {
    if (allocatingTenders) return;
    setAllocatingTenders(true);
    try {
      const result = await allocateTenders();
      if (!result.success) {
        window.alert(result.error || "Failed to allocate tenders.");
        return;
      }
      const assignments = (result.data || []) as {
        docketNumber: string | null;
        after: { allocatedTo: string | null };
      }[];
      setAllocatedToOverrides((previous) => {
        const next = { ...previous };
        for (const assignment of assignments) {
          if (assignment.docketNumber && assignment.after.allocatedTo) {
            next[assignment.docketNumber] = assignment.after.allocatedTo;
          }
        }
        return next;
      });
      const summary = Object.entries(result.allocationSummary || {})
        .map(([category, { total: _total, skipped, ...people }]) =>
          `${category}: ${Object.entries(people).map(([name, count]) => `${name} ${count}`).join(", ")}${skipped ? ` (${skipped} skipped)` : ""}`)
        .join("\n");
      window.alert(`Allocated ${result.updatedCount ?? 0} tenders.\n${summary}`);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Failed to allocate tenders.");
    } finally {
      setAllocatingTenders(false);
    }
  };

  const handleClearAllFilters = () => {
    setSearch("");
    setEnquiryStartDate("");
    setEnquiryEndDate("");
    setQuotationStartDate("");
    setQuotationEndDate("");
    setAlMin("");
    setAlMax("");
    setCuMin("");
    setCuMax("");
    setReverseAuctionOverrides({});
    setQtyMin("");
    setQtyMax("");
    setContactNoOverrides({});
    setEmailIdOverrides({});
    setEmailSubjectOverrides({});
    // keep saved Lost/Still Scope overrides, but clearing filters should not clear selections — no clear needed
    setColSearches(Object.fromEntries(COLUMNS.map(c => [c.key, ""])));
    setColFilterSelected({});
    setOpenColDropdown(null);
    setColPanelSearch({});
    setPage(1);
  };

  // ── Shared filter logic used by both the main filtered data
  //     and each dropdown's unique-value list (with its own filter excluded) ──
  function applyFilters(baseRows: SmartsheetTender[], excludeKeys: string[] = []): SmartsheetTender[] {
    let rows = baseRows;

    const q = search.trim().toLowerCase();
    if (q) {
      rows = rows.filter(row =>
        COLUMNS.some(col => {
          if (col.key === "LostStillScope") {
            const v = getEffectiveLostStillScope(row, lostStillScopeOverrides).toLowerCase();
            return v !== "" && v.includes(q);
          }
          const v = cellText(row, col.key).toLowerCase();
          if (v !== "") return v.includes(q);
          if (col.key === "rawMaterials") {
            const materials = [
              { label: "al", price: row.aluminiumPrice },
              { label: "al alloy", price: row.aluminiumAlloyPrice },
              { label: "cu", price: row.copperTapePrice },
              { label: "semicon", price: row.extrudedSemiconductivePrice },
              { label: "xlpe", price: row.htXlpePrice },
              { label: "st-2", price: row.pvcTypeSt2Price },
              { label: "steel", price: row.galvanisedSteelFlatStripPrice },
              { label: "filler", price: row.fillerPrice }
            ];
            return materials.some(m =>
              m.price !== null && m.price !== undefined && m.price !== 0 &&
              (m.label.includes(q) || String(m.price).includes(q))
            );
          }
          return false;
        })
      );
    }

    // Per-column text search
    Object.entries(colSearches).forEach(([key, val]) => {
      if (excludeKeys.includes(key)) return;
      const sVal = val.trim().toLowerCase();
      if (!sVal) return;
      rows = rows.filter(row => {
        if (key === "LostStillScope") {
          return getEffectiveLostStillScope(row, lostStillScopeOverrides).toLowerCase().includes(sVal);
        }
        if (key === "rawMaterials") {
          const materials = [
            { label: "al", price: row.aluminiumPrice },
            { label: "al alloy", price: row.aluminiumAlloyPrice },
            { label: "cu", price: row.copperTapePrice },
            { label: "semicon", price: row.extrudedSemiconductivePrice },
            { label: "xlpe", price: row.htXlpePrice },
            { label: "st-2", price: row.pvcTypeSt2Price },
            { label: "steel", price: row.galvanisedSteelFlatStripPrice },
            { label: "filler", price: row.fillerPrice }
          ];
          return materials.some(m =>
            m.price !== null && m.price !== undefined && m.price !== 0 &&
            (m.label.includes(sVal) || String(m.price).includes(sVal))
          );
        }
        return cellText(row, key).toLowerCase().includes(sVal);
      });
    });

    // Per-column multi-select filter
    Object.entries(colFilterSelected).forEach(([key, selected]) => {
      if (excludeKeys.includes(key)) return;
      if (!selected || selected.length === 0) return;

      if (key === "allocatedTo") {
        rows = rows.filter(row => {
          const val = (row.docketNumber && allocatedToOverrides.hasOwnProperty(row.docketNumber))
            ? allocatedToOverrides[row.docketNumber]
            : row.allocatedTo;
          const names = splitNames(val);
          if (selected.includes(BLANK) && names.length === 0) return true;
          return names.some(name => selected.includes(name));
        });
        return;
      }

      if (key === "proposedErpItemName") {
        rows = rows.filter(row => {
          if (selected.includes(BLANK) && !row.proposedErpItemName) return true;
          if (!row.proposedErpItemName) return false;
          const rowItems = row.proposedErpItemName.split(/\n+/).map(p => p.trim()).filter(Boolean);
          return rowItems.some(item => selected.includes(item));
        });
        return;
      }

      if (key === "rawMaterials") {
        rows = rows.filter(row => {
          const activeRates = [
            { label: "Al", price: row.aluminiumPrice },
            { label: "Al Alloy", price: row.aluminiumAlloyPrice },
            { label: "Cu", price: row.copperTapePrice },
            { label: "Semicon", price: row.extrudedSemiconductivePrice },
            { label: "XLPE", price: row.htXlpePrice },
            { label: "ST-2", price: row.pvcTypeSt2Price },
            { label: "Steel", price: row.galvanisedSteelFlatStripPrice },
            { label: "Filler", price: row.fillerPrice }
          ].filter(m => m.price !== null && m.price !== undefined && m.price !== 0);
          if (selected.includes(BLANK) && activeRates.length === 0) return true;
          return activeRates.some(m => selected.includes(m.label));
        });
        return;
      }

      if (key === "attachmentUrl") {
        rows = rows.filter(row => {
          const has = !!row.attachmentUrl;
          return selected.includes(has ? "Has Attachment" : "No Attachment");
        });
        return;
      }

      if (key === "LostStillScope") {
        rows = rows.filter(row => {
          const v = getEffectiveLostStillScope(row, lostStillScopeOverrides);
          if (selected.includes(BLANK) && v === "") return true;
          return v !== "" && selected.includes(v);
        });
        return;
      }

      rows = rows.filter(row => {
        const v = cellText(row, key);
        if (selected.includes(BLANK) && v === "") return true;
        return v !== "" && selected.includes(v);
      });
    });

    if (qtyMin.trim() !== "" || qtyMax.trim() !== "") {
      rows = rows.filter(row => {
        if (!row.proposedQty) return false;
        const nums = parseQuantities(row.proposedQty);
        if (nums.length === 0) return false;
        const minVal = qtyMin.trim() !== "" ? parseFloat(qtyMin) : Number.NEGATIVE_INFINITY;
        const maxVal = qtyMax.trim() !== "" ? parseFloat(qtyMax) : Number.POSITIVE_INFINITY;
        return nums.some(n => n >= minVal && n <= maxVal);
      });
    }

    if (enquiryStartDate) {
      const start = new Date(enquiryStartDate);
      rows = rows.filter(row => {
        if (!row.enquiryDate) return false;
        const d = new Date(row.enquiryDate);
        return d >= start;
      });
    }
    if (enquiryEndDate) {
      const end = new Date(enquiryEndDate);
      end.setHours(23, 59, 59, 999);
      rows = rows.filter(row => {
        if (!row.enquiryDate) return false;
        const d = new Date(row.enquiryDate);
        return d <= end;
      });
    }

    if (quotationStartDate) {
      const start = new Date(quotationStartDate);
      rows = rows.filter(row => {
        if (!row.quotationDate) return false;
        const d = new Date(row.quotationDate);
        return d >= start;
      });
    }
    if (quotationEndDate) {
      const end = new Date(quotationEndDate);
      end.setHours(23, 59, 59, 999);
      rows = rows.filter(row => {
        if (!row.quotationDate) return false;
        const d = new Date(row.quotationDate);
        return d <= end;
      });
    }

    if (alMin.trim() !== "" || alMax.trim() !== "") {
      rows = rows.filter(row => {
        if (row.aluminiumPrice === null || row.aluminiumPrice === undefined) return false;
        const minVal = alMin.trim() !== "" ? parseFloat(alMin) : Number.NEGATIVE_INFINITY;
        const maxVal = alMax.trim() !== "" ? parseFloat(alMax) : Number.POSITIVE_INFINITY;
        return row.aluminiumPrice >= minVal && row.aluminiumPrice <= maxVal;
      });
    }
    if (cuMin.trim() !== "" || cuMax.trim() !== "") {
      rows = rows.filter(row => {
        if (row.copperTapePrice === null || row.copperTapePrice === undefined) return false;
        const minVal = cuMin.trim() !== "" ? parseFloat(cuMin) : Number.NEGATIVE_INFINITY;
        const maxVal = cuMax.trim() !== "" ? parseFloat(cuMax) : Number.POSITIVE_INFINITY;
        return row.copperTapePrice >= minVal && row.copperTapePrice <= maxVal;
      });
    }

    return rows;
  }

  // Cascading unique values per column: rows matching all filters EXCEPT this column's own.
  const cascadingOptions = useMemo<Record<string, string[]>>(() => {
    const map: Record<string, string[]> = {};
    COLUMNS.forEach(col => {
      const key = col.key;
      const set = new Set<string>();
      // "(Blank)" is only offered when the column actually has blank cells in the
      // cascaded rows, so it cascades like any other option. attachmentUrl already
      // has "Has/No Attachment", so it never shows "(Blank)".
      let hasBlank = false;
      const rows = applyFilters(data, [key]);
      rows.forEach(r => {
        if (key === "proposedErpItemName" && r.proposedErpItemName) {
          r.proposedErpItemName.split(/\n+/).forEach(item => {
            const t = item.trim();
            if (t) set.add(t);
          });
          return;
        }
        if (key === "rawMaterials") {
          const activeRates = [
            { label: "Al", price: r.aluminiumPrice },
            { label: "Al Alloy", price: r.aluminiumAlloyPrice },
            { label: "Cu", price: r.copperTapePrice },
            { label: "Semicon", price: r.extrudedSemiconductivePrice },
            { label: "XLPE", price: r.htXlpePrice },
            { label: "ST-2", price: r.pvcTypeSt2Price },
            { label: "Steel", price: r.galvanisedSteelFlatStripPrice },
            { label: "Filler", price: r.fillerPrice }
          ].filter(m => m.price !== null && m.price !== undefined && m.price !== 0);
          if (activeRates.length > 0) activeRates.forEach(m => set.add(m.label));
          else hasBlank = true;
          return;
        }
        if (key === "allocatedTo") {
          const val = (r.docketNumber && allocatedToOverrides.hasOwnProperty(r.docketNumber))
            ? allocatedToOverrides[r.docketNumber]
            : r.allocatedTo;
          const names = splitNames(val);
          if (names.length) names.forEach(name => set.add(name));
          else hasBlank = true;
          return;
        }
        if (key === "attachmentUrl") {
          set.add(r.attachmentUrl ? "Has Attachment" : "No Attachment");
          return;
        }
        if (key === "LostStillScope") {
          const v = getEffectiveLostStillScope(r, lostStillScopeOverrides);
          if (v) set.add(v);
          else hasBlank = true;
          return;
        }
        const v = cellText(r, key);
        if (v !== "") set.add(v);
        else hasBlank = true;
      });
      if (hasBlank) set.add(BLANK);
      map[key] = Array.from(set).sort();
    });
    return map;
  }, [
    data,
    allocatedToOverrides,
    lostStillScopeOverrides,
    search,
    colSearches,
    colFilterSelected,
    qtyMin,
    qtyMax,
    enquiryStartDate,
    enquiryEndDate,
    quotationStartDate,
    quotationEndDate,
    alMin,
    alMax,
    cuMin,
    cuMax
  ]);

  // Filter
  const filtered = useMemo<SmartsheetTender[]>(() => {
    return applyFilters(data, []);
  }, [
    data,
    search,
    colSearches,
    colFilterSelected,
    allocatedToOverrides,
    lostStillScopeOverrides,
    qtyMin,
    qtyMax,
    enquiryStartDate,
    enquiryEndDate,
    quotationStartDate,
    quotationEndDate,
    alMin,
    alMax,
    cuMin,
    cuMax
  ]);

  // Allocated To counts for assigned persons sidebar cards (cascading calculation)
  // unallocatedCount uses the same cascaded rows as the person counts, so the
  // Unallocated card's number follows the other filters like they do.
  const { allocatedToCounts, unallocatedCount } = useMemo(() => {
    const rows = applyFilters(data, ["allocatedTo"]);
    const counts: Record<string, number> = {};
    let unallocated = 0;
    rows.forEach(r => {
      const val = (r.docketNumber && allocatedToOverrides.hasOwnProperty(r.docketNumber))
        ? allocatedToOverrides[r.docketNumber]
        : r.allocatedTo;
      const names = splitNames(val);
      if (names.length) {
        names.forEach(person => { counts[person] = (counts[person] || 0) + 1; });
      } else {
        unallocated += 1;
      }
    });

    const allPersonsSet = new Set<string>();
    data.forEach(r => {
      const val = (r.docketNumber && allocatedToOverrides.hasOwnProperty(r.docketNumber))
        ? allocatedToOverrides[r.docketNumber]
        : r.allocatedTo;
      splitNames(val).forEach(name => allPersonsSet.add(name));
    });

    return {
      allocatedToCounts: Array.from(allPersonsSet)
        .map(name => ({ name, count: counts[name] || 0 }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      unallocatedCount: unallocated,
    };
  }, [
    data,
    allocatedToOverrides,
    lostStillScopeOverrides,
    search,
    colSearches,
    colFilterSelected,
    qtyMin,
    qtyMax,
    enquiryStartDate,
    enquiryEndDate,
    quotationStartDate,
    quotationEndDate,
    alMin,
    alMax,
    cuMin,
    cuMax
  ]);

  console.log("allocated: ",allocatedToCounts)

  const handleAllocatedCardClick = (personName: string, e: React.MouseEvent) => {
    const current = colFilterSelected["allocatedTo"] || [];
    if (e.ctrlKey || e.metaKey) {
      handleColFilterToggle("allocatedTo", personName);
    } else {
      if (current.length === 1 && current[0] === personName) {
        handleColFilterClear("allocatedTo");
      } else {
        setColFilterSelected(prev => ({ ...prev, allocatedTo: [personName] }));
      }
    }
    setPage(1);
  };


  // Sort
  const sorted = useMemo<SmartsheetTender[]>(() => {
    if (sortField === "LostStillScope") {
      return [...filtered].sort((a, b) => cmp(getEffectiveLostStillScope(a, lostStillScopeOverrides), getEffectiveLostStillScope(b, lostStillScopeOverrides), sortDir));
    }
    return [...filtered].sort((a, b) => cmp((a as any)[sortField], (b as any)[sortField], sortDir));
  }, [filtered, sortField, sortDir, lostStillScopeOverrides]);

  // Paginate
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const pageStart  = (page - 1) * pageSize;
  const paginated  = sorted.slice(pageStart, pageStart + pageSize);

  // If the list shrinks while on a later page (e.g. rows leave the Unallocated
  // view after "Allocate tender"), step back to the last page that still has rows.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const handleSort = (field: SortField) => {
    if (field === sortField) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortField(field); setSortDir("asc"); }
    setPage(1);
  };

  const handleRefreshCosting = async () => {
    setCostingRefreshing(true);
    setCostingSummary(null);
    const json = await refreshCosting();
    if (json.success && json.summary) setCostingSummary(json.summary);
    if (!json.success) window.alert(json.error || "Failed to refresh costing data.");
    setCostingRefreshing(false);
  };

  const loadScanHistory = async () => {
    try {
      const json = await getCostingScanRuns(15);
      if (json.success) setScanHistory((json.data || []) as any[]);
    } catch (err) {
      console.error("Failed to load costing scan history:", err);
    }
  };

  useEffect(() => {
    loadScanHistory();
  }, []);

  const handleScanCostingFiles = async () => {
    setScanningCosting(true);
    setScanSummary(null);
    try {
      const json = await scanCostingFiles();
      if (!json.success) {
        window.alert(json.error || "Failed to scan costing files.");
        return;
      }
      setScanSummary(json.scanSummary || null);
      loadScanHistory();
    } catch (err) {
      console.error("Failed to scan costing files:", err);
    } finally {
      setScanningCosting(false);
    }
  };

  const handlePushCostingToQueue = async () => {
    setPushingQueue(true);
    setQueueSummary(null);
    try {
      const docketNumbers = queueTestMode
        ? queueTestDockets.split(/[,\n]+/).map(s => s.trim()).filter(Boolean)
        : undefined;
      const json = await pushCostingToQueue({ docketNumbers, testMode: queueTestMode });
      if (!json.success) {
        window.alert(json.error || "Failed to push costing to queue.");
        return;
      }
      setQueueSummary(json.queueSummary || null);
    } catch (err) {
      console.error("Failed to push costing to queue:", err);
    } finally {
      setPushingQueue(false);
    }
  };

  const handleExportExcel = () => {
    const tableHeader = COLUMNS.map(c => `<th style="background-color:#0a2540;color:#ffffff;font-weight:bold;padding:8px;border:1px solid #ddd;">${c.label}</th>`).join("");
    const tableRows = sorted.map(rec => {
      const cells = COLUMNS.map(col => {
        let val: any;
        if (col.key === "LostStillScope") {
          val = getEffectiveLostStillScope(rec, lostStillScopeOverrides);
        } else if (col.key === "rawMaterials") {
          const activeRates = [
            { label: "Al", price: rec.aluminiumPrice },
            { label: "Al Alloy", price: rec.aluminiumAlloyPrice },
            { label: "Cu", price: rec.copperTapePrice },
            { label: "Semicon", price: rec.extrudedSemiconductivePrice },
            { label: "XLPE", price: rec.htXlpePrice },
            { label: "ST-2", price: rec.pvcTypeSt2Price },
            { label: "Steel", price: rec.galvanisedSteelFlatStripPrice },
            { label: "Filler", price: rec.fillerPrice }
          ].filter(m => m.price !== null && m.price !== undefined && m.price !== 0);
          val = activeRates.map(m => `${m.label}: ${m.price}`).join(" | ");
        } else {
          val = (rec as any)[col.key];
        }
        if (val === null || val === undefined) return "<td style='border:1px solid #ddd;padding:8px;'></td>";
        return `<td style='border:1px solid #ddd;padding:8px;'>${String(val)}</td>`;
      }).join("");
      return `<tr>${cells}</tr>`;
    }).join("");

    const excelHtml = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta http-equiv="Content-type" content="text/html;charset=utf-8" />
        <!--[if gte o4 9]>
        <xml>
          <x:ExcelWorkbook>
            <x:ExcelWorksheets>
              <x:ExcelWorksheet>
                <x:Name>Enquiry to Quotation</x:Name>
                <x:WorksheetOptions>
                  <x:DisplayGridlines/>
                </x:WorksheetOptions>
              </x:ExcelWorksheet>
            </x:ExcelWorksheets>
          </x:ExcelWorkbook>
        </xml>
        <![endif]-->
      </head>
      <body>
        <table border="1" style="border-collapse:collapse;">
          <thead><tr>${tableHeader}</tr></thead>
          <tbody>${tableRows}</tbody>
        </table>
      </body>
      </html>
    `;

    const blob = new Blob([excelHtml], { type: "application/vnd.ms-excel" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Enquiry_to_Quotation_Data_${new Date().toISOString().split('T')[0]}.xls`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const pageNumbers = (): (number | "...")[] => {
    if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
    const ps: (number | "...")[] = [1];
    if (page > 3) ps.push("...");
    for (let i = Math.max(2, page - 1); i <= Math.min(totalPages - 1, page + 1); i++) ps.push(i);
    if (page < totalPages - 2) ps.push("...");
    ps.push(totalPages);
    return ps;
  };

  // Sidebar stats
  const totalRecords   = data.length;
  const tenderCount    = data.filter(r => r.tenderPurchase?.toLowerCase().includes("tender")).length;
  const purchaseCount  = data.filter(r => r.tenderPurchase?.toLowerCase().includes("purchase")).length;
  const unclassifiedCount = totalRecords - tenderCount - purchaseCount;
  const withQuotation  = data.filter(r => r.quotationNumber).length;
  const unallocatedActive = (colFilterSelected["allocatedTo"] || []).includes(BLANK);

  return (
    <div className="tender-layout-container">
      {/* ── Sidebar ───────────────────────────────────────────────────── */}
      <aside className="tender-sidebar">
        <div className="tender-sidebar-header">📋 Enquiry to Quotation</div>
        <div className="tender-sidebar-body">

          {/* Stats */}
          <div className="tender-stat-card">
            <div className="tender-stat-label">Total Records</div>
            <div className="tender-stat-value">{totalRecords.toLocaleString()}</div>
            <div className="tender-stat-sub">from Smartsheet</div>
          </div>
          <div className="tender-stat-card">
            <div className="tender-stat-label">Tenders</div>
            <div className="tender-stat-value" style={{ color: "#ff6b6b" }}>{tenderCount.toLocaleString()}</div>
            <div className="tender-stat-sub">incl. Laser Tender</div>
          </div>
          <div className="tender-stat-card">
            <div className="tender-stat-label">Purchases</div>
            <div className="tender-stat-value" style={{ color: "#38ef7d" }}>{purchaseCount.toLocaleString()}</div>
          </div>
          <div className="tender-stat-card">
            <div className="tender-stat-label">Unclassified</div>
            <div className="tender-stat-value" style={{ color: "#ffc857" }}>{unclassifiedCount.toLocaleString()}</div>
            <div className="tender-stat-sub">Budgetary or blank type</div>
          </div>
          <div className="tender-stat-card">
            <div className="tender-stat-label">With Quotation</div>
            <div className="tender-stat-value" style={{ color: "#69b2ff" }}>{withQuotation.toLocaleString()}</div>
          </div>

          {/* Filters */}
          <div className="tender-filter-section">
            <div className="tender-filter-label">Type Filter</div>
            <MultiSelectDropdown
              selected={colFilterSelected["tenderPurchase"] || []}
              options={cascadingOptions["tenderPurchase"] || []}
              // own open-key: "tenderPurchase" is also a table column, sharing it opened both panels
              isOpen={openColDropdown === "tenderPurchase-sidebar"}
              onToggle={v => handleColFilterToggle("tenderPurchase", v)}
              onClear={() => handleColFilterClear("tenderPurchase")}
              onSelectAll={() => {
                setColFilterSelected(prev => ({ ...prev, tenderPurchase: [...(cascadingOptions["tenderPurchase"] || [])] }));
                setPage(1);
              }}
              onToggleOpen={() => setOpenColDropdown(openColDropdown === "tenderPurchase-sidebar" ? null : "tenderPurchase-sidebar")}
              hasActive={(colFilterSelected["tenderPurchase"] || []).length > 0}
            />
          </div>

          <div className="tender-filter-section">
            <div className="tender-filter-label">Party Search</div>
            <input
              className="tender-filter-input"
              type="text"
              placeholder="Search party name..."
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </div>

          {/* Assigned Tenders By Person */}
          <div className="assigned-tenders-section">
            <button
              className="tender-refresh-sidebar-btn"
              onClick={handleAllocateTenders}
              disabled={loading || allocatingTenders}
              style={{ marginBottom: 10 }}
            >
              {allocatingTenders ? "Allocating..." : "Allocate tender"}
            </button>
            <div className="assigned-tenders-title">ASSIGNED TENDERS BY PERSON</div>
            <div
              className={`assigned-tender-card${unallocatedActive ? " active" : ""}`}
              onClick={(e) => handleAllocatedCardClick(BLANK, e)}
              title="Click to filter unallocated"
            >
              <span className="assigned-tender-name">Unallocated</span>
              <span className="assigned-tender-count">{unallocatedCount}</span>
            </div>
            {allocatedToCounts.length === 0 ? (
              <div style={{ fontSize: "11px", color: "rgba(255, 255, 255, 0.45)", fontStyle: "italic", padding: "4px 0" }}>
                {loading ? "Loading assigned persons..." : "No assigned persons found"}
              </div>
            ) : (
              allocatedToCounts.map(({ name, count }) => {
                const isActive = (colFilterSelected["allocatedTo"] || []).includes(name);
                return (
                  <div
                    key={name}
                    className={`assigned-tender-card${isActive ? " active" : ""}`}
                    onClick={(e) => handleAllocatedCardClick(name, e)}
                    title={`Click to filter by ${name}`}
                  >
                    <span className="assigned-tender-name">{name}</span>
                    <span className="assigned-tender-count">{count}</span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="tender-sidebar-footer">
          <button
            className="tender-refresh-sidebar-btn"
            onClick={handleRefresh}
            disabled={loading || syncing}
          >
            {syncing ? "🔄 Syncing..." : "🔄 Refresh Data"}
          </button>
          {/* <button
            className="tender-refresh-sidebar-btn"
            onClick={handleRefreshCosting}
            disabled={loading || costingRefreshing}
            style={{ marginTop: 8 }}
          >
            {costingRefreshing ? "📎 Fetching..." : "📎 Costing from sheet"}
          </button>
          <button
            className="tender-refresh-sidebar-btn"
            onClick={handleScanCostingFiles}
            disabled={loading || scanningCosting}
            style={{ marginTop: 8 }}
          >
            {scanningCosting ? "📁 Scanning..." : "📁 Scan Costing Files"}
          </button>
          <button
            className="tender-refresh-sidebar-btn"
            onClick={handlePushCostingToQueue}
            disabled={loading || pushingQueue || (queueTestMode && queueTestDockets.split(/[,\n]+/).map(s=>s.trim()).filter(Boolean).length===0)}
            style={{ marginTop: 8 }}
          >
            {pushingQueue ? "🚀 Pushing..." : queueTestMode ? "🚀 Push Test Dockets to Queue" : "🚀 Push All to Queue"}
          </button>
          <div style={{ marginTop: 8, background: "rgba(255,255,255,0.06)", padding: 8, borderRadius: 6, border: "1px solid rgba(255,255,255,0.08)" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, fontWeight: 700, color: "#fff", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={queueTestMode}
                onChange={e => setQueueTestMode(e.target.checked)}
                style={{ cursor: "pointer" }}
              />
              Test Mode (selected dockets)
            </label>
            <textarea
              className="tender-filter-input"
              style={{ marginTop: 6, minHeight: 64, fontSize: 11, opacity: queueTestMode ? 1 : 0.5 }}
              placeholder="Enter 4-5 docket numbers, comma or newline separated — e.g. ENQ-20581-25-26, 20275"
              value={queueTestDockets}
              onChange={e => setQueueTestDockets(e.target.value)}
              disabled={!queueTestMode}
            />
            <div style={{ fontSize: 10, color: "rgba(255,255,255,0.5)", marginTop: 4, lineHeight: 1.4 }}>
              Only dockets with non-null Attachment URL will be sent. Include one network (Z:\…) + one Drive/AppSheet https to test both file_type. Toggle OFF to send all.
            </div>
          </div>
          {costingSummary && (
            <div style={{ fontSize: 11, color: "#5f6368", marginTop: 4, textAlign: "center" }}>
              Costing: {costingSummary.matched}/{costingSummary.total} records matched
            </div>
          )}
          {scanSummary && (
            <div style={{ fontSize: 11, color: "#5f6368", marginTop: 4, textAlign: "center" }}>
              Costing Files: {scanSummary.matched}/{scanSummary.scanned} found · {scanSummary.remaining} remaining
            </div>
          )}
          {queueSummary && (
            <div style={{ fontSize: 11, color: "#5f6368", marginTop: 4, textAlign: "center" }}>
              Queue: {queueSummary.published}/{queueSummary.total} logged (publish off) · skipped {queueSummary.skippedParsed} parsed / {queueSummary.skippedNoUrl} no-url
            </div>
          )}
          {scanHistory.length > 0 && (
            <div style={{ marginTop: 10, background: "rgba(255,255,255,0.06)", padding: 8, borderRadius: 6, border: "1px solid rgba(255,255,255,0.08)" }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: "rgba(255,255,255,0.85)", marginBottom: 6 }}>
                COSTING SCAN HISTORY
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {scanHistory.slice(0, 10).map((r: any) => (
                  <div key={r.id} style={{ fontSize: 10, color: "rgba(255,255,255,0.75)", lineHeight: 1.35 }}>
                    <span style={{ opacity: 0.7 }}>
                      {new Date(r.startedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </span>{" "}
                    <span style={{ fontWeight: 700, color: r.status === "error" ? "#ff6b6b" : r.status === "running" ? "#ffd93d" : "#6bffb8" }}>
                      {r.status}
                    </span>
                    {r.source === "nightly" ? (
                      <>
                        {" · "}Net {r.networkCount} · AppSheet {r.appsheetCount}
                        {" · "}none {r.noAttachment} · parsed {r.parsedCount}
                        {" · "}queued {r.queuePublished ?? 0}
                        {(r.queueFailed ?? 0) > 0 ? ` · ${r.queueFailed} q-failed` : ""}
                      </>
                    ) : (
                      <>
                        {" · "}found {r.matched}/{r.scanned}
                        {" · "}{r.notFound} missing{r.failed > 0 ? ` · ${r.failed} failed` : ""}
                      </>
                    )}
                    {typeof r.durationMs === "number" ? ` · ${(r.durationMs / 60000).toFixed(1)} min` : ""}
                  </div>
                ))}
              </div>
            </div>
          )} */}
        </div>
      </aside>

      {/* ── Main Workspace ──────────────────────────────────────────────── */}
      <div className="tender-workspace">
        {/* Header */}
        <header className="tender-top-header">
          <div className="tender-header-brand">
            <h1 className="tender-header-title">LASERPOWER <span>ENQUIRY</span></h1>
            <div className="tender-header-divider" />
            <span className="tender-header-subtitle">Smartsheet Dashboard</span>
          </div>
          <div className="tender-header-actions">
            <button className="clear-filters-btn" onClick={handleClearAllFilters}>
              🧹 Clear Filters
            </button>
            <a
              href="https://app.smartsheet.com/sheets/R95FFRH5rmHhQPqM2Qqxqv5rphRhFGmhqFMfRVC1?view=grid&filterId=2884071246221188"
              target="_blank"
              rel="noopener noreferrer"
              className="clear-filters-btn"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                <polyline points="15 3 21 3 21 9"/>
                <line x1="10" y1="14" x2="21" y2="3"/>
              </svg>
              Smartsheet
            </a>
            <button className="export-excel-btn" onClick={handleExportExcel}>
              📊 Export Excel
            </button>
            {/* <a
              href="http://192.168.0.230:2026/"
              target="_blank"
              rel="noopener noreferrer"
              className="ai-dashboard-btn"
            >
              🤖 AI Dashboard
            </a> */}
          </div>
        </header>

        {/* Body */}
        <main className="tender-body">
          {/* ── Loading ── */}
          {loading && (
            <div className="smartsheet-table-container">
              <div className="smartsheet-state-wrapper">
                <div className="smartsheet-spinner" />
                <span className="smartsheet-state-title">Fetching Smartsheet Data...</span>
                <span className="smartsheet-state-sub">Connecting to Smartsheet API and mapping columns.</span>
              </div>
            </div>
          )}

          {/* ── Error ── */}
          {!loading && error && (
            <div className="smartsheet-table-container">
              <div className="smartsheet-state-wrapper">
                <span className="smartsheet-state-icon">⚠️</span>
                <h3 className="smartsheet-error-title">Failed to Load Tender Data</h3>
                <p className="smartsheet-state-sub">{error.message}</p>
                <div className="smartsheet-error-code">{error.message}</div>
                <button className="smartsheet-retry-btn" onClick={() => window.location.reload()}>
                  Retry Connection
                </button>
              </div>
            </div>
          )}

          {/* ── Data Table ── */}
          {!loading && !error && (
            <div className="smartsheet-table-container">
              {/* Toolbar */}
              <div className="smartsheet-toolbar">
                <div className="smartsheet-toolbar-left">
                  <p className="smartsheet-table-title">Tender Records</p>
                  <span className="smartsheet-record-badge">
                    {filtered.length.toLocaleString()} of {data.length.toLocaleString()} Records
                  </span>
                  <div className="smartsheet-search-container">
                    <span className="smartsheet-search-icon">🔍</span>
                    <input
                      id="smartsheet-global-search"
                      type="text"
                      className="smartsheet-search-input"
                      placeholder="Search all columns..."
                      value={search}
                      onChange={e => { setSearch(e.target.value); setPage(1); }}
                    />
                  </div>
                </div>
              </div>
 
              {/* Table — always rendered so headers stay visible */}
              <>
                  <div className="smartsheet-table-wrapper">
                    <table 
                      className="smartsheet-data-table"
                      style={{ width: COLUMNS.reduce((sum, col) => sum + colWidths[col.key], 0) }}
                    >
                      <thead>
                        <tr>
                          {COLUMNS.map((col, colIdx) => {
                            const key = col.key;
                            const isSticky = colIdx < 2;
                            const leftOffset = colIdx === 0 ? "0px" : (colIdx === 1 ? `${colWidths[COLUMNS[0].key]}px` : undefined);
                            const isDropdownOpen = openColDropdown === key;
                            const selected = colFilterSelected[key] || [];
                            const options = cascadingOptions[key] || [];
                            const searchValue = colSearches[key] || "";
                            const thClassName = [
                              isSticky ? `sticky-column-header sticky-col-${colIdx + 1}` : "",
                              isDropdownOpen ? "th-dropdown-open" : ""
                            ].filter(Boolean).join(" ");

                            const colFilterCommon = {
                              searchValue,
                              onSearchChange: (v: string) => handleColSearchChange(key, v),
                              selected,
                              options,
                              isOpen: isDropdownOpen,
                              onToggleOpen: () => setOpenColDropdown(isDropdownOpen ? null : key),
                              onToggle: (v: string) => handleColFilterToggle(key, v),
                              onClear: () => handleColFilterClear(key),
                              onSelectAll: () => {
                                setColFilterSelected(prev => ({ ...prev, [key]: [...options] }));
                                setPage(1);
                              },
                              panelSearchValue: colPanelSearch[key] || "",
                              onPanelSearchChange: (v: string) => setColPanelSearch(prev => ({ ...prev, [key]: v })),
                            };

                            return (
                              <th
                                key={key}
                                className={thClassName}
                                style={{
                                  width: colWidths[key],
                                  minWidth: colWidths[key],
                                  position: "sticky",
                                  left: leftOffset,
                                  zIndex: isSticky ? 4 : 2,
                                }}
                              >
                                <div className="smartsheet-th-inner" onClick={() => handleSort(key)}>
                                  {col.label}
                                  <span className="smartsheet-sort-icon">
                                    {sortField === key
                                      ? sortDir === "asc" ? "▲" : "▼"
                                      : "⇅"}
                                  </span>
                                </div>
                                <div className="column-filter-container" onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>
                                  {key === "enquiryDate" || key === "quotationDate" ? (
                                    <>
                                      <div className="column-date-filter">
                                        <input
                                          type="date"
                                          className="date-filter-input"
                                          value={key === "enquiryDate" ? enquiryStartDate : quotationStartDate}
                                          onChange={e => {
                                            if (key === "enquiryDate") setEnquiryStartDate(e.target.value);
                                            else setQuotationStartDate(e.target.value);
                                            setPage(1);
                                          }}
                                          title="Start Date"
                                        />
                                        <span className="date-filter-to">to</span>
                                        <input
                                          type="date"
                                          className="date-filter-input"
                                          value={key === "enquiryDate" ? enquiryEndDate : quotationEndDate}
                                          onChange={e => {
                                            if (key === "enquiryDate") setEnquiryEndDate(e.target.value);
                                            else setQuotationEndDate(e.target.value);
                                            setPage(1);
                                          }}
                                          title="End Date"
                                        />
                                        {((key === "enquiryDate" && (enquiryStartDate || enquiryEndDate)) || (key === "quotationDate" && (quotationStartDate || quotationEndDate))) && (
                                          <button
                                            className="date-filter-clear-btn"
                                            onClick={() => {
                                              if (key === "enquiryDate") { setEnquiryStartDate(""); setEnquiryEndDate(""); }
                                              else { setQuotationStartDate(""); setQuotationEndDate(""); }
                                              setPage(1);
                                            }}
                                            title="Clear date filter"
                                          >
                                            ✕
                                          </button>
                                        )}
                                      </div>
                                      <ColumnFilter {...colFilterCommon} placeholder="Search..." />
                                    </>
                                  ) : key === "proposedQty" ? (
                                    <>
                                      <div className="filter-row">
                                        <input
                                          type="number"
                                          placeholder="Min"
                                          className="col-price-filter-input"
                                          value={qtyMin}
                                          onChange={e => { setQtyMin(e.target.value); setPage(1); }}
                                          title="Tender Qty Min"
                                        />
                                        <span className="filter-row-dash">-</span>
                                        <input
                                          type="number"
                                          placeholder="Max"
                                          className="col-price-filter-input"
                                          value={qtyMax}
                                          onChange={e => { setQtyMax(e.target.value); setPage(1); }}
                                          title="Tender Qty Max"
                                        />
                                      </div>
                                      <ColumnFilter {...colFilterCommon} placeholder="Search..." />
                                    </>
                                  ) : key === "rawMaterials" ? (
                                    <>
                                      <div className="column-raw-materials-filter">
                                        <div className="filter-row">
                                          <span className="filter-row-label">Al:</span>
                                          <input
                                            type="number"
                                            placeholder="Min"
                                            className="col-price-filter-input"
                                            value={alMin}
                                            onChange={e => { setAlMin(e.target.value); setPage(1); }}
                                            title="Aluminium Min"
                                          />
                                          <span className="filter-row-dash">-</span>
                                          <input
                                            type="number"
                                            placeholder="Max"
                                            className="col-price-filter-input"
                                            value={alMax}
                                            onChange={e => { setAlMax(e.target.value); setPage(1); }}
                                            title="Aluminium Max"
                                          />
                                        </div>
                                        <div className="filter-row" style={{ marginTop: "4px" }}>
                                          <span className="filter-row-label">Cu:</span>
                                          <input
                                            type="number"
                                            placeholder="Min"
                                            className="col-price-filter-input"
                                            value={cuMin}
                                            onChange={e => { setCuMin(e.target.value); setPage(1); }}
                                            title="Copper Min"
                                          />
                                          <span className="filter-row-dash">-</span>
                                          <input
                                            type="number"
                                            placeholder="Max"
                                            className="col-price-filter-input"
                                            value={cuMax}
                                            onChange={e => { setCuMax(e.target.value); setPage(1); }}
                                            title="Copper Max"
                                          />
                                        </div>
                                      </div>
                                      <ColumnFilter {...colFilterCommon} placeholder="Search..." />
                                    </>
                                  ) : (
                                    <ColumnFilter {...colFilterCommon} placeholder="Search..." />
                                  )}
                                </div>
                                <div
                                  className="col-resize-handle"
                                  onMouseDown={e => handleResizeStart(e, key)}
                                />
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {paginated.length === 0 ? (
                          <tr>
                            <td
                              colSpan={COLUMNS.length}
                              style={{
                                textAlign: "center",
                                padding: "48px 20px",
                                color: "rgba(0,0,0,0.4)",
                                fontSize: "13px",
                                fontWeight: 500,
                              }}
                            >
                              📭&nbsp; No matching records found. Try adjusting your filters.
                            </td>
                          </tr>
                        ) : paginated.map((row, idx) => (
                          <tr key={pageStart + idx} className="smartsheet-row">
                            {/* Enquiry Date */}
                            <td
                              className="sticky-body-cell sticky-col-1"
                              style={{
                                left: "0px",
                                width: colWidths["enquiryDate"],
                                minWidth: colWidths["enquiryDate"],
                                maxWidth: colWidths["enquiryDate"],
                                cursor: "pointer"
                              }}
                              onClick={() => { setSelectedTender(row); setSheetOpen(true); }}
                              title="Click to view details"
                            >
                              {row.enquiryDate
                                ? <span className="enquiry-date-badge">{formatDate(row.enquiryDate)}</span>
                                : <span className="smartsheet-null-cell">—</span>}
                            </td>
                            {/* Party Name */}
                            <td
                              className="sticky-body-cell sticky-col-2"
                              title={row.partyName ?? undefined}
                              style={{
                                left: `${colWidths["enquiryDate"]}px`,
                                width: colWidths["partyName"],
                                minWidth: colWidths["partyName"],
                                maxWidth: colWidths["partyName"]
                              }}
                            >
                              {row.partyName ?? <span className="smartsheet-null-cell">—</span>}
                            </td>
                            {/* Docket Number */}
                            <td style={{ fontFamily: "monospace", fontWeight: 600, color: "#0a2540" }}>
                              {row.docketNumber ?? <span className="smartsheet-null-cell">—</span>}
                            </td>
                            {/* Location / Utility */}
                            <td title={row.utility ?? undefined}>
                              {row.utility ?? <span className="smartsheet-null-cell">—</span>}
                            </td>
                            {/* Quotation Number */}
                            <td style={{ fontFamily: "monospace" }}>
                              {row.quotationNumber ?? <span className="smartsheet-null-cell">—</span>}
                            </td>
                            {/* Contract Number */}
                            <td style={{ fontFamily: "monospace", fontWeight: 600, color: "#0a2540" }} title={row.contractNo ?? undefined}>
                              {row.contractNo ? (
                                row.contractNo.includes(",") ? (
                                  <div className="tender-item-stack" style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                                    {row.contractNo.split(",").map((c) => c.trim()).filter(Boolean).map((c, i) => (
                                      <span key={i} style={{ display: "inline-block", background: "#e8f0fe", padding: "1px 5px", borderRadius: "3px", border: "1px solid #d2e3fc", fontSize: "11px", width: "fit-content" }}>{c}</span>
                                    ))}
                                  </div>
                                ) : row.contractNo
                              ) : <span className="smartsheet-null-cell">—</span>}
                            </td>
                            {/* Lost / Still Scope */}
                            <td style={{ textAlign: "center" }}>
                              {(() => {
                                const awarded = !!(row.contractNo && row.contractNo.trim() !== "");
                                const effective = getEffectiveLostStillScope(row, lostStillScopeOverrides);
                                if (awarded) {
                                  return <span className="purchase-type-badge purchase" style={{ background: "#e6f4ea", color: "#137333", borderColor: "#b7e1c0" }}>Awarded</span>;
                                }
                                return (
                                  <div style={{ display: "flex", gap: 4, justifyContent: "center", alignItems: "center" }}>
                                    <button
                                      className={`ra-toggle-btn ${effective === "Lost" ? "ra-no" : "ra-inactive"}`}
                                      aria-pressed={effective === "Lost"}
                                      disabled={!!savingLostStillScope[row.docketNumber!]}
                                      onClick={() => row.docketNumber && handleSaveLostStillScope(row.docketNumber, effective === "Lost" ? null : "Lost")}
                                    >{effective === "Lost" ? "✓ Lost" : "Lost"}</button>
                                    <button
                                      className={`ra-toggle-btn ${effective === "Still Scope" ? "ra-yes" : "ra-inactive"}`}
                                      aria-pressed={effective === "Still Scope"}
                                      disabled={!!savingLostStillScope[row.docketNumber!]}
                                      onClick={() => row.docketNumber && handleSaveLostStillScope(row.docketNumber, effective === "Still Scope" ? null : "Still Scope")}
                                    >{effective === "Still Scope" ? "✓ Still Scope" : "Still Scope"}</button>
                                    {!!savingLostStillScope[row.docketNumber!] && <span style={{ fontSize: 10, color: "#999" }}>...</span>}
                                  </div>
                                );
                              })()}
                            </td>
                            {/* Quotation Date */}
                            <td>
                              {row.quotationDate
                                ? <span className="enquiry-date-badge">{formatDate(row.quotationDate)}</span>
                                : <span className="smartsheet-null-cell">—</span>}
                            </td>
                            {/* Account Holder */}
                            <td>
                              {row.accountHolder ?? <span className="smartsheet-null-cell">—</span>}
                            </td>
                            {/* Allocated To */}
                            <td>
                              {(() => {
                                const assignedTo = row.docketNumber && allocatedToOverrides.hasOwnProperty(row.docketNumber)
                                  ? allocatedToOverrides[row.docketNumber]
                                  : row.allocatedTo;
                                const isAssigned = !!assignedTo?.trim();
                                return (
                                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                    <select
                                      className="allocated-to-select"
                                      value={assignedTo ?? ""}
                                      disabled={isAssigned || !row.docketNumber || !!savingAllocated[row.docketNumber]}
                                      onChange={e => row.docketNumber && handleAssignAllocatedTo(row.docketNumber, e.target.value)}
                                      aria-label={`Allocate ${row.docketNumber || "tender"}`}
                                      title={isAssigned ? "Assignment is permanent" : "Select an assignee"}
                                    >
                                      <option value="">Select assignee</option>
                                      {assignedTo && !assigneeNames.includes(assignedTo) && <option value={assignedTo}>{assignedTo}</option>}
                                      {assigneeNames.map((name) => <option key={name} value={name}>{name}</option>)}
                                    </select>
                                    {savingAllocated[row.docketNumber || ""] && (
                                      <span style={{ fontSize: 10, color: "#999" }}>...</span>
                                    )}
                                  </div>
                                );
                              })()}
                            </td>
                            {/* Status */}
                            <td
                              className="col-status"
                              style={{
                                width: colWidths["status"],
                                minWidth: colWidths["status"],
                                maxWidth: colWidths["status"],
                              }}
                            >
                              {editingStatus === row.docketNumber ? (
                                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                  <input
                                    type="text"
                                    className="allocated-edit-input"
                                    value={editStatusValue}
                                    autoFocus
                                    onChange={e => setEditStatusValue(e.target.value)}
                                    onBlur={() => row.docketNumber && handleSaveStatus(row.docketNumber)}
                                    onKeyDown={e => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        (e.target as HTMLInputElement).blur();
                                      } else if (e.key === "Escape") {
                                        setEditingStatus(null);
                                      }
                                    }}
                                  />
                                  {savingStatus[row.docketNumber!] && (
                                    <span style={{ fontSize: 10, color: "#999" }}>...</span>
                                  )}
                                </div>
                              ) : (
                                <div
                                  className="allocated-to-display"
                                  onClick={() => {
                                    if (!row.docketNumber || savingStatus[row.docketNumber]) return;
                                    setEditingStatus(row.docketNumber);
                                    setEditStatusValue(
                                      row.docketNumber && statusOverrides.hasOwnProperty(row.docketNumber)
                                        ? statusOverrides[row.docketNumber] ?? ""
                                        : row.status ?? ""
                                    );
                                  }}
                                  title="Click to edit"
                                >
                                  <span className="status-text status-scroll-wrap">
                                    {row.docketNumber && statusOverrides.hasOwnProperty(row.docketNumber)
                                      ? statusOverrides[row.docketNumber] ?? <span className="smartsheet-null-cell">—</span>
                                      : row.status ?? <span className="smartsheet-null-cell">—</span>}
                                  </span>
                                  {!savingStatus[row.docketNumber!] && (
                                    <span className="allocated-edit-icon">✎</span>
                                  )}
                                </div>
                              )}
                            </td>
                            {/* Email Id */}
                            <td
                              style={{
                                width: colWidths["emailId"],
                                minWidth: colWidths["emailId"],
                                maxWidth: colWidths["emailId"],
                              }}
                            >
                              {editingEmailId === row.docketNumber ? (
                                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                  <input
                                    type="text"
                                    className="allocated-edit-input"
                                    value={editEmailIdValue}
                                    autoFocus
                                    onChange={e => setEditEmailIdValue(e.target.value)}
                                    onBlur={() => row.docketNumber && handleSaveEmailId(row.docketNumber)}
                                    onKeyDown={e => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        (e.target as HTMLInputElement).blur();
                                      } else if (e.key === "Escape") {
                                        setEditingEmailId(null);
                                      }
                                    }}
                                  />
                                  {savingEmailId[row.docketNumber!] && (
                                    <span style={{ fontSize: 10, color: "#999" }}>...</span>
                                  )}
                                </div>
                              ) : (
                                <div
                                  className="allocated-to-display"
                                  onClick={() => {
                                    if (!row.docketNumber || savingEmailId[row.docketNumber]) return;
                                    setEditingEmailId(row.docketNumber);
                                    setEditEmailIdValue(
                                      row.docketNumber && emailIdOverrides.hasOwnProperty(row.docketNumber)
                                        ? emailIdOverrides[row.docketNumber] ?? ""
                                        : row.emailId ?? ""
                                    );
                                  }}
                                  title="Click to edit"
                                >
                                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
                                    {row.docketNumber && emailIdOverrides.hasOwnProperty(row.docketNumber)
                                      ? emailIdOverrides[row.docketNumber] ?? <span className="smartsheet-null-cell">—</span>
                                      : row.emailId ?? <span className="smartsheet-null-cell">—</span>}
                                  </span>
                                  {!savingEmailId[row.docketNumber!] && (
                                    <span className="allocated-edit-icon">✎</span>
                                  )}
                                </div>
                              )}
                            </td>
                            {/* Email Subject Line */}
                            <td
                              style={{
                                width: colWidths["emailSubjectLine"],
                                minWidth: colWidths["emailSubjectLine"],
                                maxWidth: colWidths["emailSubjectLine"],
                                whiteSpace: "normal",
                                wordBreak: "break-word",
                                overflowWrap: "anywhere",
                              }}
                            >
                              {editingEmailSubject === row.docketNumber ? (
                                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                  <input
                                    type="text"
                                    className="allocated-edit-input"
                                    value={editEmailSubjectValue}
                                    autoFocus
                                    onChange={e => setEditEmailSubjectValue(e.target.value)}
                                    onBlur={() => row.docketNumber && handleSaveEmailSubject(row.docketNumber)}
                                    onKeyDown={e => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        (e.target as HTMLInputElement).blur();
                                      } else if (e.key === "Escape") {
                                        setEditingEmailSubject(null);
                                      }
                                    }}
                                  />
                                  {savingEmailSubject[row.docketNumber!] && (
                                    <span style={{ fontSize: 10, color: "#999" }}>...</span>
                                  )}
                                </div>
                              ) : (
                                <div
                                  className="allocated-to-display"
                                  onClick={() => {
                                    if (!row.docketNumber || savingEmailSubject[row.docketNumber]) return;
                                    setEditingEmailSubject(row.docketNumber);
                                    setEditEmailSubjectValue(
                                      row.docketNumber && emailSubjectOverrides.hasOwnProperty(row.docketNumber)
                                        ? emailSubjectOverrides[row.docketNumber] ?? ""
                                        : row.emailSubjectLine ?? ""
                                    );
                                  }}
                                  title="Click to edit"
                                >
                                  <span style={{ flex: 1, minWidth: 0 }}>
                                    {row.docketNumber && emailSubjectOverrides.hasOwnProperty(row.docketNumber)
                                      ? emailSubjectOverrides[row.docketNumber] ?? <span className="smartsheet-null-cell">—</span>
                                      : row.emailSubjectLine ?? <span className="smartsheet-null-cell">—</span>}
                                  </span>
                                  {!savingEmailSubject[row.docketNumber!] && (
                                    <span className="allocated-edit-icon">✎</span>
                                  )}
                                </div>
                              )}
                            </td>
                            {/* Contact No */}
                            <td
                              style={{
                                width: colWidths["contactNo"],
                                minWidth: colWidths["contactNo"],
                                maxWidth: colWidths["contactNo"],
                              }}
                            >
                              {editingContactNo === row.docketNumber ? (
                                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                  <input
                                    type="text"
                                    className="allocated-edit-input"
                                    value={editContactValue}
                                    autoFocus
                                    onChange={e => setEditContactValue(e.target.value)}
                                    onBlur={() => row.docketNumber && handleSaveContactNo(row.docketNumber)}
                                    onKeyDown={e => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        (e.target as HTMLInputElement).blur();
                                      } else if (e.key === "Escape") {
                                        setEditingContactNo(null);
                                      }
                                    }}
                                  />
                                  {savingContact[row.docketNumber!] && (
                                    <span style={{ fontSize: 10, color: "#999" }}>...</span>
                                  )}
                                </div>
                              ) : (
                                <div
                                  className="allocated-to-display"
                                  onClick={() => {
                                    if (!row.docketNumber || savingContact[row.docketNumber]) return;
                                    setEditingContactNo(row.docketNumber);
                                    setEditContactValue(
                                      row.docketNumber && contactNoOverrides.hasOwnProperty(row.docketNumber)
                                        ? contactNoOverrides[row.docketNumber] ?? ""
                                        : row.contactNo ?? ""
                                    );
                                  }}
                                  title="Click to edit"
                                >
                                  {row.docketNumber && contactNoOverrides.hasOwnProperty(row.docketNumber)
                                    ? contactNoOverrides[row.docketNumber] ?? <span className="smartsheet-null-cell">—</span>
                                    : row.contactNo ?? <span className="smartsheet-null-cell">—</span>}
                                  {!savingContact[row.docketNumber!] && (
                                    <span className="allocated-edit-icon">✎</span>
                                  )}
                                </div>
                              )}
                            </td>
                            {/* Reverse Auction */}
                            <td>
                              {(() => {
                                const effectiveVal = row.docketNumber && reverseAuctionOverrides.hasOwnProperty(row.docketNumber)
                                  ? reverseAuctionOverrides[row.docketNumber]
                                  : row.reverseAuctionApplicable;
                                return (
                                  <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                                    <button
                                      className={`ra-toggle-btn ${effectiveVal === "yes" ? "ra-yes" : "ra-inactive"}`}
                                      disabled={savingReverseAuction[row.docketNumber!]}
                                      onClick={() => row.docketNumber && handleSaveReverseAuction(row.docketNumber, effectiveVal === "yes" ? null : "yes")}
                                    >
                                      Yes
                                    </button>
                                    <button
                                      className={`ra-toggle-btn ${effectiveVal === "no" ? "ra-no" : "ra-inactive"}`}
                                      disabled={savingReverseAuction[row.docketNumber!]}
                                      onClick={() => row.docketNumber && handleSaveReverseAuction(row.docketNumber, effectiveVal === "no" ? null : "no")}
                                    >
                                      No
                                    </button>
                                    {savingReverseAuction[row.docketNumber!] && (
                                      <span style={{ fontSize: 10, color: "#999" }}>...</span>
                                    )}
                                  </div>
                                );
                              })()}
                            </td>
                            {/* CVA Value */}
                            <td className="col-cva-value" style={{ textAlign: "center" }}>
                              {(() => {
                                if (!row.cvaValue) return <span className="smartsheet-null-cell">—</span>;
                                const parts = row.cvaValue.split(/\n+/).map(p => p.trim()).filter(Boolean);
                                if (parts.length > 0) {
                                  return (
                                    <div className="tender-item-stack" style={{ display: "flex", flexDirection: "column", gap: "4px", alignItems: "center" }}>
                                      {parts.map((part, pIdx) => (
                                        <span className="tender-item-name-tag" key={pIdx} style={{ display: "inline-block", background: "#f1f3f4", padding: "2px 6px", borderRadius: "4px", fontSize: "11px", border: "1px solid #dadce0", width: "fit-content", color: "#202124" }}>
                                          {part}
                                        </span>
                                      ))}
                                    </div>
                                  );
                                }
                                return row.cvaValue;
                              })()}
                            </td>
                            {/* Tender Purchase */}
                            <td>
                              {row.tenderPurchase
                                ? <span className={`purchase-type-badge ${purchaseBadgeClass(row.tenderPurchase)}`}>
                                    {row.tenderPurchase}
                                  </span>
                                : <span className="smartsheet-null-cell">—</span>}
                            </td>
                            {/* Item Name */}
                            <td className="col-item-name text-pre-line" title={row.proposedErpItemName ?? undefined}>
                              {(() => {
                                if (!row.proposedErpItemName) return <span className="smartsheet-null-cell">—</span>;
                                const parts = row.proposedErpItemName.split(/\n+/).map(p => p.trim()).filter(Boolean);
                                if (parts.length > 0) {
                                  return (
                                    <div className="tender-item-stack" style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                                      {parts.map((part, pIdx) => (
                                        <span className="tender-item-name-tag" key={pIdx} style={{ display: "inline-block", background: "#f1f3f4", padding: "2px 6px", borderRadius: "4px", fontSize: "11px", border: "1px solid #dadce0", width: "fit-content", color: "#202124" }}>
                                          {part}
                                        </span>
                                      ))}
                                    </div>
                                  );
                                }
                                return row.proposedErpItemName;
                              })()}
                            </td>
                            {/* Tender Qty */}
                            <td className="col-tender-qty text-pre-line">
                              {(() => {
                                if (!row.proposedQty) return <span className="smartsheet-null-cell">—</span>;
                                const parts = row.proposedQty.split(/[\n,;]+/).map(p => p.trim()).filter(Boolean);
                                if (parts.length > 0) {
                                  return (
                                    <div className="tender-qty-stack" style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                                      {parts.map((part, pIdx) => (
                                        <span className="tender-qty-item" key={pIdx} style={{ display: "inline-block", background: "#f1f3f4", padding: "2px 6px", borderRadius: "4px", fontSize: "11px", border: "1px solid #dadce0", width: "fit-content", color: "#202124" }}>
                                          {part}
                                        </span>
                                      ))}
                                    </div>
                                  );
                                }
                                return row.proposedQty;
                              })()}
                            </td>
                            {/* Attachment */}
                            <td style={{ textAlign: "center" }}>
                              {row.attachmentUrl ? (
                                <a
                                  href={`/api/costing/download?docket=${encodeURIComponent(row.docketNumber || "")}`}
                                  className="table-attachment-btn"
                                  title="Open / Download Costing File"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  style={{ padding: "4px 8px", background: "#e8f0fe", color: "#1a73e8", border: "1px solid #d2e3fc", borderRadius: "4px", fontSize: "11px", fontWeight: 600, cursor: "pointer", textDecoration: "none", display: "inline-block" }}
                                >
                                  📎 Costing
                                </a>
                              ) : !isAdmin && (
                                <span className="smartsheet-null-cell">—</span>
                              )}
                              {isAdmin && row.docketNumber && (() => {
                                const docket = row.docketNumber;
                                const st = costingState[docket] ?? "";
                                return (
                                  <div style={{ marginTop: 4 }}>
                                    <button type="button" onClick={() => handleDraftCosting(docket)} disabled={st === "running"}
                                      style={{ padding: "4px 8px", background: "#fff4e5", color: "#b45309", border: "1px solid #fcd9a8", borderRadius: "4px", fontSize: "11px", fontWeight: 600, cursor: "pointer" }}>
                                      {st === "running" ? "Generating..." : "⚙ Draft costing"}
                                    </button>
                                    {st && st !== "running" && <div role="alert" style={{ color: "#c62828", fontSize: 11, marginTop: 2, whiteSpace: "normal" }}>{st}</div>}
                                  </div>
                                );
                              })()}
                            </td>
                            {/* Price Basis */}
                            <td style={{ textAlign: "center" }}>
                              {row.priceBasis ? (
                                <span className="purchase-type-badge purchase" style={{ textTransform: "capitalize" }}>
                                  {row.priceBasis}
                                </span>
                              ) : (
                                <span className="smartsheet-null-cell">—</span>
                              )}
                            </td>
                            {/* Raw Materials */}
                            <td>
                              {(() => {
                                const activeRates = [
                                  { label: "Al", price: row.aluminiumPrice },
                                  { label: "Al Alloy", price: row.aluminiumAlloyPrice },
                                  { label: "Cu", price: row.copperTapePrice },
                                  { label: "Semicon", price: row.extrudedSemiconductivePrice },
                                  { label: "XLPE", price: row.htXlpePrice },
                                  { label: "ST-2", price: row.pvcTypeSt2Price },
                                  { label: "Steel", price: row.galvanisedSteelFlatStripPrice },
                                  { label: "Filler", price: row.fillerPrice }
                                ].filter(m => m.price !== null && m.price !== undefined && m.price !== 0);

                                return activeRates.length > 0 ? (
                                  <div className="raw-materials-grid" style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "2px", fontSize: "10px" }}>
                                    {activeRates.map(m => (
                                      <div className="material-rate-tag" key={m.label} title={`${m.label}: ₹${m.price}/kg`} style={{ background: "#f1f3f4", padding: "2px 4px", borderRadius: "3px", border: "1px solid #dadce0" }}>
                                        <span className="mat-lbl" style={{ fontWeight: 600, color: "#5f6368" }}>{m.label}:</span>
                                        <span className="mat-val" style={{ marginLeft: "2px", color: "#202124" }}>₹{m.price}</span>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="smartsheet-null-cell">—</span>
                                );
                              })()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Footer */}
                  <div className="smartsheet-table-footer">
                    <div className="smartsheet-footer-left">
                      <span>Rows per page:</span>
                      <select
                        className="smartsheet-rows-select"
                        value={pageSize}
                        onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}
                      >
                        {PAGE_SIZE_OPTIONS.map(n => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </div>
                    <div className="smartsheet-footer-center">
                      {pageStart + 1}–{Math.min(pageStart + pageSize, sorted.length)} of {sorted.length}
                    </div>
                    <div className="smartsheet-pagination">
                      <button className="smartsheet-page-btn" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}>‹</button>
                      {pageNumbers().map((p, i) =>
                        p === "..." ? (
                          <span key={`e${i}`} style={{ padding: "0 4px", color: "#5f6368", fontSize: 12 }}>…</span>
                        ) : (
                          <button key={p} className={`smartsheet-page-btn${page === p ? " active" : ""}`} onClick={() => setPage(p as number)}>{p}</button>
                        )
                      )}
                      <button className="smartsheet-page-btn" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}>›</button>
                    </div>
                  </div>
                </>
            </div>
          )}
        </main>

        {/* Detail Sheet */}
        {selectedTender && (
          <TenderDetailSheet
            open={sheetOpen}
            tender={selectedTender}
            onClose={() => setSheetOpen(false)}
            effectiveAllocatedTo={
              selectedTender.docketNumber && allocatedToOverrides.hasOwnProperty(selectedTender.docketNumber)
                ? allocatedToOverrides[selectedTender.docketNumber]
                : selectedTender.allocatedTo
            }
            effectiveStatus={
              selectedTender.docketNumber && statusOverrides.hasOwnProperty(selectedTender.docketNumber)
                ? statusOverrides[selectedTender.docketNumber]
                : selectedTender.status
            }
            effectiveContactNo={
              selectedTender.docketNumber && contactNoOverrides.hasOwnProperty(selectedTender.docketNumber)
                ? contactNoOverrides[selectedTender.docketNumber]
                : selectedTender.contactNo ?? null
            }
            effectiveReverseAuction={
              selectedTender.docketNumber && reverseAuctionOverrides.hasOwnProperty(selectedTender.docketNumber)
                ? reverseAuctionOverrides[selectedTender.docketNumber]
                : selectedTender.reverseAuctionApplicable ?? null
            }
            effectiveEmailId={
              selectedTender.docketNumber && emailIdOverrides.hasOwnProperty(selectedTender.docketNumber)
                ? emailIdOverrides[selectedTender.docketNumber]
                : selectedTender.emailId ?? null
            }
            effectiveEmailSubjectLine={
              selectedTender.docketNumber && emailSubjectOverrides.hasOwnProperty(selectedTender.docketNumber)
                ? emailSubjectOverrides[selectedTender.docketNumber]
                : selectedTender.emailSubjectLine ?? null
            }
            effectiveLostStillScope={getEffectiveLostStillScope(selectedTender, lostStillScopeOverrides)}
            savingAllocated={selectedTender.docketNumber ? !!savingAllocated[selectedTender.docketNumber] : false}
            savingStatus={selectedTender.docketNumber ? !!savingStatus[selectedTender.docketNumber] : false}
            savingContact={selectedTender.docketNumber ? !!savingContact[selectedTender.docketNumber] : false}
            savingEmailId={selectedTender.docketNumber ? !!savingEmailId[selectedTender.docketNumber] : false}
            savingEmailSubject={selectedTender.docketNumber ? !!savingEmailSubject[selectedTender.docketNumber] : false}
            savingReverseAuction={selectedTender.docketNumber ? !!savingReverseAuction[selectedTender.docketNumber] : false}
            savingLostStillScope={selectedTender.docketNumber ? !!savingLostStillScope[selectedTender.docketNumber] : false}
            allocatedToOptions={assigneeNames}
            onSaveAllocatedTo={val => {
              if (selectedTender.docketNumber) handleAssignAllocatedTo(selectedTender.docketNumber, val);
            }}
            onSaveStatus={async val => {
              if (!selectedTender.docketNumber) return;
              const dn = selectedTender.docketNumber;
              if (savingStatus[dn]) return;
              setSavingStatus(prev => ({ ...prev, [dn]: true }));
              try {
                const json = await updateTenderStatus(dn, val || null);
                if (json.success) setStatusOverrides(prev => ({ ...prev, [dn]: val }));
                else window.alert(json.error || "Could not save the change.");
              } finally {
                setSavingStatus(prev => ({ ...prev, [dn]: false }));
              }
            }}
            onSaveContactNo={async val => {
              if (!selectedTender.docketNumber) return;
              const dn = selectedTender.docketNumber;
              if (savingContact[dn]) return;
              setSavingContact(prev => ({ ...prev, [dn]: true }));
              try {
                const json = await updateTenderContactNo(dn, val || null);
                if (json.success) setContactNoOverrides(prev => ({ ...prev, [dn]: val }));
                else window.alert(json.error || "Could not save the change.");
              } finally {
                setSavingContact(prev => ({ ...prev, [dn]: false }));
              }
            }}
            onSaveEmailId={async val => {
              if (!selectedTender.docketNumber) return;
              const dn = selectedTender.docketNumber;
              if (savingEmailId[dn]) return;
              setSavingEmailId(prev => ({ ...prev, [dn]: true }));
              try {
                const json = await updateTenderEmailId(dn, val || null);
                if (json.success) setEmailIdOverrides(prev => ({ ...prev, [dn]: val }));
                else window.alert(json.error || "Could not save the change.");
              } finally {
                setSavingEmailId(prev => ({ ...prev, [dn]: false }));
              }
            }}
            onSaveEmailSubjectLine={async val => {
              if (!selectedTender.docketNumber) return;
              const dn = selectedTender.docketNumber;
              if (savingEmailSubject[dn]) return;
              setSavingEmailSubject(prev => ({ ...prev, [dn]: true }));
              try {
                const json = await updateTenderEmailSubjectLine(dn, val || null);
                if (json.success) setEmailSubjectOverrides(prev => ({ ...prev, [dn]: val }));
                else window.alert(json.error || "Could not save the change.");
              } finally {
                setSavingEmailSubject(prev => ({ ...prev, [dn]: false }));
              }
            }}
            onSaveReverseAuction={(val: string | null) => {
              if (!selectedTender.docketNumber) return;
              handleSaveReverseAuction(selectedTender.docketNumber!, val);
            }}
            onSaveLostStillScope={(val: string | null) => {
              if (!selectedTender.docketNumber) return;
              handleSaveLostStillScope(selectedTender.docketNumber!, val);
            }}
          />
        )}

        {/* Footer status bar */}
        <footer className="tender-status-bar">
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 5, color: "#137333" }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", backgroundColor: "#34a853", display: "inline-block", animation: "blink 1.5s infinite" }} />
              <span>SMARTSHEET LIVE</span>
            </div>
          </div>
          <div style={{ color: "#0a2540", textTransform: "uppercase", fontWeight: 700 }}>
            LASERPOWER ENQUIRY SMARTSHEET PIPELINE
          </div>
          <div style={{ display: "flex", gap: 12 }}>
            <span style={{ backgroundColor: "#e1e6eb", color: "#0a2540", padding: "2px 6px", borderRadius: 4, fontWeight: 700 }}>
              LASERPOWER ERP V2.1 PRO
            </span>
          </div>
        </footer>
      </div>
    </div>
  );
};

export default TenderDashboardPage;
