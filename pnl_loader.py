import pandas as pd
import os
import re
import sys
from collections import defaultdict
import psycopg2
from psycopg2.extras import execute_values
 
# ==========================================
# CONFIG
# ==========================================
 
FOLDERS = [
    r"C:\Users\Geethapriya\Documents\pnl-dashboard\Pnl dump\2025 P&L",
    r"C:\Users\Geethapriya\Documents\pnl-dashboard\Pnl dump\2026 P&L",
]
 
DB_CONFIG = {
    "host":     "localhost",
    "port":     5433,
    "dbname":   "pnl_dashboard_db",
    "user":     "postgres",
    "password": "abc123",
}
 
TABLE_NAME   = "pnl_data_full"
TARGET_SHEET = "TSI"
MAPPING_FILE = r"C:\Users\sandhika\Downloads\PNL_dashboard_input.xlsx"
 
MONTH_MAP = {
    "JAN": 1, "FEB": 2,  "MAR": 3,  "APR": 4,
    "MAY": 5, "JUN": 6,  "JUL": 7,  "AUG": 8,
    "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12
}
 
# ==========================================
# SUBTOTAL ROWS — store only FIRST occurrence
# ==========================================
 
SUBTOTAL_REVENUE_ITEMS = {
    "Gross Revenue","License Revenue","Professional Services Revenue",
    "Maintenance and other recurring revenue","Hardware & Other Revenue",
    "Flowthrough Revenue","Intercompany Sales",
    "Net Revenue","License NR","Professional Service NR",
    "Maintenance NR","Hardware & Other NR","Flowthrough NR","Intercompany NR",
    "Maintenance Net Revenue",
    "Cost of Sales","License COGS","PS COGS","Maintenance COGS",
    "Hardware & Other COGS","Flowthrough Costs","Intercompany COGS",
    "Total OPEX","Professional Services","Maintenance",
    "Research & Development","Sales & Marketing",
    "General & Administration","Depreciation","Intercompany Expenses",
    "Total Headcount",
}
 
SUBTOTAL_MAPPING = {
    "Gross Revenue":                           ("Revenue",    "Gross Revenue",   "Gross Revenue"),
    "License Revenue":                         ("Revenue",    "Gross Revenue",   "License Revenue"),
    "Professional Services Revenue":           ("Revenue",    "Gross Revenue",   "Professional Revenue"),
    "Maintenance and other recurring revenue": ("Revenue",    "Gross Revenue",   "Maintenance and other recurring revenue"),
    "Hardware & Other Revenue":                ("Revenue",    "Gross Revenue",   "Hardware & Other Revenue"),
    "Flowthrough Revenue":                     ("Revenue",    "Gross Revenue",   "Flowthrough Revenue"),
    "Intercompany Sales":                      ("Revenue",    "Gross Revenue",   "Intercompany Sales"),
    "Net Revenue":                             ("Revenue",    "Net Revenue",     "Net Revenue"),
    "License NR":                              ("Revenue",    "Net Revenue",     "License NR"),
    "Professional Service NR":                 ("Revenue",    "Net Revenue",     "Professional Service NR"),
    "Maintenance NR":                          ("Revenue",    "Net Revenue",     "Maintenance NR"),
    "Maintenance Net Revenue":                 ("Revenue",    "Net Revenue",     "Maintenance NR"),
    "Hardware & Other NR":                     ("Revenue",    "Net Revenue",     "Hardware & Other NR"),
    "Flowthrough NR":                          ("Revenue",    "Net Revenue",     "Flowthrough NR"),
    "Intercompany NR":                         ("Revenue",    "Net Revenue",     "Intercompany NR"),
    "Cost of Sales":                           ("Cost",       "COGS",            "Cost of Sales"),
    "License COGS":                            ("Cost",       "COGS",            "License COGS"),
    "PS COGS":                                 ("Cost",       "COGS",            "PS COGS"),
    "Maintenance COGS":                        ("Cost",       "COGS",            "Maintenance COGS"),
    "Hardware & Other COGS":                   ("Cost",       "COGS",            "Hardware & Other COGS"),
    "Flowthrough Costs":                       ("Cost",       "COGS",            "Flowthrough Costs"),
    "Intercompany COGS":                       ("Cost",       "COGS",            "Intercompany COGS"),
    "Total OPEX":                              ("Cost",       "Total OPEX",      "Total OPEX"),
    "Professional Services":                   ("Cost",       "Total OPEX",      "Professional Services"),
    "Maintenance":                             ("Cost",       "Total OPEX",      "Maintenance"),
    "Research & Development":                  ("Cost",       "Total OPEX",      "Research & Development"),
    "Sales & Marketing":                       ("Cost",       "Total OPEX",      "Sales & Marketing"),
    "General & Administration":                ("Cost",       "Total OPEX",      "General & Administration"),
    "Depreciation":                            ("Cost",       "Total OPEX",      "Depreciation"),
    "Intercompany Expenses":                   ("Cost",       "Total OPEX",      "Intercompany Expenses"),
    "Total Headcount":                         ("Head Count", "Total Headcount", "Total Headcount"),
}
 
