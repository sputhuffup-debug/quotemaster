/* defaults.js — seed settings used on first run and by "Reset to defaults".
 *
 * Catalog fields:
 *   subject       Bluebeam markup Subject this item prices (mapping key, case-insensitive)
 *   unit          "sf" | "lf" | "ea"
 *   materialRate  material $ per unit            (was materialRatePerSf in the first spec; still accepted)
 *   unitsPerDay   install production per crew-day (was sfPerDay; still accepted). 0 = no labor.
 *   roundTo       optional: round the priced quantity up to this multiple (default: quantity.roundTo for sf, 1 otherwise)
 */
window.DEFAULTS = {
  version: 7,   // settings format; see RqbStorage.normalizeSettings for upgrades
  catalog: [
    {
      subject: "FRP-8'",
      code: "FRP-C-S100-WHT",
      description: "FRP-CLASS C MARLITE S100 S2S WHITE SMOOTH PVC TRIM",
      scope: "FURNISH AND INSTALL STD CLASS C MARLITE S100 S2S SMOOTH WHITE FRP WITH PVC TRIM AT ALL EDGES AND SEAMS IN BOH",
      unit: "sf",
      materialRate: 2.85,
      unitsPerDay: 320
    }
  ],
  // Remembered Bluebeam Subject -> catalog subject mappings ("__ignore__" = leave off the quote).
  subjectMap: {},
  // Bluebeam subjects that go into the alternates instead of the base bid (true) or explicitly not (false).
  // Without an entry, a subject with "alt" as its own word or segment ("FRP-alt-8'") is an alternate.
  altSubjects: {},
  // Bluebeam subject -> { source, wastePct }: which CSV column its quantity comes from (Pricing tab).
  subjectQty: {},
  // Labor cost per crew-day = hourlyRate × hoursPerDay + dailyAdder (per diem + vehicle use) = $1,584.00
  // Union rates (2026): hourlyRate = Local rate $140/hr; bayAreaHourlyRate = Bay Area rate $148/hr.
  // Which one a quote uses comes from the project city (bayAreaCities below), or is picked on the Pricing tab.
  labor: { hourlyRate: 140, bayAreaHourlyRate: 148, hoursPerDay: 8, dailyAdder: 400, dayRounding: "none" },
  // Projects in these cities get the Bay Area rate. Starts as the cities of the nine Bay Area counties;
  // edit in Settings to match the union's wage areas.
  bayAreaCities: [
    // Alameda County
    "Alameda", "Albany", "Berkeley", "Dublin", "Emeryville", "Fremont", "Hayward", "Livermore", "Newark", "Oakland", "Piedmont", "Pleasanton", "San Leandro", "Union City", "Castro Valley", "San Lorenzo", "Sunol",
    // Contra Costa County
    "Antioch", "Brentwood", "Clayton", "Concord", "Danville", "El Cerrito", "Hercules", "Lafayette", "Martinez", "Moraga", "Oakley", "Orinda", "Pinole", "Pittsburg", "Pleasant Hill", "Richmond", "San Pablo", "San Ramon", "Walnut Creek", "Alamo", "Bay Point", "Crockett", "Discovery Bay", "El Sobrante", "Kensington", "Rodeo",
    // Marin County
    "Belvedere", "Corte Madera", "Fairfax", "Larkspur", "Mill Valley", "Novato", "Ross", "San Anselmo", "San Rafael", "Sausalito", "Tiburon", "Greenbrae", "Kentfield", "Marin City",
    // Napa County
    "American Canyon", "Calistoga", "Napa", "St. Helena", "Yountville",
    // San Francisco County
    "San Francisco",
    // San Mateo County
    "Atherton", "Belmont", "Brisbane", "Burlingame", "Colma", "Daly City", "East Palo Alto", "Foster City", "Half Moon Bay", "Hillsborough", "Menlo Park", "Millbrae", "Pacifica", "Portola Valley", "Redwood City", "San Bruno", "San Carlos", "San Mateo", "South San Francisco", "Woodside",
    // Santa Clara County
    "Campbell", "Cupertino", "Gilroy", "Los Altos", "Los Altos Hills", "Los Gatos", "Milpitas", "Monte Sereno", "Morgan Hill", "Mountain View", "Palo Alto", "San Jose", "Santa Clara", "Saratoga", "Sunnyvale", "San Martin",
    // Solano County
    "Benicia", "Dixon", "Fairfield", "Rio Vista", "Suisun City", "Vacaville", "Vallejo",
    // Sonoma County
    "Cloverdale", "Cotati", "Healdsburg", "Petaluma", "Rohnert Park", "Santa Rosa", "Sebastopol", "Sonoma", "Windsor"
  ],
  // source: "wasteSqFt" (Bluebeam Waste Sq FT. column) | "sqFt" (SQ. FT + wastePct) | "calc" (Measurement x Install Height + wastePct)
  // roundTo 0 = Total SQ is exactly the Waste Sq FT. sum; change it per line on the Pricing tab.
  quantity: { source: "wasteSqFt", roundTo: 0, wastePct: 7 },
  // "manual": type material $ and sf/day on each quote (lines start blank).  "catalog": pre-fill from the catalog above.
  rateEntry: "manual",
  // Last imported material price list (Settings -> Material price list): { fileName, sheetName, importedAt, itemCount }
  priceList: null,
  // logoDataUrl: an uploaded image (data: URL) or a path relative to index.html.
  // logoLayout: "banner" = the logo is a full letterhead (name, address, licenses) and replaces the text block;
  //             "beside" = a small logo next to the company details below.
  company: {
    name: "Universal Plastics, Inc.",
    address: "1020 Winding Creek Road #130, Roseville, CA 95678",
    phone: "",
    email: "",
    license: "CA Lic# 390876 • NV Lic# 0006651A",
    // img/letterhead.png is kept out of git (.gitignore): put the real letterhead there on each computer.
    // If it is missing, quotes show img/letterhead-placeholder.png.
    logoDataUrl: "img/letterhead.png",
    logoLayout: "banner"
  },
  terms: { validDays: 30, notes: ["No Spec"], taxPct: 0 },
  proposal: { showSplit: false, lumpSum: false, showUnitQty: true },
  // Internal take-off: per-line calculation rows (takeoff → qty, material ×, labor ÷) are off by default;
  // the labor cost/day summary under the line items covers them.
  internal: { showCalc: false },
  // Change order requests: overhead & profit % added to material (after tax) and labor; layout "lines" | "combined".
  changeOrder: { ohpPct: 15, layout: "lines" },
  // Quote numbers: prefix + 2-digit year of the quote date + number, e.g. Q-26-1001 = first quote of 2026.
  // Each year counts from startNumber again (counters: { "2026": next number for 2026, ... }).
  // includeYear: false -> one running counter ("all"), e.g. Q-1001.
  // highest: { "2026": 1047 } = highest number saved per year on this computer (used to warn before reusing one).
  quote: { prefix: "Q-", includeYear: true, startNumber: 1001, counters: {}, highest: {} }
};
