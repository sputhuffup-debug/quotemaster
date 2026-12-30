/* pricing.js — takeoff rows + rates -> priced line items.  Exposes window.Pricing.
 *
 * Mirrors the Excel "Template" sheet:
 *   Total SQ  L9 = roundUp(sum(Waste Sq Ft), 100)
 *   Lineal Ft J9 = ROUNDUP(L9 / K9, 0)
 *   Material  H9 = L9 * 2.85
 *   Labor     H10 = L9 / 320 * A11,  A11 = 148*8 + 400
 *   Total     D15 = M + L
 */
(function (global) {
  'use strict';

  var U = global.Units;
  var IGNORE = '__ignore__';

  function num(v, dflt) {
    var n = U.parseNumber(v);
    return n === null ? dflt : n;
  }

  /** Accept legacy field names from the original spec. */
  function normalizeCatalogItem(item) {
    var it = Object.assign({}, item);
    if (it.materialRate === undefined && it.materialRatePerSf !== undefined) it.materialRate = it.materialRatePerSf;
    if (it.unitsPerDay === undefined && it.sfPerDay !== undefined) it.unitsPerDay = it.sfPerDay;
    delete it.materialRatePerSf;
    delete it.sfPerDay;
    it.subject = String(it.subject || '').trim();
    it.unit = (it.unit || 'sf').toLowerCase();
    // Blank = not known yet (typed in on each quote). 0 is a real value (free / no labor).
    it.materialRate = num(it.materialRate, null);
    it.unitsPerDay = num(it.unitsPerDay, null);
    if (it.roundTo !== undefined && it.roundTo !== null && it.roundTo !== '') it.roundTo = num(it.roundTo, null);
    else delete it.roundTo;
    return it;
  }

  function dayRate(labor) {
    return num(labor.hourlyRate, 0) * num(labor.hoursPerDay, 0) + num(labor.dailyAdder, 0);
  }

  /* ---------- union wage area: Local vs Bay Area ---------- */

  function normCity(s) {
    return String(s || '').toLowerCase().replace(/^st\.?\s+/, 'saint ').replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  }

  /**
   * City from a project address:
   *   "2165 Lombard St, San Francisco CA, 94123" -> "San Francisco"
   *   "123 Main St, Oakland, CA 94607"           -> "Oakland"
   *   "123 Main St San Jose CA 95112"            -> "San Jose" (no commas: matched against knownCities)
   */
  function cityFromAddress(address, knownCities) {
    var parts = String(address || '').replace(/\r?\n/g, ',').split(',').map(function (p) {
      return p.replace(/\b\d{5}(-\d{4})?\b/g, ' ')
        .replace(/\b(california|calif\.?)\b/gi, ' ')
        .replace(/\s+/g, ' ').trim()
        .replace(/(^|\s)ca\.?$/i, '')            // state: CA / ca
        .replace(/(^|\s)[A-Z]{2}\.?$/, '')        // other states, upper-case only (NV, OR ...)
        .trim();
    }).filter(Boolean);
    if (!parts.length) return null;
    var last = parts[parts.length - 1];
    if (parts.length >= 2 || !/\d/.test(last)) return last;
    // One chunk with a street number: look for a known city at the end.
    var hay = ' ' + normCity(last);
    var best = null;
    (knownCities || []).forEach(function (c) {
      var n = normCity(c);
      if (n && hay.slice(-(n.length + 1)) === ' ' + n && (!best || n.length > normCity(best).length)) best = c;
    });
    return best;
  }

  /**
   * Which union rate a quote uses.
   * quote.laborZone: "auto" (from the project city) | "local" | "bay"
   * Returns { mode, zone: "local"|"bay", city, inList }
   */
  function laborArea(quote) {
    var cities = (quote.rates && quote.rates.bayAreaCities) || (global.DEFAULTS && global.DEFAULTS.bayAreaCities) || [];
    var city = cityFromAddress(quote.project && quote.project.address, cities);
    var set = {};
    cities.forEach(function (c) { set[normCity(c)] = true; });
    var inList = !!(city && set[normCity(city)]);
    var mode = quote.laborZone === 'local' || quote.laborZone === 'bay' ? quote.laborZone : 'auto';
    return { mode: mode, zone: mode === 'auto' ? (inList ? 'bay' : 'local') : mode, city: city, inList: inList };
  }

  function findCatalogItem(catalog, subject) {
    var key = String(subject || '').trim().toLowerCase();
    for (var i = 0; i < catalog.length; i++) {
      if (catalog[i].subject.toLowerCase() === key) return catalog[i];
    }
    return null;
  }

  /**
   * Which catalog item does a Bluebeam base subject price as?
   * Returns { item } | { ignored: true } | { unmapped: true }
   */
  function resolveSubject(baseSubject, rates) {
    var map = rates.subjectMap || {};
    var mapped = map[baseSubject];
    if (mapped === IGNORE) return { ignored: true };
    if (mapped) {
      var m = findCatalogItem(rates.catalog, mapped);
      if (m) return { item: m };
    }
    var direct = findCatalogItem(rates.catalog, baseSubject);
    if (direct) return { item: direct };
    // "FRP-alt-8'" prices as "FRP-8'" unless mapped otherwise
    var stripped = stripAlt(baseSubject);
    if (stripped !== baseSubject) {
      var viaAlt = findCatalogItem(rates.catalog, stripped);
      if (viaAlt) return { item: viaAlt };
    }
    return { unmapped: true };
  }

  /* ---------- alternate take-off subjects ("FRP-alt-8'") ---------- */

  var ALT_RE = /(^|[^a-z0-9])alt([^a-z0-9]|$)/i;

  /** "FRP-alt-8'" -> "FRP-8'", "ALT FRP 8'" -> "FRP 8'" */
  function stripAlt(subject) {
    return String(subject || '').replace(/(^|[-_ ])alt(?=[-_ ]|$)[-_ ]?/i, function (m, pre) { return pre; })
      .replace(/^[-_ ]+|[-_ ]+$/g, '').replace(/([-_ ])\1+/g, '$1');
  }

  /**
   * Does this Bluebeam subject belong to the alternates (not the base bid)?
   * Chosen on the Import tab (rates.altSubjects[subject] = true / false); otherwise true when the subject
   * has "alt" as its own word or segment, e.g. "FRP-alt-8'".
   */
  function isAltSubject(subject, rates) {
    var set = (rates && rates.altSubjects) || {};
    if (Object.prototype.hasOwnProperty.call(set, subject)) return !!set[subject];
    return ALT_RE.test(String(subject || ''));
  }

  /** Quantity contributed by one takeoff row, and how it was derived. */
  /** Unit a row is priced in: what the CSV says (Count -> EA, Install Height "LF" -> LF), else the catalog item's. */
  function rowUnit(row, item) {
    var u = global.Parse && global.Parse.rowUnit ? global.Parse.rowUnit(row) : null;
    return u || item.unit;
  }

  function rowQuantity(row, unitOrItem, qtySettings) {
    var unit = typeof unitOrItem === 'string' ? unitOrItem : unitOrItem.unit;
    var item = { unit: unit };
    var waste = 1 + num(qtySettings.wastePct, 0) / 100;
    if (item.unit === 'lf') {
      return row.measurement !== null ? { qty: row.measurement, basis: 'measurement' } : { qty: null, basis: 'missing' };
    }
    if (item.unit === 'ea') {
      if (/count|ea|each/i.test(row.measurementUnit || '') && row.measurement !== null) return { qty: row.measurement, basis: 'count' };
      return { qty: 1, basis: 'markup' };
    }
    // square feet
    var calc = (row.measurement !== null && row.installHeight !== null) ? row.measurement * row.installHeight * waste : null;
    var src = qtySettings.source || 'wasteSqFt';
    if (src === 'wasteSqFt') {
      if (row.wasteSqFt !== null) return { qty: row.wasteSqFt, basis: 'wasteSqFt' };
      if (row.sqFt !== null) return { qty: row.sqFt * waste, basis: 'sqFt+waste', fallback: true };
      if (calc !== null) return { qty: calc, basis: 'calc+waste', fallback: true };
    } else if (src === 'sqFt') {
      if (row.sqFt !== null) return { qty: row.sqFt * waste, basis: 'sqFt+waste' };
      if (calc !== null) return { qty: calc, basis: 'calc+waste', fallback: true };
    } else if (calc !== null) {
      return { qty: calc, basis: 'calc+waste' };
    }
    return { qty: null, basis: 'missing' };
  }

  /*
   * Which CSV column a Bluebeam subject's quantity comes from (Pricing tab, per subject; rates.subjectQty):
   *   auto        as before: the row's unit (Count -> EA, "LF" height -> LF, else the item's) and, for sf,
   *               the "SF quantity from" setting
   *   wasteSqFt   Waste Sq FT. column (sf)      sqFt   SQ. FT column (sf)      calc   Measurement × Install Height (sf)
   *   measurement Measurement: length (lf), or the number counted for Count markups (ea)
   *   count       one per markup, or the number counted for Count markups (ea)
   * wastePct is added on top of whichever column is used.
   */
  var QTY_SOURCES = {
    auto: 'Auto', wasteSqFt: 'Waste Sq FT.', sqFt: 'SQ. FT', calc: 'Length × height',
    measurement: 'Measurement (LF)', count: 'Count (EA)'
  };

  function subjectQtySetting(subject, rates) {
    var q = ((rates && rates.subjectQty) || {})[subject] || {};
    return { source: QTY_SOURCES[q.source] && q.source !== 'auto' ? q.source : 'auto', wastePct: num(q.wastePct, 0) };
  }

  function isCountRow(row) { return /\bcount\b/i.test(row.measurementUnit || ''); }

  /** Quantity of a row from an explicitly chosen column; qty null = that column is empty on this row. */
  function explicitRowQuantity(row, source) {
    switch (source) {
      case 'wasteSqFt': return { qty: row.wasteSqFt, unit: 'sf', basis: 'wasteSqFt' };
      case 'sqFt': return { qty: row.sqFt, unit: 'sf', basis: 'sqFt' };
      case 'calc': return { qty: row.measurement !== null && row.installHeight !== null ? row.measurement * row.installHeight : null, unit: 'sf', basis: 'calc' };
      case 'measurement': return { qty: row.measurement, unit: isCountRow(row) ? 'ea' : 'lf', basis: 'measurement' };
      case 'count': return { qty: isCountRow(row) && row.measurement !== null ? row.measurement : 1, unit: 'ea', basis: 'count' };
    }
    return { qty: null, unit: 'sf', basis: 'missing' };
  }

  /*
   * Scope-of-work label, as on the Excel sheet:
   *   (6) AREAS @ 10' AFF      (7) AREAS @ 10' AFF o/ CMU      (4) SOFFITS @ 2'      (3) ROOMS @ 8' AFF
   * Overhead nouns (soffits, ceilings) give a depth, not a height above the floor, so they get no "AFF".
   */
  var NOUNS = {
    ROOMS: { one: 'ROOM', aff: true },
    EA: { one: 'EA', aff: false },
    AREAS: { one: 'AREA', aff: true },
    WALLS: { one: 'WALL', aff: true },
    COLUMNS: { one: 'COLUMN', aff: true },
    SOFFITS: { one: 'SOFFIT', aff: false },
    CEILINGS: { one: 'CEILING', aff: false }
  };

  /** Guess the noun / note from the Bluebeam subject: "FRP-SOFFIT" -> SOFFITS, "FRP-10' CMU" -> "o/ CMU". */
  function guessNoun(subject) {
    var s = String(subject || '');
    if (/soffit/i.test(s)) return 'SOFFITS';
    if (/ceiling|clg/i.test(s)) return 'CEILINGS';
    if (/column|col\b/i.test(s)) return 'COLUMNS';
    return 'ROOMS';
  }
  function guessNote(subject) {
    return /\bcmu\b/i.test(String(subject || '')) ? 'o/ CMU' : '';
  }

  function defaultScopeLabel(line) {
    var noun = NOUNS[line.roomNoun] || { one: line.roomNoun, aff: true };
    var parts = [];
    if (line.roomCount) parts.push('(' + line.roomCount + ') ' + (line.roomCount === 1 ? noun.one : line.roomNoun));
    if (line.unit === 'sf' && line.height) parts.push('@ ' + U.formatFeet(line.height) + (noun.aff ? ' AFF' : ''));
    if (line.scopeNote) parts.push(line.scopeNote);
    return parts.join(' ');
  }

  /** Whole number of rooms >= 1, or null. */
  function parseRooms(v) {
    var n = U.parseNumber(v);
    return n !== null && n >= 1 ? Math.round(n) : null;
  }

  /**
   * Price a quote.
   * @param quote  { rates:{catalog,labor,quantity,subjectMap}, lineOverrides, excludedRows, manualLines, groupByRoom, taxPct }
   * @param rows   detail rows from Parse
   * @returns { lines, totals, unmapped, ignored, warnings, dayRate }
   */
  function price(quote, rows) {
    rows = rows || [];
    var rates = {
      catalog: (quote.rates.catalog || []).map(normalizeCatalogItem),
      labor: quote.rates.labor || {},
      quantity: quote.rates.quantity || {},
      subjectMap: quote.rates.subjectMap || {},
      altSubjects: quote.rates.altSubjects || {},
      subjectQty: quote.rates.subjectQty || {},
      // "manual": material $ and units/day are typed in on each quote (blank until entered).
      // "catalog": they default to the catalog item's rates.
      rateEntry: quote.rates.rateEntry === 'catalog' ? 'catalog' : 'manual'
    };
    var manualRates = rates.rateEntry === 'manual';
    var overrides = quote.lineOverrides || {};
    var excluded = quote.excludedRows || {};
    var area = laborArea(quote);
    var hourly = area.zone === 'bay' ? rates.labor.bayAreaHourlyRate : rates.labor.hourlyRate;
    var hourlyMissing = U.parseNumber(hourly) === null;
    // Per diem + vehicle ($/day) is charged only on jobs that allow it (quote.includePerDiem, default on).
    // The GC never sees it as a line: it is part of labor; the internal take-off breaks it out.
    var perDiemIn = quote.includePerDiem !== false;
    var perDiemDay = perDiemIn ? num(rates.labor.dailyAdder, 0) : 0;
    var dr = dayRate(Object.assign({}, rates.labor, { hourlyRate: hourly, dailyAdder: perDiemDay }));
    var warnings = [];
    var groups = {};
    var order = [];
    var unmapped = {};
    var ignored = {};

    // One line per Bluebeam subject × install height (× room). Two subjects priced as the same catalog
    // item stay separate lines (e.g. "FRP-10'" and "FRP-10' CMU": same material, different sf/day).
    var subjectOrder = {};
    // Default scope count = Bluebeam's group count, e.g. 2 from "104-FRP-10' (2)".
    var groupCount = {};
    ((quote.source && quote.source.subtotals) || []).forEach(function (st) {
      if (st.count) groupCount[st.baseSubject] = st.count;
    });
    var subjectRows = {};     // all detail rows per subject, ticked or not
    var subjectLines = {};    // how many lines each subject is split into
    rows.forEach(function (r) { subjectRows[r.baseSubject] = (subjectRows[r.baseSubject] || 0) + 1; });
    function groupFor(item, unit, subject, height, room) {
      // sf lines split by height; LF/EA rows of an sf item (from the CSV) get their own line.
      var hKey = unit === 'sf' ? (height === null ? '?' : String(+height.toFixed(4))) : (unit === item.unit ? '' : unit);
      var roomKey = quote.groupByRoom ? '|' + (room || '') : '';
      var key = subject + '|' + hKey + roomKey;
      if (!groups[key]) {
        if (subjectOrder[subject] === undefined) subjectOrder[subject] = Object.keys(subjectOrder).length;
        subjectLines[subject] = (subjectLines[subject] || 0) + 1;
        groups[key] = {
          key: key,
          legacyKey: item.subject + '|' + hKey + roomKey,   // key format before per-subject lines
          item: item, unit: unit, subject: subject, height: unit === 'sf' ? height : null,
          room: quote.groupByRoom ? (room || '') : null,
          rowIds: [], rooms: [], colors: {}, rawQty: 0, hasQty: false, manual: false,
          isAlternate: isAltSubject(subject, rates)   // alternate take-off line: priced, but not in the base bid
        };
        order.push(key);
      }
      return groups[key];
    }

    rows.forEach(function (row) {
      if (excluded[row.id]) return;
      var res = resolveSubject(row.baseSubject, rates);
      if (res.ignored) { ignored[row.baseSubject] = (ignored[row.baseSubject] || 0) + 1; return; }
      if (res.unmapped) {
        var u = unmapped[row.baseSubject] || (unmapped[row.baseSubject] = { subject: row.baseSubject, rows: 0 });
        u.rows++;
        return;
      }
      var item = res.item;
      var sq = subjectQtySetting(row.baseSubject, rates);
      var unit, q;
      if (sq.source === 'auto') {
        unit = rowUnit(row, item);
        q = rowQuantity(row, unit, rates.quantity);
        if (q.qty === null) {
          warnings.push({ level: 'warn', code: 'blankqty', rowId: row.id, message: 'Row ' + row.line + ' (' + row.subject + ', page ' + (row.page || '?') + ') has no usable quantity and was not priced.' });
          return;
        }
        if (q.fallback) {
          warnings.push({ level: 'info', code: 'fallback', rowId: row.id, message: 'Row ' + row.line + ' (' + row.subject + ') has no ' + (rates.quantity.source === 'sqFt' ? 'SQ. FT' : 'Waste Sq FT.') + ' value; used ' + q.basis + ' instead.' });
        }
      } else {
        q = explicitRowQuantity(row, sq.source);
        unit = q.unit;
        if (q.qty === null) {   // keep the line (at 0) so the column can be changed back
          warnings.push({ level: 'warn', code: 'blankqty', rowId: row.id, message: 'Row ' + row.line + ' (' + row.subject + ', page ' + (row.page || '?') + ') has no ' + QTY_SOURCES[sq.source] + ' value; counted as 0.' });
          q.qty = 0;
        }
      }
      if (row.installHeight === null && ((sq.source === 'auto' && unit === 'sf') || sq.source === 'calc')) {
        warnings.push({ level: 'warn', code: 'noheight', rowId: row.id, message: 'Row ' + row.line + ' (' + row.subject + ') has no Install Height.' });
      }
      var g = groupFor(item, unit, row.baseSubject, row.installHeight, row.room || row.space);
      g.qtySource = sq.source;
      g.wastePct = sq.wastePct;
      g.rowIds.push(row.id);
      g.rawBase = (g.rawBase || 0) + q.qty;                            // before the subject's waste %
      g.rawQty += sq.wastePct ? q.qty * (1 + sq.wastePct / 100) : q.qty;
      g.hasQty = true;
      var roomName = row.room || row.space;
      if (roomName && g.rooms.indexOf(roomName) === -1) g.rooms.push(roomName);
      var hex = U.normHex(row.color);
      if (hex) g.colors[hex] = (g.colors[hex] || 0) + 1;
    });

    // Manual lines (added on the Pricing screen, not from the takeoff)
    (quote.manualLines || []).forEach(function (ml) {
      var item = findCatalogItem(rates.catalog, ml.catalogSubject);
      if (!item) {
        warnings.push({ level: 'warn', code: 'manual', message: 'Manual line uses catalog item "' + ml.catalogSubject + '", which is not in this quote\'s catalog.' });
        return;
      }
      var key = 'manual|' + ml.id;
      groups[key] = {
        key: key, item: item, unit: item.unit, height: item.unit === 'sf' ? U.parseFeet(ml.height) : null, room: null,
        rowIds: [], rooms: [], rawQty: num(ml.qty, 0), hasQty: true, manual: true, manualId: ml.id,
        isAlternate: !!ml.isAlternate   // added as an alternate cost: priced, but not in the base bid
      };
      order.push(key);
    });

    // Stable order: catalog order, then height, then room; manual lines last.
    var catIndex = {};
    rates.catalog.forEach(function (c, i) { catIndex[c.subject] = i; });
    order.sort(function (a, b) {
      var A = groups[a], B = groups[b];
      if (A.manual !== B.manual) return A.manual ? 1 : -1;
      if (A.manual) return 0;
      var d = catIndex[A.item.subject] - catIndex[B.item.subject];
      if (d) return d;
      d = subjectOrder[A.subject] - subjectOrder[B.subject];   // takeoff order within an item
      if (d) return d;
      var RANK = { sf: 0, lf: 1, ea: 2 };
      d = (RANK[A.unit] || 0) - (RANK[B.unit] || 0);          // walls, then LF, then EA
      if (d) return d;
      d = (A.height || 0) - (B.height || 0);
      if (d) return d;
      return String(A.room || '').localeCompare(String(B.room || ''));
    });

    var lines = order.map(function (key) {
      var g = groups[key];
      var item = g.item;
      var unit = g.unit || item.unit;
      var sameUnit = unit === item.unit;   // catalog rates are per the item's unit; don't reuse $/sf for EA
      // Quotes saved before per-subject lines keyed overrides by catalog item; still honour those.
      // ...but only when no current line uses that key itself (e.g. base "FRP-8'|8" vs alternate "FRP-alt-8'" priced as FRP-8').
      var legacyOk = g.legacyKey && g.legacyKey !== key && !groups[g.legacyKey];
      var ov = overrides[key] || (legacyOk && overrides[g.legacyKey]) || {};
      var line = {
        key: key,
        manual: g.manual,
        manualId: g.manualId,
        catalogSubject: item.subject,
        legacyKey: g.legacyKey && g.legacyKey !== key && !groups[g.legacyKey] ? g.legacyKey : null,
        code: item.code || '',
        unit: unit,
        unitFromCsv: !sameUnit,
        rowIds: g.rowIds,
        // Bluebeam markup colour of the line: the most common one among its markups (null if none).
        color: Object.keys(g.colors || {}).sort(function (a, b) { return g.colors[b] - g.colors[a]; })[0] || null,
        rowCount: g.rowIds.length,
        rooms: g.rooms,
        room: g.room,
        excluded: !!ov.excluded,
        isAlternate: !!g.isAlternate,
        qtySource: g.manual ? null : (g.qtySource || 'auto'),
        wastePct: g.manual ? 0 : (g.wastePct || 0),
        rawBase: g.manual ? null : (g.rawBase !== undefined ? g.rawBase : g.rawQty)
      };
      line.height = unit === 'sf' ? (ov.height !== undefined && ov.height !== '' ? U.parseFeet(ov.height) : g.height) : null;
      line.rawQty = g.rawQty;
      // Quantities are used as measured unless a rounding is set (catalog item, or "Round SF up to" for sf).
      var roundTo = g.manual ? 0 : (sameUnit && item.roundTo !== undefined ? item.roundTo : (unit === 'sf' ? num(rates.quantity.roundTo, 0) : 0));
      line.roundTo = roundTo;
      line.autoQty = U.roundUp(g.rawQty, roundTo);
      line.qtyOverridden = ov.qty !== undefined && ov.qty !== '' && U.parseNumber(ov.qty) !== null;
      line.qty = line.qtyOverridden ? U.parseNumber(ov.qty) : line.autoQty;
      // A Total SQ typed below what the takeoff measured is probably a mistake: flag it (not an error).
      line.qtyBelowTakeoff = line.qtyOverridden && !g.manual && line.qty < g.rawQty - 1e-9;
      line.linealFt = unit === 'sf'
        ? (line.height ? Math.ceil(line.qty / line.height - 1e-9) : null)
        : (unit === 'lf' ? line.qty : null);
      function rate(f) {
        var v = ov[f] !== undefined && ov[f] !== '' ? U.parseNumber(ov[f]) : null;
        if (v !== null) return v;
        return manualRates || !sameUnit ? null : item[f];
      }
      line.materialRate = rate('materialRate');     // null = not entered yet (manual mode)
      line.unitsPerDay = rate('unitsPerDay');
      line.missingRates = [];
      line.missingHourly = false;
      if (line.materialRate === null) line.missingRates.push('material $/' + unit);
      // Labor can be entered as a number of days instead (e.g. 9 days for custom work).
      var daysOv = ov.laborDays !== undefined && ov.laborDays !== '' ? U.parseNumber(ov.laborDays) : null;
      line.laborDaysOverridden = daysOv !== null && daysOv >= 0;
      if (line.unitsPerDay === null && !line.laborDaysOverridden) line.missingRates.push(unit + '/day');
      // The union hourly rate for this area isn't set: any line with labor is incomplete.
      if (hourlyMissing && !(line.unitsPerDay === 0 && !line.laborDaysOverridden)) line.missingHourly = true;
      line.description = ov.description !== undefined ? ov.description : (item.description || item.subject);
      line.scope = ov.scope !== undefined ? ov.scope : (item.scope || '');
      // Scope count default: the Bluebeam group count ("(15)") when this line holds all of that subject's
      // markups; otherwise (rows unticked, or the subject split by height/room) the markups on this line.
      // Room/Space names are only a hint: one Room ("SALES") can hold many rooms.
      line.roomNames = g.rooms.slice();
      if (g.manual || !g.rowIds.length) {
        line.roomsAuto = null; line.roomsSource = null;
      } else if (unit === 'ea') {
        line.roomsAuto = Math.round(line.qty) || null; line.roomsSource = 'qty';   // "(12) EA"
      } else if (groupCount[g.subject] && subjectLines[g.subject] === 1 && g.rowIds.length === subjectRows[g.subject]) {
        line.roomsAuto = groupCount[g.subject]; line.roomsSource = 'group';
      } else {
        line.roomsAuto = g.rowIds.length; line.roomsSource = 'markups';
      }
      line.roomsOverridden = parseRooms(ov.rooms) !== null;
      line.roomCount = line.roomsOverridden ? parseRooms(ov.rooms) : line.roomsAuto;
      line.subject = g.subject || null;
      line.roomNounAuto = unit === 'ea' ? 'EA' : guessNoun(g.subject || item.subject);
      line.roomNoun = ov.roomNoun ? String(ov.roomNoun).toUpperCase() : line.roomNounAuto;
      line.scopeNoteAuto = guessNote(g.subject || item.subject);
      line.scopeNote = ov.scopeNote !== undefined ? String(ov.scopeNote).trim() : line.scopeNoteAuto;
      line.scopeLabelAuto = defaultScopeLabel(line);
      line.scopeLabelOverridden = ov.scopeLabel !== undefined;
      line.scopeLabel = line.scopeLabelOverridden ? ov.scopeLabel : line.scopeLabelAuto;
      // Wall (sf) lines read "(X) ROOMS @ X' AFF"; flag them until the room count is known.
      line.needsRooms = unit === 'sf' && line.roomCount === null && !line.scopeLabelOverridden;
      line.dayRate = dr;
      line.laborDaysAuto = line.unitsPerDay > 0 ? U.roundDays(line.qty / line.unitsPerDay, rates.labor.dayRounding) : 0;   // 0 sf/day = no labor
      line.laborDaysRaw = line.laborDaysOverridden ? daysOv : (line.unitsPerDay > 0 ? line.qty / line.unitsPerDay : 0);
      line.laborDays = line.laborDaysOverridden ? daysOv : line.laborDaysAuto;
      line.material = U.roundMoney(line.qty * (line.materialRate || 0));
      line.labor = U.roundMoney(line.laborDays * dr);
      line.perDiem = U.roundMoney(line.laborDays * perDiemDay);   // part of line.labor
      line.total = U.roundMoney(line.material + line.labor);
      return line;
    });

    var totals = { material: 0, labor: 0, perDiem: 0, laborDays: 0, subtotal: 0, tax: 0, total: 0, taxPct: num(quote.taxPct, 0), linesMissingRates: 0, linesMissingRooms: 0 };
    lines.forEach(function (l) {
      if (l.excluded) return;
      if (l.isAlternate) {   // priced for the alternates; not in the base bid
        if (l.missingRates.length) warnings.push({ level: 'info', code: 'altlinerate', lineKey: l.key,
          message: 'Alternate take-off line ' + (l.scopeLabel || l.catalogSubject) + ' (' + l.subject + '): enter ' + l.missingRates.join(' and ') + '.' });
        return;
      }
      if (l.qtyBelowTakeoff) {
        warnings.push({ level: 'warn', code: 'qtybelow', lineKey: l.key,
          message: (l.scopeLabel || l.catalogSubject) + ' (' + (l.subject || l.catalogSubject) + '): Total SQ ' + U.formatNumber(l.qty, 2) +
            ' is less than the takeoff ' + U.formatNumber(l.rawQty, 2) + '. Check it is not a typo.' });
      }
      if (l.needsRooms) {
        totals.linesMissingRooms++;
        warnings.push({ level: 'warn', code: 'needsrooms', lineKey: l.key,
          message: (l.scopeLabel || l.catalogSubject) + ' (' + (l.subject || l.catalogSubject) + '): enter the count for the scope of work, e.g. "(3) ' + l.roomNoun + ' ' + (l.scopeLabel || '') + '".' });
      }
      if (l.missingHourly && !l.missingRates.length) totals.linesMissingRates++;
      if (l.missingRates.length) {
        totals.linesMissingRates++;
        warnings.push({ level: 'warn', code: 'needsrate', lineKey: l.key,
          message: (l.scopeLabel || l.catalogSubject) + ' (' + l.catalogSubject + '): enter ' + l.missingRates.join(' and ') + '.' });
      }
      totals.material += l.material;
      totals.labor += l.labor;
      totals.perDiem += l.perDiem;
      totals.laborDays += l.laborDays;
    });
    totals.material = U.roundMoney(totals.material);
    totals.labor = U.roundMoney(totals.labor);
    totals.perDiem = U.roundMoney(totals.perDiem);
    totals.wages = U.roundMoney(totals.labor - totals.perDiem);
    totals.subtotal = U.roundMoney(totals.material + totals.labor);
    totals.tax = U.roundMoney(totals.material * totals.taxPct / 100);
    totals.total = U.roundMoney(totals.subtotal + totals.tax);

    if (lines.some(function (l) { return l.missingHourly && !l.excluded && !l.isAlternate; })) {
      warnings.unshift({ level: 'warn', code: 'needshourly',
        message: 'This job uses the ' + (area.zone === 'bay' ? 'Bay Area' : 'Local') + ' rate' + (area.city ? ' (' + area.city + ')' : '') +
          ', but that hourly rate is not set. Enter it under Rates for this quote, or in Settings.' });
    }
    Object.keys(unmapped).forEach(function (s) {
      warnings.unshift({ level: 'warn', code: 'unmapped', subject: s, message: 'Subject "' + s + '" (' + unmapped[s].rows + ' row' + (unmapped[s].rows === 1 ? '' : 's') + ') is not mapped to a catalog item and is not priced.' });
    });

    var result = {
      lines: lines,
      totals: totals,
      dayRate: dr,
      perDiemIncluded: perDiemIn,
      perDiemPerDay: num(rates.labor.dailyAdder, 0),
      laborArea: area,
      hourlyRate: U.parseNumber(hourly),
      unmapped: Object.keys(unmapped).map(function (k) { return unmapped[k]; }),
      ignored: ignored,
      warnings: warnings
    };
    // Alternates are priced separately and never change the base bid totals.
    result.alternates = priceAlternates(quote, result);
    totals.alternatesIncomplete = 0;
    result.alternates.forEach(function (a) {
      if (!a.missing.length) return;
      totals.alternatesIncomplete++;
      warnings.push({ level: 'warn', code: 'altincomplete', altId: a.id,
        message: 'Alternate #' + a.number + (a.title ? ' (' + a.title + ')' : '') + ': enter ' + a.missing.join(', ') + '.' });
    });
    return result;
  }

  /*
   * Alternates: options listed for the GC that are NOT in the base bid.
   *   kind "line": added scope: one or more items priced like normal lines (catalog item, qty, $/unit,
   *                units/day or days) -> ADD
   *   kind "swap": value engineering on one or more base lines (e.g. Class C -> Class A on some of them):
   *                set a new $/unit or change it by +/- $, and/or change units/day; with ONE line also qty or days.
   *                The total difference from those base lines is the ADD or DEDUCT.
   *   kind "lump": a typed amount, ADD or DEDUCT
   * Numbered #1, #2 ... in list order ("ADD ALTERNATE #1", "DEDUCT ALTERNATE #2").
   */

  /** Added-scope items (older files kept one item's fields on the alternate itself). */
  function altItems(a) {
    if (Array.isArray(a.items)) return a.items;
    if (a.catalogSubject === undefined) return [];
    return [{ catalogSubject: a.catalogSubject, qty: a.qty, height: a.height, materialRate: a.materialRate, unitsPerDay: a.unitsPerDay, laborDays: a.laborDays }];
  }
  /** Base lines a swap applies to (older files had one lineKey). */
  function altLineKeys(a) {
    if (Array.isArray(a.lineKeys)) return a.lineKeys;
    return a.lineKey ? [a.lineKey] : [];
  }

  function priceAlternates(quote, priced) {
    var rates = quote.rates || {};
    var catalog = (rates.catalog || []).map(normalizeCatalogItem);
    var manualRates = rates.rateEntry !== 'catalog';
    var labor = rates.labor || {};
    var dr = priced.dayRate;
    var taxPct = num(quote.taxPct, 0);
    var lineByKey = {};
    priced.lines.forEach(function (l) { lineByKey[l.key] = l; });
    function n(v) { return v === undefined || v === null || String(v).trim() === '' ? null : U.parseNumber(v); }
    function commonUnit(list) {
      var u = list.length ? list[0].unit : null;
      return list.every(function (x) { return x.unit === u; }) ? u : null;
    }
    function uniq(list) { var seen = {}; return list.filter(function (x) { if (!x || seen[x]) return false; seen[x] = true; return true; }); }

    return (quote.alternates || []).map(function (a, i) {
      var r = { id: a.id, number: i + 1, kind: a.kind, title: String(a.title || '').trim(), missing: [], material: 0, labor: 0, signed: 0 };
      if (a.kind === 'lump') {
        var amt = n(a.amount);
        if (amt === null) r.missing.push('amount');
        r.signed = U.roundMoney((a.direction === 'deduct' ? -1 : 1) * Math.abs(amt || 0));
        r.description = '';
      } else if (a.kind === 'line') {
        var items = altItems(a);
        var multi = items.length > 1;
        if (!items.length) r.missing.push('an item');
        r.items = items.map(function (it, j) {
          var pre = multi ? 'item ' + (j + 1) + ': ' : '';
          var cat = findCatalogItem(catalog, it.catalogSubject);
          if (!cat) { r.missing.push(pre + 'catalog item'); return { unit: null, qty: 0, material: 0, labor: 0, laborDays: 0, description: '' }; }
          var qty = n(it.qty), mr = n(it.materialRate), upd = n(it.unitsPerDay), days = n(it.laborDays);
          if (!manualRates) { if (mr === null) mr = cat.materialRate; if (upd === null) upd = cat.unitsPerDay; }
          if (qty === null) r.missing.push(pre + 'quantity');
          if (mr === null) r.missing.push(pre + 'material $/' + cat.unit);
          if (upd === null && days === null) r.missing.push(pre + cat.unit + '/day');
          var x = { catalogSubject: cat.subject, description: cat.description || cat.subject, unit: cat.unit, qty: qty || 0, materialRate: mr, unitsPerDay: upd };
          x.height = cat.unit === 'sf' ? U.parseFeet(it.height) : null;
          x.linealFt = cat.unit === 'sf' ? (x.height ? Math.ceil(x.qty / x.height - 1e-9) : null) : (cat.unit === 'lf' ? x.qty : null);
          x.laborDays = days !== null ? days : (upd > 0 ? U.roundDays(x.qty / upd, labor.dayRounding) : 0);
          x.laborDaysEntered = days !== null;
          x.material = U.roundMoney(x.qty * (mr || 0));
          x.labor = U.roundMoney(x.laborDays * dr);
          return x;
        });
        r.items.forEach(function (x) { r.material += x.material; r.labor += x.labor; });
        r.material = U.roundMoney(r.material); r.labor = U.roundMoney(r.labor);
        r.signed = U.roundMoney(r.material + r.labor);
        r.unit = commonUnit(r.items.filter(function (x) { return x.unit; }));
        r.qty = r.unit ? r.items.reduce(function (t, x) { return t + x.qty; }, 0) : null;
        r.description = uniq(r.items.map(function (x) { return x.description; })).join('; ');
        if (r.items.length === 1) {   // single item: same fields as before
          ['height', 'linealFt', 'materialRate', 'unitsPerDay', 'laborDays', 'laborDaysEntered'].forEach(function (f) { r[f] = r.items[0][f]; });
        }
      } else if (a.kind === 'takeoff') {
        // Alternate take-off lines ("FRP-alt-8'"), priced on the Pricing tab like base lines, summed.
        var tkeys = altLineKeys(a);
        var tl = tkeys.map(function (k) { return lineByKey[k]; }).filter(function (l) { return l && !l.excluded && l.isAlternate; });
        r.staleLines = tkeys.length - tl.length;
        r.takeoffLines = tl;
        if (!tl.length) r.missing.push('take-off line');
        tl.forEach(function (l) {
          if (l.missingRates.length || l.missingHourly) r.missing.push((l.missingRates.length ? l.missingRates.join(' and ') : 'hourly rate') + ' on ' + (l.scopeLabel || l.subject));
          r.material += l.material; r.labor += l.labor;
        });
        r.material = U.roundMoney(r.material); r.labor = U.roundMoney(r.labor);
        r.signed = U.roundMoney(r.material + r.labor);
        r.unit = commonUnit(tl);
        r.qty = r.unit ? tl.reduce(function (t, l) { return t + l.qty; }, 0) : null;
        r.description = uniq(tl.map(function (l) { return l.description; })).join('; ');
      } else {   // swap
        var keys = altLineKeys(a);
        var lines = keys.map(function (k) { return lineByKey[k]; }).filter(function (l) { return l && !l.excluded && !l.isAlternate; });
        r.staleLines = keys.length - lines.length;   // picked lines no longer on the quote
        r.baseLines = lines;
        r.baseLine = lines[0] || null;
        r.changes = [];
        if (!lines.length) {
          r.missing.push('base line');
          r.description = '';
        } else {
          var single = lines.length === 1;
          var q2 = single ? n(a.qty) : null, d2 = single ? n(a.laborDays) : null;
          var m2 = n(a.materialRate), md = n(a.materialDelta), u2 = n(a.unitsPerDay);
          r.parts = lines.map(function (b) {
            var qty = q2 !== null ? q2 : b.qty;
            var rate = m2 !== null ? m2 : (md !== null && b.materialRate !== null ? U.roundMoney(b.materialRate + md) : b.materialRate);
            var upd = u2 !== null ? u2 : b.unitsPerDay;
            var days = d2 !== null ? d2
              : (u2 === null && q2 === null ? b.laborDays : (upd > 0 ? U.roundDays(qty / upd, labor.dayRounding) : 0));
            if (rate === null) r.missing.push('material $ (' + (b.scopeLabel || b.catalogSubject) + ')');
            var p = { line: b, qty: qty, materialRate: rate, unitsPerDay: upd, laborDays: days };
            p.material = U.roundMoney(U.roundMoney(qty * (rate || 0)) - b.material);   // differences from the base line
            p.labor = U.roundMoney(U.roundMoney(days * dr) - b.labor);
            return p;
          });
          r.parts.forEach(function (p) { r.material += p.material; r.labor += p.labor; });
          r.material = U.roundMoney(r.material); r.labor = U.roundMoney(r.labor);
          r.signed = U.roundMoney(r.material + r.labor);
          r.unit = commonUnit(lines);
          r.qty = r.unit ? r.parts.reduce(function (t, p) { return t + p.qty; }, 0) : null;
          r.description = uniq(lines.map(function (b) { return b.description; })).join('; ');
          var u = r.unit || 'unit';
          if (single && q2 !== null) r.changes.push('qty ' + U.formatNumber(lines[0].qty, 2) + ' → ' + U.formatNumber(q2, 2));
          if (m2 !== null) r.changes.push('material ' + (single && lines[0].materialRate !== null ? U.formatMoney(lines[0].materialRate) + ' → ' : '→ ') + U.formatMoney(m2) + '/' + u);
          else if (md !== null) r.changes.push('material ' + (md < 0 ? '−' : '+') + U.formatMoney(Math.abs(md)) + '/' + u);
          if (u2 !== null) r.changes.push(u + '/day → ' + U.formatNumber(u2, 2));
          if (single && d2 !== null) r.changes.push('labor days ' + U.formatNumber(lines[0].laborDays, 3) + ' → ' + U.formatNumber(d2, 3));
          if (single) {   // same fields as before
            r.materialRate = r.parts[0].materialRate; r.unitsPerDay = r.parts[0].unitsPerDay; r.laborDays = r.parts[0].laborDays;
            r.laborDaysEntered = d2 !== null;
          }
        }
      }
      if (taxPct && r.material) {
        r.tax = U.roundMoney(r.material * taxPct / 100);
        r.signed = U.roundMoney(r.signed + r.tax);
      }
      r.direction = r.signed < 0 ? 'deduct' : 'add';
      if (a.kind === 'lump' && a.direction === 'deduct') r.direction = 'deduct';
      r.amount = Math.abs(r.signed);
      return r;
    });
  }

  /*
   * Change order request: the same base lines, priced as cost + markup so each cost can be audited:
   *   Material  base $ + tax %            = sub-total + OHP % = total
   *   Labor     hours × $/hr (+ per diem) = sub-total + OHP % = total
   * Every number defaults from the Pricing tab and can be typed over (quote.changeOrder):
   *   { ohpPct (default 15), taxPct ('' = the quote's tax), hourlyRate ('' = the quote's union rate),
   *     layout: 'lines' (material + labor rows per line) | 'combined' (one material + one labor row),
   *     lines: { <lineKey>: { material, hours, rate } } }
   * Per diem (when included) is never shown to the GC: the change order shows it inside the hourly rate
   * (billedRate = rate + per diem / hours per day) so hours × rate still adds up; the internal view breaks it out.
   */
  var CO_DEFAULTS = { ohpPct: 15, taxPct: '', hourlyRate: '', layout: 'lines', lines: {} };

  function changeOrderSettings(quote) {
    var co = Object.assign({}, CO_DEFAULTS, quote.changeOrder || {});
    co.lines = co.lines || {};
    co.layout = co.layout === 'combined' ? 'combined' : 'lines';
    return co;
  }

  function changeOrder(quote, priced) {
    var co = changeOrderSettings(quote);
    function n(v) { return v === undefined || v === null || String(v).trim() === '' ? null : U.parseNumber(v); }
    var labor = (quote.rates && quote.rates.labor) || {};
    var hpd = num(labor.hoursPerDay, 0);
    var ohpPct = n(co.ohpPct) !== null ? n(co.ohpPct) : CO_DEFAULTS.ohpPct;
    var taxPct = n(co.taxPct) !== null ? n(co.taxPct) : priced.totals.taxPct;
    var defRate = n(co.hourlyRate) !== null ? n(co.hourlyRate) : priced.hourlyRate;
    var perDiemDay = priced.perDiemIncluded ? priced.perDiemPerDay : 0;
    var perDiemHr = hpd > 0 ? perDiemDay / hpd : 0;
    var missing = [];

    function costs(x) {   // x: { materialBase, hours, rate }
      x.tax = U.roundMoney(x.materialBase * taxPct / 100);
      x.materialSub = U.roundMoney(x.materialBase + x.tax);
      x.materialOhp = U.roundMoney(x.materialSub * ohpPct / 100);
      x.materialTotal = U.roundMoney(x.materialSub + x.materialOhp);
      x.billedRate = x.rate === null ? null : U.roundMoney(x.rate + perDiemHr);
      x.wages = U.roundMoney(x.hours * (x.rate || 0));
      x.laborSub = U.roundMoney(x.hours * (x.billedRate || 0));
      x.perDiem = U.roundMoney(x.laborSub - x.wages);
      x.laborOhp = U.roundMoney(x.laborSub * ohpPct / 100);
      x.laborTotal = U.roundMoney(x.laborSub + x.laborOhp);
      x.total = U.roundMoney(x.materialTotal + x.laborTotal);
      return x;
    }

    var lines = priced.lines.filter(function (l) { return !l.excluded && !l.isAlternate; }).map(function (l) {
      var ov = co.lines[l.key] || {};
      var m = n(ov.material), h = n(ov.hours), r = n(ov.rate);
      var x = {
        key: l.key, line: l,
        materialAuto: l.material, hoursAuto: Math.round(l.laborDays * hpd * 100) / 100, rateAuto: defRate,
        materialEntered: m !== null, hoursEntered: h !== null, rateEntered: r !== null
      };
      x.materialBase = m !== null ? m : x.materialAuto;
      x.hours = h !== null ? h : x.hoursAuto;
      x.rate = r !== null ? r : defRate;
      if (x.hours > 0 && x.rate === null) missing.push('hourly rate (' + (l.scopeLabel || l.catalogSubject) + ')');
      return costs(x);
    });

    var sum = { materialBase: 0, hours: 0, wages: 0 };
    lines.forEach(function (x) { sum.materialBase += x.materialBase; sum.hours += x.hours; sum.wages += x.wages; });
    var rates = lines.filter(function (x) { return x.hours > 0; }).map(function (x) { return x.rate; });
    var oneRate = rates.length && rates.every(function (v) { return v === rates[0]; });
    var combined = {
      materialBase: U.roundMoney(sum.materialBase),
      hours: Math.round(sum.hours * 100) / 100,
      // One rate for all lines: use it. Mixed rates: the average, so hours × rate is still the labor cost.
      rate: oneRate ? rates[0] : (sum.hours > 0 ? U.roundMoney(sum.wages / sum.hours) : defRate),
      blendedRate: !oneRate && rates.length > 1
    };
    costs(combined);
    if (!oneRate && rates.length > 1) {   // keep wages exactly the sum of the lines
      combined.wages = U.roundMoney(sum.wages);
    }
    var t = { material: 0, labor: 0, total: 0 };
    if (co.layout === 'combined') {
      t = { material: combined.materialTotal, labor: combined.laborTotal, total: combined.total };
    } else {
      lines.forEach(function (x) { t.material += x.materialTotal; t.labor += x.laborTotal; });
      t.material = U.roundMoney(t.material); t.labor = U.roundMoney(t.labor); t.total = U.roundMoney(t.material + t.labor);
    }
    return {
      layout: co.layout, ohpPct: ohpPct, taxPct: taxPct, hourlyRate: defRate, hoursPerDay: hpd,
      perDiemIncluded: !!priced.perDiemIncluded, perDiemPerDay: perDiemDay, perDiemPerHour: perDiemHr,
      lines: lines, combined: combined, totals: t, missing: missing
    };
  }

  global.Pricing = {
    priceAlternates: priceAlternates,
    isAltSubject: isAltSubject,
    stripAlt: stripAlt,
    altItems: altItems,
    altLineKeys: altLineKeys,
    changeOrder: changeOrder,
    changeOrderSettings: changeOrderSettings,
    CO_DEFAULTS: CO_DEFAULTS,
    NOUNS: NOUNS,
    IGNORE: IGNORE,
    price: price,
    dayRate: dayRate,
    cityFromAddress: cityFromAddress,
    laborArea: laborArea,
    rowQuantity: rowQuantity,
    QTY_SOURCES: QTY_SOURCES,
    subjectQtySetting: subjectQtySetting,
    explicitRowQuantity: explicitRowQuantity,
    rowUnit: rowUnit,
    resolveSubject: resolveSubject,
    findCatalogItem: findCatalogItem,
    normalizeCatalogItem: normalizeCatalogItem
  };
})(window);