# ==========================================
# DEPARTMENT MAPPINGS
# ==========================================
 
DEPT_TO_OPEX = {
    "PS": "Professional Services",
    "MA": "Maintenance",
    "RD": "Research & Development",
    "SM": "Sales & Marketing",
    "GA": "General & Administration",
}
 
DEPT_TO_HC = {
    "PS": "Professional Services",
    "MA": "Maintenance",
    "SM": "Sales & Marketing",
    "RD": "Research & Development",
    "GA": "General & Administrative",
}
 
# ==========================================
# KPI ITEMS
# ==========================================
 
KPI_ITEMS = {
    "Maintenance (>4)",
    "Sales & Marketing (>1.5)",
    "R&D (>1)",
    "Professional Services (>2)",
    "Administration (<15%)",
    "EBITA", "EBITA %", "EBITA as % of Net Revenue", "Ratios",
    "Core Profitability Ratio (>50%)", "Business Quality Ratio (BQR)",
    "Business Quality Ratio (BQR) - FX Adjusted", "Value Creation Ratio (>1)",
    "SW Bus Margin", "PS Bus Margin", "Maint Bus Margins", "Organic GR Growth",
    "Organic NR Growth", "Organic GR Growth (FX Adjusted)", "Organic NR Growth (FX Adjusted)",
    "Key Metrics", "Cost/Emp.", "Gross Rev./Emp", "Net Rev./Emp", "Balance Sheet Metrics",
    "AR Aging (Gross) 0-90", "AR Aging (Gross) 91-180", "AR Aging (Gross) 181-270",
    "AR Aging (Gross) 271-365", "AR Aging (Gross) > 365", "AFDA 0-90",
    "Total A/R", "Total A/R %",
    "Booked Sales Gross Licenses - N.N.", "Booked Services - N.N.", "NN - Total",
    "Booked Sales Licenses - I.B.", "Booked Services - I.B.", "Base Sales - Total",
    "Total Sales", "NN Maintenance", "Base Sales Maintenance", "Maintenance - Total",
    "Total Bookings", "Gross Sales Funnel", "Net Sales Funnel",
    "License Backlog, End of Period", "Prof. Services Backlog, End of Period",
    "Backlog - Total", "Booking ratio",
}
 
OTHER_ITEMS = {
    "Non-Operating Expenses Total", "Net Income", "Management fees",
    "Bad Debt Expense", "AFDA P&L effect",
    "Acquired Gross Revenue (Proforma adj) Run Rate",
    "Acquired Net Revenue (Proforma adj) Run Rate",
    "License Revenue Writedowns", "Professional Serv. Rev. Writedowns",
    "Maintenance Revenue Adjustments",
    "6100_50 - Interdepartmental Maintenance COGS",
}
 
# ==========================================
# VALUE LOGIC
# ==========================================
 
def parse_value(raw_val):
    if pd.isna(raw_val):
        return 0.0
    try:
        return float(str(raw_val).replace(",", "").strip())
    except (ValueError, TypeError):
        return 0.0
 
# ==========================================
# SCENARIO NORMALIZER
# ==========================================
 
def normalize_scenario(raw):
    s = raw.strip().upper()
    if s in ("ACTUAL", "ACTUALS", "ACT"):
        return "ACT"
    if s in ("FCSTACT", "FCST_ACT", "FORECAST_ACTUAL"):
        return "FCSTACT"
    if s in ("FORECAST", "FCST"):
        return "FORECAST"
    return s
 
SCENARIO_PRIORITY = {"ACT": 1, "FCSTACT": 2}
 
# ==========================================
# STEP 0 — LOAD MAPPING
# ==========================================
 
