"use client";

/** One SuperProcure bulk upload file per account: the ready rows only, and only the upload columns.
 *  Rows are [account, check, company, REQ NO, ...upload columns]. Nothing is posted from here. */
export function BulkUploadButtons({ headers, rows }: { headers: string[]; rows: string[][] }) {
  const ready = rows.filter(r => r[1].startsWith("Ready"));
  const accounts = [...new Set(ready.map(r => r[0]))];
  const download = async (account: string) => {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([headers, ...ready.filter(r => r[0] === account).map(r => r.slice(4))]), "Data");
    XLSX.writeFile(wb, `Bulk upload ${account}.xlsx`);
  };
  return (
    <div className="flex flex-wrap items-center gap-2" style={{ padding: "8px 0" }}>
      {accounts.map(a => (
        <button key={a} type="button" className="smartsheet-page-btn" onClick={() => download(a)}>
          Bulk upload file: {a} ({ready.filter(r => r[0] === a).length})
        </button>
      ))}
      <span>Auction settings in SuperProcure: date today, start 10 minutes after posting, interval 1, duration 60.</span>
    </div>
  );
}