def load_mapping(mapping_file):
    print(f"\nLoading mapping from: {os.path.basename(mapping_file)}")
    try:
        df = pd.read_excel(mapping_file)
        df.columns = [c.strip().lower().replace(" ", "_") for c in df.columns]
        mapping = {}
        for _, row in df.iterrows():
            key = str(row.get("revenue_items", "")).strip()
            if key and key != "nan":
                mapping[key] = {
                    "main_type":    str(row.get("main_type",    "")).strip(),
                    "type":         str(row.get("type",         "")).strip(),
                    "revenue_type": str(row.get("revenue_type", "")).strip(),
                }
        print(f"  → Loaded {len(mapping)} reference mappings ✅")
        return mapping
    except Exception as e:
        print(f"  [ERROR] {e}")
        return {}
 
# ==========================================
# STEP 1 — FIND LATEST VERSION PER MONTH
# ==========================================
 
FILE_PATTERN = re.compile(
    r"^(\d{4})[\.\-_](\d{2})\s+PL\s+Analysis\s+TSI\s+Consol[_\s]*[Vv](\d+)",
    re.IGNORECASE
)
 
def discover_files(folders):
    candidates = defaultdict(dict)
    for folder in folders:
        if not os.path.isdir(folder):
            print(f"  [SKIP] {folder}")
            continue
        for fname in os.listdir(folder):
            if not fname.lower().endswith(".xlsx"):
                continue
            m = FILE_PATTERN.match(fname)
            if not m:
                print(f"  [SKIP] {fname}")
                continue
            year, month, version = m.group(1), m.group(2), int(m.group(3))
            candidates[(year, month)][version] = os.path.join(folder, fname)
    selected = {}
    for (year, month), versions in candidates.items():
        latest_ver = max(versions.keys())
        selected[(year, month)] = versions[latest_ver]
        if len(versions) > 1:
            print(f"  [INFO] {year}.{month} → using v{latest_ver}")
    return selected
 
# ==========================================
# STEP 2 — READ TSI SHEET
# ==========================================
 
def read_tsi_sheet(filepath, file_year, file_month, ref_mapping):
    try:
        raw = pd.read_excel(filepath, sheet_name=TARGET_SHEET, header=None)
    except Exception as e:
        print(f"    [ERROR] {e}")
        return []
 
    period_re = re.compile(
        r"^\d{4}\.(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)$",
        re.IGNORECASE
    )
 
    # Find period header row
    period_row_idx = None
    for i, row in raw.iterrows():
        vals = row.astype(str).str.strip().str.upper()
        if vals.str.match(period_re).any():
            period_row_idx = i
            break
 
    if period_row_idx is None:
        print(f"    [ERROR] Period header row not found")
        return []
 
    row_scenario = raw.iloc[period_row_idx-1].astype(str).str.strip().str.upper()
    row_period   = raw.iloc[period_row_idx  ].astype(str).str.strip().str.upper()
    row_timeline = raw.iloc[period_row_idx+1].astype(str).str.strip().str.upper()
 
    data = raw.iloc[period_row_idx+2:].reset_index(drop=True)
    data.columns = range(len(data.columns))
 
    num_to_month     = {v: k for k, v in MONTH_MAP.items()}
    target_month_str = num_to_month.get(int(file_month), "").upper()
 
    # Dynamic column selection — ACT preferred over FCSTACT
    candidate_cols = {}
    for col_idx in range(len(data.columns)):
        period      = str(row_period.iloc[col_idx]).strip().upper()
        timeline    = str(row_timeline.iloc[col_idx]).strip().upper()
        scen_raw    = str(row_scenario.iloc[col_idx]).strip().upper()
 
        if not period_re.match(period):
            continue
        p_match = re.match(
            r"(\d{4})\.(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)",
            period, re.IGNORECASE
        )
        if not p_match:
            continue
        if p_match.group(2).upper() != target_month_str:
            continue
        if timeline != "PERIODIC":
            continue
 
        norm = normalize_scenario(scen_raw)
        if norm not in SCENARIO_PRIORITY:
            continue
        if norm not in candidate_cols:
            candidate_cols[norm] = (col_idx, p_match.group(1))
 
    if not candidate_cols:
        print(f"    → No ACT or FCSTACT PERIODIC column found for {target_month_str}")
        return []
 
    best_scenario           = min(candidate_cols.keys(), key=lambda s: SCENARIO_PRIORITY[s])
    best_col_idx, best_year = candidate_cols[best_scenario]
 
    print(f"    → Scenario : {best_scenario}")
    print(f"    → Period   : {best_year}.{target_month_str}")
    print(f"    → Column   : {best_col_idx}")
 
    records        = []
    seen_subtotals = set()
    mapped_ref     = 0
    mapped_sub     = 0
    mapped_hc      = 0
    mapped_opex    = 0
    skipped_dup    = 0
    skipped_blank  = 0
    unmapped       = 0
 
    for row_i in range(len(data)):
        rev_raw       = data[4].iloc[row_i]
        revenue_items = str(rev_raw).strip() \
            if pd.notna(rev_raw) and str(rev_raw).strip() not in ("", "nan") \
            else None
 
        if revenue_items is None:
            skipped_blank += 1
            continue
 
        col0  = str(data[0].iloc[row_i]).strip() if pd.notna(data[0].iloc[row_i]) else ""
        col1  = str(data[1].iloc[row_i]).strip() if pd.notna(data[1].iloc[row_i]) else ""
        col2  = str(data[2].iloc[row_i]).strip() if pd.notna(data[2].iloc[row_i]) else ""
        value = parse_value(data[best_col_idx].iloc[row_i])
 
        # ── PROCESSING ORDER ──────────────────────────────────────
        #
        # STEP 1: HEADCOUNT DETAIL ROWS (col1 == EMPTOT → always HC)
        # Must be FIRST — some dept rows like SM/RD match SUBTOTAL_REVENUE_ITEMS
        if col1.upper() == "EMPTOT" and col0.upper() in DEPT_TO_HC:
            dept_label = DEPT_TO_HC[col0.upper()]
            records.append(("Head Count", "Total Headcount", dept_label,
                            revenue_items, best_scenario,
                            int(best_year), target_month_str, "PERIODIC", value))
            mapped_hc += 1
            continue
 
        # STEP 2: SUBTOTAL ROWS — first occurrence only
        if revenue_items in SUBTOTAL_REVENUE_ITEMS:
            if revenue_items in seen_subtotals:
                skipped_dup += 1
                continue
            seen_subtotals.add(revenue_items)
            if revenue_items in SUBTOTAL_MAPPING:
                mt, t, rt = SUBTOTAL_MAPPING[revenue_items]
                records.append((mt, t, rt, revenue_items, best_scenario,
                                int(best_year), target_month_str, "PERIODIC", value))
                mapped_sub += 1
            continue
 
        # STEP 3: OPEX DETAIL ROWS — MUST be before ref_mapping (STEP 4)
        # FIX: ref_mapping has account codes (6200_10, 6540_TRAV etc.) mapped
        # to General & Administration, which causes ALL dept rows to be stored
        # with revenue_type='General & Administration' instead of their actual
        # department (PS, MA, RD, SM, GA).
        # By checking OPEX dept FIRST, each row gets the correct revenue_type
        # so the drilldown query (revenue_type='Professional Services' etc.) works.
        if (col0 in DEPT_TO_OPEX and col2 == "EXP"
                and col0 != "TOT_DEPARTMENT" and col1.upper() != "EMPTOT"):
            records.append(("Cost", "Total OPEX", DEPT_TO_OPEX[col0],
                            revenue_items, best_scenario,
                            int(best_year), target_month_str, "PERIODIC", value))
            mapped_opex += 1
            continue
 
        # STEP 4: REFERENCE FILE MAPPING — after OPEX dept check
        if revenue_items in ref_mapping:
            m = ref_mapping[revenue_items]
            records.append((m["main_type"], m["type"], m["revenue_type"],
                            revenue_items, best_scenario,
                            int(best_year), target_month_str, "PERIODIC", value))
            mapped_ref += 1
            continue
 
        # STEP 5: KPI ROWS
        if revenue_items in KPI_ITEMS:
            records.append(("KPI", "KPIs", revenue_items,
                            revenue_items, best_scenario,
                            int(best_year), target_month_str, "PERIODIC", value))
            mapped_ref += 1
            continue
 
        # STEP 6: OTHER ROWS
        if revenue_items in OTHER_ITEMS:
            records.append(("Cost", "other", revenue_items,
                            revenue_items, best_scenario,
                            int(best_year), target_month_str, "PERIODIC", value))
            mapped_ref += 1
            continue
 
        # STEP 7: FALLBACK
        records.append((
            col0 if col0 else None,
            col1 if col1 else None,
            col2 if col2 else None,
            revenue_items, best_scenario,
            int(best_year), target_month_str, "PERIODIC", value
        ))
        unmapped += 1
 
    print(f"    → HC: {mapped_hc} | Subtotals: {mapped_sub} | Ref: {mapped_ref} | "
          f"OPEX: {mapped_opex} | Dup skipped: {skipped_dup} | "
          f"Blank: {skipped_blank} | Unmapped: {unmapped}")
    print(f"    → Expected HC=5 (PS/MA/SM/RD/GA) ✅" if mapped_hc == 5 else
          f"    → ⚠️  HC={mapped_hc} — expected 5!")
    return records
 
# ==========================================
# STEP 3 — LOAD INTO POSTGRESQL
# ==========================================
 
def load_to_postgres(records, year, month_str, scenario):
    if not records:
        return 0
    conn = psycopg2.connect(**DB_CONFIG)
    cur  = conn.cursor()
    try:
        cur.execute(
            f"DELETE FROM {TABLE_NAME} WHERE year=%s AND month=%s AND scenario=%s",
            (int(year), month_str, scenario)
        )
        deleted = cur.rowcount
        if deleted > 0:
            print(f"    [DB] Removed {deleted} old rows")
        execute_values(cur, f"""
            INSERT INTO {TABLE_NAME}
                (main_type, type, revenue_type, revenue_items,
                 scenario, year, month, timeline, value)
            VALUES %s
        """, records, page_size=500)
        conn.commit()
        return len(records)
    except Exception as e:
        conn.rollback()
        print(f"    [DB ERROR] {e}")
        return 0
    finally:
        cur.close()
        conn.close()
 
# ==========================================
# MAIN
# ==========================================
 
def main():
    print("\n" + "="*62)
    print("  P&L Loader → pnl_data_full")
    print("  Fix 1: Ratio rows stored as KPIs (NON_INTERCO values)")
    print("  Fix 2: HC check before OPEX check (correct ordering)")
    print("  Fix 3: OPEX excludes EMPTOT rows (no HC in OPEX)")
    print("  Fix 4: Dynamic column selection (ACT > FCSTACT)")
    print("  Fix 5: HC case-insensitive col0 matching")
    print("  Fix 6: HC check FIRST — before subtotal & ref mapping")
    print("  Fix 7: OPEX dept check BEFORE ref_mapping")
    print("         Fixes drilldown for PS/MA/RD/SM — was storing")
    print("         all dept rows as revenue_type=General & Admin")
    print("="*62)
 
    ref_mapping = load_mapping(MAPPING_FILE)
 
    print("\nScanning folders...")
    file_map = discover_files(FOLDERS)
 
    if not file_map:
        print("No files found.")
        sys.exit(1)
 
    print(f"\nFound {len(file_map)} monthly file(s)\n")
    print("-"*62)
 
    total_rows = 0
    skipped    = []
 
    for (year, month), fpath in sorted(file_map.items()):
        fname = os.path.basename(fpath)
        print(f"\n  [{year}.{month}]  {fname}")
        records = read_tsi_sheet(fpath, year, month, ref_mapping)
        if not records:
            skipped.append(f"{year}.{month}")
            continue
        scenario  = records[0][4]
        month_str = records[0][6]
        print(f"    → Extracted {len(records)} rows")
        inserted = load_to_postgres(records, year, month_str, scenario)
        print(f"    → Loaded {inserted} rows ✓")
        total_rows += inserted
 
    print("\n" + "="*62)
    print(f"  ✅ Done! Total rows loaded: {total_rows}")
    if skipped:
        print(f"  ⚠️  Skipped: {', '.join(skipped)}")
    print("="*62)
    print("""
  Verify drilldown fix in pgAdmin:
  SELECT revenue_type, revenue_items, value
  FROM pnl_data_full
  WHERE month='JAN' AND year=2026
    AND type='Total OPEX'
    AND revenue_items = '6200_10 - Salaries'
  ORDER BY revenue_type;
  -- Expected: 5 rows with different revenue_type
  --   Professional Services, Maintenance, Research & Development,
  --   Sales & Marketing, General & Administration
    """)
 
if __name__ == "__main__":
    main()
 