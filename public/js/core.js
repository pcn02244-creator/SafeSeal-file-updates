/* ══════════════════════════════════════════════════════
   core.js — 클라이언트 전용 비즈니스 로직
   데이터 저장: Supabase (localStorage는 세션 캐시)
══════════════════════════════════════════════════════ */
const CORE_JS_VERSION = '20261216F';

const APP_VERSION    = 'v20260707F';
const EXCHANGE_RATE  = 1511.26;
const SB_URL         = 'https://ydekxlonxjwfhdhhbpdc.supabase.co';
const SB_KEY         = 'sb_publishable_aCdcvXkU_hz35DpyrmSCkw_F8TYKZUJ';

let _sb = null;
let _sbFailed = false;
function getSB() {
  if (_sbFailed) return null;
  if (!_sb && window.supabase) {
    try {
      _sb = window.supabase.createClient(SB_URL, SB_KEY);
    } catch(e) {
      _sbFailed = true;
      console.error('Supabase createClient 실패:', e.message);
      return null;
    }
  }
  return _sb;
}

// ── 활성 배치 날짜 관리 (날짜별 데이터 선택) ─────────
function getActiveBatch() {
  return localStorage.getItem('active_batch_date') || new Date().toISOString().slice(0, 10);
}
function setActiveBatch(date) {
  localStorage.setItem('active_batch_date', date || new Date().toISOString().slice(0, 10));
}

// ── master_jobs 배치 전체 조회 (공통 헬퍼) ───────────
// columns : 'col1, col2' 또는 ['col1','col2'] — 기본값: 'order_no, pn, sn, po, tkm_no'
// batchDate: 조회 배치 날짜 (생략 시 getActiveBatch() 사용)
// 반환     : row[] (오류 시 빈 배열)
async function fetchMasterJobsBatch(columns, batchDate) {
  const sb = getSB();
  if (!sb) return [];
  const targetBatch = batchDate || getActiveBatch();
  if (!targetBatch) return [];
  const PAGE      = 1000;
  const selectStr = Array.isArray(columns) ? columns.join(', ')
                  : (columns || 'order_no, pn, sn, po, tkm_no');
  try {
    const { count } = await sb.from('master_jobs')
      .select('*', { count: 'exact', head: true })
      .eq('batch_date', targetBatch);
    if (!count || count === 0) return [];
    const pageCount   = Math.ceil(count / PAGE);
    const pageResults = await Promise.all(
      Array.from({ length: pageCount }, (_, i) =>
        sb.from('master_jobs')
          .select(selectStr)
          .eq('batch_date', targetBatch)
          .range(i * PAGE, (i + 1) * PAGE - 1)
      )
    );
    console.log(`[fetchMasterJobsBatch] 배치 ${targetBatch}: ${count}건 로드`);
    return pageResults.flatMap(r => r.data || []);
  } catch(e) {
    console.warn('[fetchMasterJobsBatch] 오류:', e.message);
    return [];
  }
}

// master_jobs에 존재하는 모든 배치 날짜 목록 조회 (최신순)
// ASC 1000행 + DESC 1000행 유니온 → 오래된 소량 배치와 최신 대량 배치를 동시에 커버
async function fetchAllBatchDates() {
  const sb = getSB();
  if (!sb) return [];
  try {
    const [asc, desc] = await Promise.all([
      sb.from('master_jobs').select('batch_date').order('batch_date', { ascending: true }),
      sb.from('master_jobs').select('batch_date').order('batch_date', { ascending: false }),
    ]);
    const dates = new Set([
      ...(asc.data  || []).map(r => r.batch_date),
      ...(desc.data || []).map(r => r.batch_date),
    ]);
    return [...dates].filter(Boolean).sort().reverse(); // 최신순
  } catch(e) {
    console.warn('[fetchAllBatchDates] 오류:', e.message);
    return [];
  }
}

// ── localStorage 읽기 캐시 래퍼 ─────────────────────────
// ⚠️ DB.xxx.get() : Supabase에서 initData()로 채운 읽기 전용 캐시
// ⚠️ DB.xxx.set() : 캐시 갱신 + Supabase 백그라운드 동기화 (쓰기는 각 페이지에서 Supabase 직접 호출)
const DB = {
  _g: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  _s: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
  parts:        { get: () => DB._g('parts')         || [], set: v => { DB._s('parts', v);        _sbSync('parts', v); } },
  usage:        { get: () => DB._g('usage')         || [], set: v => { DB._s('usage', v);         _sbSync('usage', v); } },
  lots:         { get: () => DB._g('lots')          || [], set: v => { DB._s('lots', v);          _sbSync('lots', v); } },
  processCosts: { get: () => DB._g('process_costs') || {}, set: v => { DB._s('process_costs', v); _sbSync('process_costs', v); } },
};

// Supabase 동기화 (백그라운드, 캐시 갱신용)
// 이 함수는 직접 쓰기가 아닌 캐시 → Supabase 미러링 용도
async function _sbSync(table, data) {
  const sb = getSB();
  if (!sb) {
    console.warn('[core] _sbSync 스킵 — Supabase 미연결, 테이블:', table);
    return;
  }
  try {
    if (table === 'process_costs') {
      const rows = Object.entries(data).map(([key, v]) => ({ key, name: v.name, usd: v.usd, krw: v.krw }));
      const { error } = await sb.from('process_costs').upsert(rows, { onConflict: 'key' });
      if (error) console.warn('[core] _sbSync process_costs 실패:', error.message);
    } else if (table === 'parts') {
      const { error } = await sb.from('parts').upsert(data, { onConflict: 'part_number' });
      if (error) console.warn('[core] _sbSync parts 실패:', error.message);
    } else {
      const { error } = await sb.from(table).upsert(data, { onConflict: 'id' });
      if (error) console.warn('[core] _sbSync ' + table + ' 실패:', error.message);
    }
  } catch(e) { console.warn('[core] _sbSync 오류 (table=' + table + '):', e.message); }
}

// ── 초기화: Supabase에서 읽어 로컬 캐시 갱신 ─────────
async function initData() {
  const sb = getSB();
  if (!sb) {
    // Supabase 없을 때 백업 JSON으로 폴백
    if (localStorage.getItem('data_initialized')) return;
    try {
      const base = (() => { const s = location.pathname.split('/'); return s.length > 2 && s[1] ? '/' + s[1] : ''; })();
      const [parts, usage, lots, pc] = await Promise.all([
        fetch(`${base}/data/parts.json`).then(r => r.json()),
        fetch(`${base}/data/usage.json`).then(r => r.json()),
        fetch(`${base}/data/lots.json`).then(r => r.json()),
        fetch(`${base}/data/process_costs.json`).then(r => r.json()),
      ]);
      DB._s('parts', parts); DB._s('usage', usage); DB._s('lots', lots); DB._s('process_costs', pc);
      localStorage.setItem('data_initialized', '1');
    } catch(e) { console.warn('초기 데이터 로드 실패:', e); }
    return;
  }

  // Supabase에서 최신 데이터 로드
  try {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000));
    const [p, u, l, c] = await Promise.race([
      Promise.all([
        sb.from('parts').select('*').order('id'),
        sb.from('usage').select('*').order('id'),
        sb.from('lots').select('*').order('id'),
        sb.from('process_costs').select('*'),
      ]),
      timeout,
    ]);
    if (p.data) {
      // alt_numbers: Supabase 테이블에 해당 컬럼 없으면 parts.json에서 보강
      let sbParts = p.data;
      try {
        const _base = (() => { const s = location.pathname.split('/'); return s.length > 2 && s[1] ? '/' + s[1] : ''; })();
        const jsonParts = await fetch(`${_base}/data/parts.json`).then(r => r.json());
        const altMap = {};
        jsonParts.forEach(jp => { if (jp.alt_numbers?.length) altMap[jp.part_number] = jp.alt_numbers; });
        sbParts = sbParts.map(sp => sp.alt_numbers ? sp : { ...sp, alt_numbers: altMap[sp.part_number] });
      } catch {}
      DB._s('parts', sbParts);
    }
    if (u.data) DB._s('usage', u.data);
    if (l.data) DB._s('lots', l.data);
    if (c.data) {
      const obj = {};
      c.data.forEach(r => { obj[r.key] = { name: r.name, usd: r.usd, krw: r.krw }; });
      DB._s('process_costs', obj);
    }
    if (!p.data?.length) try { await _uploadBackupData(sb); } catch(e) { console.warn('backup upload 실패:', e.message); }
  } catch(e) {
    console.error('[core] initData Supabase 로드 실패 — 테이블이 존재하는지 확인하세요 (parts/usage/lots/process_costs):', e.message);
  }
}

async function _uploadBackupData(sb) {
  try {
    const base = (() => { const s = location.pathname.split('/'); return s.length > 2 && s[1] ? '/' + s[1] : ''; })();
    const [parts, usage, lots, pc] = await Promise.all([
      fetch(`${base}/data/parts.json`).then(r => r.json()),
      fetch(`${base}/data/usage.json`).then(r => r.json()),
      fetch(`${base}/data/lots.json`).then(r => r.json()),
      fetch(`${base}/data/process_costs.json`).then(r => r.json()),
    ]);
    const pcRows = Object.entries(pc).map(([key, v]) => ({ key, name: v.name, usd: v.usd, krw: v.krw }));
    await Promise.all([
      sb.from('parts').upsert(parts, { onConflict: 'part_number' }),
      sb.from('usage').upsert(usage, { onConflict: 'id' }),
      sb.from('lots').upsert(lots,  { onConflict: 'id' }),
      sb.from('process_costs').upsert(pcRows, { onConflict: 'key' }),
    ]);
    // 로컬 캐시 갱신
    DB._s('parts', parts); DB._s('usage', usage); DB._s('lots', lots); DB._s('process_costs', pc);
    console.log('✅ Supabase 초기 데이터 업로드 완료');
  } catch(e) { console.warn('초기 데이터 업로드 실패:', e); }
}

// ── 헬퍼 ─────────────────────────────────────────────
function roundKRW(usd) { return Math.round(usd * EXCHANGE_RATE / 100) * 100; }

function normalizeProcessKey(raw) {
  const t = (raw || '').toUpperCase().trim();
  if (t.includes('WIPE'))   return 'WIPE DOWN';
  if (t.includes('CHEM'))   return 'CHEM SOAK';
  if (t.includes('REFURB')) return 'REFURB';
  return t;
}

function readFileAsArrayBuffer(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload  = e => res(e.target.result);
    fr.onerror = rej;
    fr.readAsArrayBuffer(file);
  });
}

async function _drmBridgeParse(file, type) {
  // 먼저 ping으로 브리지 가용 여부 확인 (2초 이내 응답 없으면 미가동으로 판단)
  try {
    await fetch('http://localhost:3001/ping', { signal: AbortSignal.timeout(2000) });
  } catch {
    throw new Error('drm-bridge 미실행 — localhost:3001에 연결할 수 없습니다');
  }
  const form = new FormData();
  form.append('file', file);
  form.append('type', type || 'mes');
  let res;
  try {
    res = await fetch('http://localhost:3001/drm-convert', { method: 'POST', body: form, signal: AbortSignal.timeout(60000) });
  } catch(e) {
    const msg = e?.name === 'TimeoutError' || String(e?.message).includes('timed out')
      ? 'DRM 변환 시간 초과 (60초) — 파일이 너무 크거나 브리지 서버가 응답하지 않습니다'
      : 'DRM 브리지 연결 오류: ' + e.message;
    throw new Error(msg);
  }
  if (!res.ok) throw new Error('DRM 브리지 오류 ' + res.status);
  const csv = await res.text();
  return XLSX.read(csv, { type: 'string' });
}

function _isDrmWorkbook(wb) {
  try {
    const sh = wb.Sheets[wb.SheetNames[0]];
    const a1 = sh && sh['A1'];
    const v  = a1 ? String(a1.v || a1.w || '') : '';
    return /drm|fasoo|encrypt/i.test(v);
  } catch { return false; }
}

async function parseExcel(file, drmType) {
  const buf = await readFileAsArrayBuffer(file);
  let wb;
  try {
    wb = XLSX.read(buf, { cellText: true, raw: false });
  } catch (e) {
    if (drmType) return await _drmBridgeParse(file, drmType);
    throw new Error('파일을 읽을 수 없습니다: ' + e.message);
  }
  if (drmType && _isDrmWorkbook(wb)) return await _drmBridgeParse(file, drmType);
  return wb;
}

// ── 견적 생성 ─────────────────────────────────────────
async function generateQuotation(mesFile, masterFile) {
  // SheetJS가 XLS 특정 컬럼을 바이너리로 오독하는 문제 → drm-bridge(Excel COM) 우선 사용
  let mesWb;
  try {
    mesWb = await _drmBridgeParse(mesFile, 'mes');
  } catch(e) {
    mesWb = await parseExcel(mesFile);
    if (_isDrmWorkbook(mesWb)) throw new Error('DRM 변환 실패 (' + e.message + '). drm-bridge가 실행 중인지 확인하세요.');
  }
  const mesAllRows  = XLSX.utils.sheet_to_json(mesWb.Sheets[mesWb.SheetNames[0]], { header: 1, defval: '' });

  // 헤더 탐색 (trim 비교)
  let mesHeaderRow = 0, mesOrderCol = 3;
  const ORDER_COL_NAMES = ['반입번호', '반출번호', '수주번호'];
  outer: for (let ri = 0; ri < Math.min(10, mesAllRows.length); ri++) {
    const row = mesAllRows[ri];
    for (let ci = 0; ci < row.length; ci++) {
      if (ORDER_COL_NAMES.includes(String(row[ci] || '').trim())) {
        mesHeaderRow = ri; mesOrderCol = ci; break outer;
      }
    }
  }
  const hdr = mesAllRows[mesHeaderRow];
  function _findMesCol(name, def) {
    for (let ci = 0; ci < hdr.length; ci++) {
      if (String(hdr[ci]||'').trim() === name) return ci;
    }
    return def;
  }
  const COL_ORDER   = mesOrderCol;
  const COL_SN      = _findMesCol('SN', 5);
  const COL_PROCESS = _findMesCol('SafeSeal타입', 2);
  const COL_MATPN   = _findMesCol('사용자재목록', 8);
  const COL_MATQTY  = _findMesCol('사용수량목록', 9);
  // Retainer Ring Re-Work: 헤더에서 탐색 (없으면 D열=index 3 폴백)
  const COL_RETAINER_REWORK = (() => {
    for (let ci = 0; ci < hdr.length; ci++) {
      const h = String(hdr[ci] || '').toLowerCase().replace(/[\s\-_]/g, '');
      if (h.includes('retainer') && (h.includes('rework') || h.includes('리워크'))) return ci;
    }
    return 3;
  })();

  const mesGroups = {};
  for (let i = mesHeaderRow + 1; i < mesAllRows.length; i++) {
    const r = mesAllRows[i];
    const orderNo = String(r[COL_ORDER] || '').trim();
    if (!orderNo) continue;
    const snField  = String(r[COL_SN] || '').trim();
    const spaceIdx = snField.indexOf(' ');
    const pn = spaceIdx > 0 ? snField.slice(0, spaceIdx) : snField;
    const sn = spaceIdx > 0 ? snField.slice(spaceIdx + 1) : '';
    const processType = normalizeProcessKey(String(r[COL_PROCESS] || ''));
    const matPN  = String(r[COL_MATPN] || '').trim();
    const matQty = parseInt(String(r[COL_MATQTY] || '').replace(/[^0-9]/g, '')) || 0;
    const _reworkVal = String(r[COL_RETAINER_REWORK] || '').trim().toUpperCase();
    const hasReworkFlag = /^(Y|O|YES|1|TRUE|있음|해당)$/.test(_reworkVal);
    if (!mesGroups[orderNo]) mesGroups[orderNo] = { processType, pn, sn, materials: [], hasRetainerRework: false };
    if (hasReworkFlag) mesGroups[orderNo].hasRetainerRework = true;
    if (matPN) mesGroups[orderNo].materials.push({ pn: matPN, qty: matQty || 1 });
  }
  // MES 캐시 저장
  try { localStorage.setItem('mes_rows_cache', JSON.stringify(mesAllRows)); } catch {}
  try { localStorage.setItem('mes_order_nos_cache', JSON.stringify(Object.keys(mesGroups))); } catch {}

  const now = new Date().toISOString();
  let masterTargets = [];
  let msRows = [];
  if (masterFile) {
    // 마스터파일 업로드됨 → 파싱 후 캐시 저장
    const masterWb = await parseExcel(masterFile, 'master');
    const msName   = masterWb.SheetNames.find(n => /safeseal master/i.test(n))
                     || masterWb.SheetNames[1] || masterWb.SheetNames[0];
    msRows = XLSX.utils.sheet_to_json(masterWb.Sheets[msName], { header: 1, defval: '' });
    try { localStorage.setItem('master_rows_cache', JSON.stringify(msRows)); } catch {}
    for (let i = 2; i < msRows.length; i++) {
      const r        = msRows[i];
      const clnDate  = String(r[19] || '').trim();
      const delivery = String(r[20] || '').trim();
      const orderNo  = String(r[10] || '').trim();
      if (!clnDate || delivery || !orderNo) continue;
      if (!mesGroups[orderNo]) continue;
      masterTargets.push({
        orderNo, pn: String(r[6]||'').trim(), sn: String(r[7]||'').trim(),
        po: String(r[8]||'').trim(), tkmNo: String(r[9]||'').trim(),
        fab: String(r[4]||'').trim(),      // TSV 라인 감지용
        customer: String(r[3]||'').trim(), // D열: Customer Name
        clnDate,
      });
    }
    // Supabase 동기화 — strict/broad 두 세트를 병렬 upsert (두 집합의 order_no가 겹치지 않음)
    const sb = getSB();
    if (sb && (masterTargets.length || msRows.length >= 3)) {
      const batchDate = now.slice(0, 10);
      const upsertPromises = [];

      // [A] strict rows — cln_date 포함 행
      if (masterTargets.length) {
        const rows = masterTargets.map(t => ({
          order_no: t.orderNo, pn: t.pn, sn: t.sn,
          po: t.po, tkm_no: t.tkmNo, cln_date: now, synced_at: now,
          batch_date: batchDate,
        }));
        upsertPromises.push(
          sb.from('master_jobs').upsert(rows, { onConflict: 'order_no,batch_date' })
            .then(() => {
              setActiveBatch(batchDate);
              console.log(`✅ master_jobs strict 동기화: ${rows.length}건 (배치: ${batchDate})`);
            })
            .catch(e => console.warn('master_jobs 동기화 오류:', e.message))
        );
      }

      // [B] broad rows — strict 미통과 행 (검증 전용, 파일 업로드 시에만 실행)
      if (msRows.length >= 3) {
        const strictKeys = new Set(masterTargets.map(t => t.orderNo));
        const keyMap = {};
        for (let i = 2; i < msRows.length; i++) {
          const r   = msRows[i];
          const po  = String(r[8]  || '').trim().toUpperCase();
          const sn  = String(r[7]  || '').trim().replace(/\s/g, '').toUpperCase();
          const ono = String(r[10] || '').trim();
          const pn  = String(r[6]  || '').trim();
          const tkm = String(r[9]  || '').trim();
          if (!po && !ono) continue;
          const key = ono || `po:${po}`;
          if (strictKeys.has(key)) continue;
          const prev = keyMap[key];
          if (!prev || (!prev.sn && sn)) {
            keyMap[key] = { order_no: key, pn: pn||null, sn: sn||null, po: po||null,
                            tkm_no: tkm||null, batch_date: batchDate, synced_at: now };
          }
        }
        const verRows = Object.values(keyMap);
        if (verRows.length) {
          upsertPromises.push(
            sb.from('master_jobs').upsert(verRows, { onConflict: 'order_no,batch_date' })
              .then(() => console.log(`✅ 검증용 전체 PO 누적: ${verRows.length}건`))
              .catch(e => console.warn('검증용 PO 누적 오류:', e.message))
          );
        }
      }

      await Promise.all(upsertPromises);
    }
  } else {
    // 마스터파일 없음 → Supabase master_jobs에서 직접 로드 (active batch 기준)
    // ※ 배치 필터 필수 — 전체 스캔 시 날짜별 중복 PO 발생
    const allMj = await fetchMasterJobsBatch('order_no, pn, sn, po, tkm_no');
    // master_rows_cache에서 fab 정보 보충 (master_jobs에는 fab 컬럼 없음)
    const _fabByOrder = {}, _customerByOrder = {};
    try {
      const mc = JSON.parse(localStorage.getItem('master_rows_cache') || '[]');
      for (let i = 2; i < mc.length; i++) {
        const mr = mc[i];
        const ono = String(mr[10] || '').trim();
        if (ono) {
          _fabByOrder[ono]      = String(mr[4] || '').trim();
          _customerByOrder[ono] = String(mr[3] || '').trim();
        }
      }
    } catch {}
    if (allMj.length > 0) {
      masterTargets = allMj.map(r => ({
        orderNo: r.order_no, pn: r.pn || '', sn: r.sn || '',
        po: r.po || '', tkmNo: r.tkm_no || '',
        fab:      _fabByOrder[r.order_no]      || '',
        customer: _customerByOrder[r.order_no] || '',
      }));
    }
    if (!masterTargets.length) throw new Error('마스터 데이터가 없습니다. 관리자가 마스터파일을 한 번 업로드해야 합니다.');
    // 파일 없이는 broad sync 불가 — msRows는 빈 배열 유지
  }

  const parts = DB.parts.get();
  const usage = DB.usage.get();
  const partPriceMap = {};
  for (const p of parts) {
    const cum      = usage.filter(u => u.part_number === p.part_number).reduce((s, u) => s + u.quantity, 0);
    const exceeded = p.qty_threshold > 0 && cum >= p.qty_threshold;
    // price_override가 설정된 경우 임계치 로직 무시하고 그 값을 강제 사용
    const hasOverride = p.price_override != null && Number(p.price_override) > 0;
    const unitPrice   = hasOverride
      ? Number(p.price_override)
      : (exceeded ? Number(p.price_to_be) : Number(p.price_as_is));
    const priceStatus = hasOverride ? 'Fixed' : (exceeded ? 'To-be' : 'As-is');
    const info = {
      unitPrice,
      unit: p.unit, unitSize: p.unit_size || 1,
      description: p.description, partType: p.type,
      priceStatus, canonicalPN: p.part_number,
    };
    partPriceMap[p.part_number] = info;
    if (Array.isArray(p.alt_numbers)) p.alt_numbers.forEach(alt => { partPriceMap[alt] = info; });
  }

  const processCosts = DB.processCosts.get();
  const quotation = [], issues = [];
  const REFURB_ONLY_TYPES = ['Retainer', 'Lead In', 'Screw'];

  for (const target of masterTargets) {
    const { orderNo, pn, sn, po, tkmNo } = target;
    const mes = mesGroups[orderNo];
    if (!mes) {
      issues.push({ 수주번호: orderNo, po, pn, sn, issue: 'MES 데이터 없음',
        detail: `마스터에 있으나 MES 파일에 "${orderNo}" 없음`, action: 'MES 파일 기간 확인 또는 수주번호 재확인' });
      continue;
    }
    if (mes.pn && mes.pn !== pn) {
      issues.push({ 수주번호: orderNo, po, pn, sn, issue: 'PN 불일치',
        detail: `마스터 PN: ${pn} / MES PN: ${mes.pn}`, action: 'PN 확인 필요 — 마스터 기준으로 견적 생성됨' });
    } else if (mes.sn && mes.sn !== sn) {
      issues.push({ 수주번호: orderNo, po, pn, sn, issue: 'SN 불일치',
        detail: `마스터 SN: ${sn} / MES SN: ${mes.sn}`, action: 'SN 확인 필요 — 마스터 기준으로 견적 생성됨' });
    }
    const procCost = processCosts[mes.processType];
    if (!procCost) {
      issues.push({ 수주번호: orderNo, po, pn, sn, issue: 'Process 단가 누락',
        detail: `공정 타입 "${mes.processType}" 단가 없음`, action: '공정 단가 설정 확인' });
      continue;
    }
    const isWipeDown = mes.processType === 'WIPE DOWN';
    let hasBlockingIssue = false;
    const replParts = [];
    for (const mat of mes.materials) {
      const pi = partPriceMap[mat.pn];
      if (!pi || pi.unitPrice <= 0) {
        issues.push({ 수주번호: orderNo, po, pn, sn, issue: 'Replacement Part 단가 누락',
          detail: `파트 "${mat.pn}" 단가 정보 없음`, action: '파트 단가 시스템에서 해당 파트 등록/단가 입력' });
        hasBlockingIssue = true; continue;
      }
      // A0405465(기본 Screw): 15개 = 1 SET → set 단위로 청구
      const _calcBillingQty = (pn, mesQty) => {
        if (pn === BASIC_SCREW_PN) return Math.max(1, Math.round(mesQty / BASIC_SCREW_UNIT));
        const us = pi.unitSize > 1 ? pi.unitSize : 1;
        return us > 1 ? Math.round(mesQty / us) : mesQty;
      };
      if (isWipeDown && REFURB_ONLY_TYPES.includes(pi.partType)) {
        const billingQty  = _calcBillingQty(mat.pn, mat.qty);
        issues.push({ 수주번호: orderNo, po, pn, sn, issue: '공정-파트 불일치',
          detail: `${mes.processType} 공정에 ${pi.partType}(${mat.pn}) 발생 — MES 입력 오류 가능성. 해당 파트는 견적에서 제외됨.`,
          action: 'MES 확인 후 이상 없으면 [수동 포함] 클릭', canManualInclude: true,
          manualData: { 수주번호: orderNo, po, pn, sn, tkmNo, process: mes.processType,
            processName: procCost.name, processUSD: procCost.usd, processKRW: procCost.krw,
            excludedPart: { pn: pi.canonicalPN||mat.pn, description: pi.description, partType: pi.partType,
              unit: pi.unit, unitSize: pi.unitSize, mesQty: mat.qty, qty: billingQty,
              unitPriceUSD: pi.unitPrice, unitPriceKRW: roundKRW(pi.unitPrice),
              totalUSD: pi.unitPrice*billingQty, totalKRW: roundKRW(pi.unitPrice*billingQty),
              priceStatus: pi.priceStatus } } });
        continue;
      }
      const billingQty = _calcBillingQty(mat.pn, mat.qty);
      const totalUSD   = pi.unitPrice * billingQty;
      replParts.push({
        pn: pi.canonicalPN||mat.pn, description: pi.description, partType: pi.partType,
        unit: pi.unit, unitSize: pi.unitSize, mesQty: mat.qty, qty: billingQty,
        unitPriceUSD: pi.unitPrice, unitPriceKRW: roundKRW(pi.unitPrice),
        totalUSD, totalKRW: roundKRW(totalUSD), priceStatus: pi.priceStatus,
      });
    }
    if (hasBlockingIssue) continue;
    const replTotalUSD = replParts.reduce((s, p) => s + p.totalUSD, 0);
    const replTotalKRW = replParts.reduce((s, p) => s + p.totalKRW, 0);

    // ── TSV 라인 감지 → Resistivity Test 항목 추가 ──────────────────────
    // fab 컬럼(마스터 [4]) 에 'TSV' 포함 시 자동 추가
    // 기본 단가: $60 / ₩90,700 (= round(1511.26 × 60, -2))
    const RESIST_USD_DEFAULT = 60;
    const RESIST_KRW_DEFAULT = 90700;
    const addonItems = [];
    const isTsvLine = target.fab && /tsv/i.test(target.fab);
    if (isTsvLine) {
      const resistCost = processCosts['RESISTIVITY_TEST'];
      addonItems.push({
        type: 'RESISTIVITY_TEST',
        name: (resistCost && resistCost.name) || 'Resistivity Test',
        usd:  (resistCost && resistCost.usd  != null) ? resistCost.usd  : RESIST_USD_DEFAULT,
        krw:  (resistCost && resistCost.krw  != null) ? resistCost.krw  : RESIST_KRW_DEFAULT,
      });
    }
    // ── MES D열 Retainer Ring Re-Work 감지 ─────────────────────────────
    if (mes.hasRetainerRework) {
      addonItems.push({
        type: 'RETAINER_REWORK',
        name: 'Retainer Ring Re-Work',
        usd:  44.43,
        krw:  67100,
      });
    }
    const addonTotalUSD = addonItems.reduce((s, a) => s + a.usd, 0);
    const addonTotalKRW = addonItems.reduce((s, a) => s + a.krw, 0);

    quotation.push({
      수주번호: orderNo, po, pn, sn, tkmNo, fab: target.fab || '', customer: target.customer || '',
      process: mes.processType,
      processName: procCost.name, processUSD: procCost.usd, processKRW: procCost.krw,
      replParts, replTotalUSD, replTotalKRW,
      addonItems, addonTotalUSD, addonTotalKRW,
      totalUSD: procCost.usd + replTotalUSD + addonTotalUSD,
      totalKRW: procCost.krw + replTotalKRW + addonTotalKRW,
    });
  }

  // quotation_amounts_cache save for shipment auto-load (기존 캐시에 병합)
  try {
    const _BREAKDOWN_TYPES = ['Wafer Seal','Wafer Shipping','Contact Pin','Retainer','Screw','Lead In'];
    const amtCache = JSON.parse(localStorage.getItem('quotation_amounts_cache') || '{}');
    for (const q of quotation) {
      const breakdown = {};
      _BREAKDOWN_TYPES.forEach(type => {
        const ps = q.replParts.filter(p => p.partType === type);
        if (ps.length) {
          breakdown[type] = {
            usd: ps.reduce((s,p) => s + p.totalUSD, 0),
            krw: ps.reduce((s,p) => s + p.totalKRW, 0),
          };
        }
      });
      const entry = {
        usd: q.totalUSD, krw: q.totalKRW, source: 'auto',
        processUSD: q.processUSD, processKRW: q.processKRW,
        sn: q.sn, po: q.po, tkmNo: q.tkmNo,
        breakdown,
      };
      amtCache[q.sn] = entry;
      if (q.po) amtCache[q.po] = entry;
    }
    localStorage.setItem('quotation_amounts_cache', JSON.stringify(amtCache));
  } catch (e) {}

  // ── Supabase-only 견적: master_rows_cache 견적 데이터 갱신 (buildMasterFillResult 호환) ──
  // 기존 행(같은 수주번호) → 견적 최신 PN/SN/PO/TKM으로 업데이트 + cln_date 미설정 시 채우기
  // 신규 행(캐시에 없는 수주번호) → 합성 행 추가
  if (!masterFile && quotation.length > 0) {
    try {
      const _batchDate = getActiveBatch();
      const _mc = (() => {
        try { return JSON.parse(localStorage.getItem('master_rows_cache') || '[]'); } catch { return []; }
      })();
      while (_mc.length < 2) _mc.push([]);

      // 수주번호 → 행 인덱스 맵 (기존 행 업데이트용)
      const _ordToIdx = {};
      for (let _i = 2; _i < _mc.length; _i++) {
        const _ono = String(_mc[_i][10] || '').trim();
        if (_ono) _ordToIdx[_ono] = _i;
      }

      let _addCnt = 0, _updCnt = 0;
      for (const _q of quotation) {
        if (!_q.수주번호) continue;
        const _existIdx = _ordToIdx[_q.수주번호];
        if (_existIdx !== undefined) {
          // 기존 행: 견적 최신 데이터로 업데이트 (stale data 방지)
          const _r = _mc[_existIdx];
          if (_q.pn)    _r[6]  = _q.pn;
          if (_q.sn)    _r[7]  = String(_q.sn);
          if (_q.po)    _r[8]  = String(_q.po);
          if (_q.tkmNo) _r[9]  = String(_q.tkmNo);
          if (!String(_r[19] || '').trim()) _r[19] = _batchDate;
          _updCnt++;
        } else {
          // 신규 행: 합성 행 추가
          const _row = new Array(58).fill('');
          _row[3]  = _q.customer || '';
          _row[4]  = _q.fab      || '';
          _row[6]  = _q.pn       || '';
          _row[7]  = String(_q.sn    || '');
          _row[8]  = String(_q.po    || '');
          _row[9]  = String(_q.tkmNo || '');
          _row[10] = _q.수주번호;
          _row[19] = _batchDate;
          _mc.push(_row);
          _ordToIdx[_q.수주번호] = _mc.length - 1;
          _addCnt++;
        }
      }
      if (_addCnt > 0 || _updCnt > 0) {
        localStorage.setItem('master_rows_cache', JSON.stringify(_mc));
        console.log(`[generateQuotation] master_rows_cache 갱신: 신규 ${_addCnt}건, 업데이트 ${_updCnt}건 (batch: ${_batchDate})`);
      }
    } catch (_eMC) { console.warn('[generateQuotation] master_rows_cache 갱신 실패:', _eMC.message); }
  }

  // 왜 필터에서 걸리는지 분석
  let dbgSkipNoClnDate = 0, dbgSkipDelivery = 0, dbgSkipNoOrder = 0;
  for (let i = 2; i < msRows.length; i++) {
    const r = msRows[i];
    const _ord = String(r[10]||'').trim();
    const _cln = String(r[19]||'').trim();
    const _del = String(r[20]||'').trim();
    if (!_ord) dbgSkipNoOrder++;
    if (!_cln) dbgSkipNoClnDate++;
    if (_del)  dbgSkipDelivery++;
  }
  const dbgSampleRow = msRows[2] || [];
  const debug = {
    masterTotalRows: msRows.length,
    masterFiltered: masterTargets.length,
    mesGroupCount: Object.keys(mesGroups).length,
    partsCount: parts.length,
    processCostKeys: Object.keys(processCosts),
    skipNoOrder: dbgSkipNoOrder,
    skipNoClnDate: dbgSkipNoClnDate,
    skipHasDelivery: dbgSkipDelivery,
    masterHeader1: (msRows[0]||[]).slice(0,22).map((v,i)=>`[${i}]${v||'빈칸'}`).join(' | '),
    masterHeader2: (msRows[1]||[]).slice(0,22).map((v,i)=>`[${i}]${v||'빈칸'}`).join(' | '),
    sampleDataRow: dbgSampleRow.slice(0,22).map((v,i)=>`[${i}]${v||'빈칸'}`).join(' | '),
    mesHeaderRow,
    mesOrderCol,
    mesHeader: (mesAllRows[mesHeaderRow]||[]).slice(0,15).map((v,i)=>`[${i}]${String(v||'').slice(0,20)}`).join(' | '),
    sampleMasterOrders: masterTargets.slice(0,3).map(t=>t.orderNo),
    sampleCustomers: masterTargets.slice(0,3).map(t=>`${t.orderNo}→"${t.customer||'(없음)'}"`),
    sampleMesOrders: Object.keys(mesGroups).slice(0,3).map(v=>v.slice(0,30)),
    issueBreakdown: issues.reduce((acc, i) => { acc[i.issue] = (acc[i.issue]||0)+1; return acc; }, {}),
  };
  console.log('[DEBUG]', JSON.stringify(debug, null, 2));

  return {
    summary: {
      totalMES: masterTargets.length, quotationCount: quotation.length, issueCount: issues.length,
      totalProcessUSD: quotation.reduce((s,q)=>s+q.processUSD,0),
      totalProcessKRW: quotation.reduce((s,q)=>s+q.processKRW,0),
      totalReplUSD:    quotation.reduce((s,q)=>s+q.replTotalUSD,0),
      totalReplKRW:    quotation.reduce((s,q)=>s+q.replTotalKRW,0),
      totalUSD:        quotation.reduce((s,q)=>s+q.totalUSD,0),
      totalKRW:        quotation.reduce((s,q)=>s+q.totalKRW,0),
    },
    quotation, issues, debug,
  };
}

// ── 검증 세트 동기화 ──
// master_jobs(order_no, po, sn) + shipments(ptn_no = PKG ID) 조인
// → verification_sets에 upsert
//
// 날짜 필드 정의:
//   master_jobs.batch_date  = 마스터 동기화 실행 날짜 (PC에서 견적/마스터 채울 때 기록)
//   master_jobs.cln_date    = 세정 완료/승인 날짜 (마스터 Excel 원본값)
//   shipments.ship_date     = 출하(선적) 날짜 (출하 등록 시 입력)
//   verification_sets.batch_date = 각 master_jobs row의 동기화 날짜 (batch_date 그대로)
async function syncVerificationSets(targetBatchDate) {
  const sb = getSB();
  if (!sb) throw new Error('Supabase 미연결');

  const today    = new Date().toISOString().slice(0, 10);
  const PAGE     = 1000; // PostgREST 기본 상한
  const UPSERT_BATCH = 500;

  // 동기화할 배치 날짜 결정 (파라미터 우선, 없으면 활성 배치)
  const syncBatchDate = targetBatchDate || getActiveBatch() || today;

  // 1. 지정 배치의 master_jobs만 조회 (배치 날짜 필터)
  let allJobs = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from('master_jobs')
      .select('order_no, po, sn, batch_date')
      .eq('batch_date', syncBatchDate)
      .range(from, from + PAGE - 1);
    if (error) throw new Error('master_jobs 조회 오류: ' + error.message);
    if (!data || data.length === 0) break;
    allJobs.push(...data);
    if (data.length < PAGE) break; // 마지막 페이지
  }

  // 2. shipments 조회 (건수 적어 단순 조회)
  const { data: shipData, error: shipErr } = await sb.from('shipments').select('po, ptn_no');
  if (shipErr) throw new Error('shipments 조회 오류: ' + shipErr.message);

  const latestBatchDate = syncBatchDate;

  const filtered    = allJobs.filter(j => j.order_no && j.po);
  const masterPoSet = new Set(filtered.map(j => j.po.trim().toUpperCase()));

  const pkgByPO  = {};
  const shipPoSet = new Set();
  (shipData || []).forEach(s => {
    const poKey = (s.po || '').trim().toUpperCase();
    if (!poKey) return;
    shipPoSet.add(poKey);
    if (s.ptn_no) pkgByPO[poKey] = s.ptn_no.trim().toUpperCase();
  });

  // 3. master_jobs 기반 rows 생성
  const rows = filtered.map(j => {
    const poKey = j.po.trim().toUpperCase();
    return {
      order_no:   j.order_no.trim(),
      batch_date: j.batch_date || latestBatchDate,
      po:         poKey,
      sn:         (j.sn || '').trim().replace(/\s/g, '').toUpperCase(),
      ptn_no:     pkgByPO[poKey] || null,
      created_at: new Date().toISOString(),
    };
  });

  // 4. 500건씩 배치 upsert (한 번에 전송 시 요청 크기 초과 방지)
  for (let i = 0; i < rows.length; i += UPSERT_BATCH) {
    const chunk = rows.slice(i, i + UPSERT_BATCH);
    const { error: upsertErr } = await sb
      .from('verification_sets')
      .upsert(chunk, { onConflict: 'order_no,batch_date' });
    if (upsertErr) throw new Error('verification_sets upsert 오류: ' + upsertErr.message);
  }

  // 5. shipments에만 있는 PO (SHT 등 master_jobs 미등록)
  const extraRows = [];
  shipPoSet.forEach(poKey => {
    if (!masterPoSet.has(poKey)) {
      extraRows.push({
        order_no:   `po:${poKey}`,
        batch_date: latestBatchDate,
        po:         poKey,
        sn:         null,
        ptn_no:     pkgByPO[poKey] || null,
        created_at: new Date().toISOString(),
      });
    }
  });

  if (extraRows.length) {
    const { error: extraErr } = await sb
      .from('verification_sets')
      .upsert(extraRows, { onConflict: 'order_no,batch_date' });
    if (extraErr) console.warn('shipments-only verification_sets upsert 오류:', extraErr.message);
  }

  setActiveBatch(latestBatchDate);
  return { synced: rows.length + extraRows.length, latestBatchDate };
}

// ── 스캐너용 마스터 데이터 메모리 로드 ──────────────────────────────
// master_jobs + shipments를 직접 읽어 Map<PO, {order_no,sn,ptn_no,batch_date}> 반환
// verification_sets 테이블 불필요 — 스캐너는 이 Map으로 직접 조회
// batchDate를 지정하지 않으면 활성 배치(getActiveBatch())를 사용
async function loadMasterMap(batchDate) {
  const sb = getSB();
  if (!sb) throw new Error('Supabase 미연결');

  // fetchMasterJobsBatch: count + 병렬 페이지 fetch, 배치 필터 필수 (중복 PO 방지)
  const allJobs = await fetchMasterJobsBatch('order_no, po, sn, batch_date', batchDate);
  if (!allJobs.length) throw new Error('master_jobs에 데이터가 없습니다. 활성 배치를 확인하세요.');

  // shipments 전체 로드 — 1000건 초과 대비 페이지네이션
  let shipData = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('shipments').select('po, ptn_no').range(from, from + 999);
    if (error) throw new Error('shipments 조회 오류: ' + error.message);
    if (!data || !data.length) break;
    shipData.push(...data);
    if (data.length < 1000) break;
  }

  const pkgByPO = {};
  (shipData || []).forEach(s => {
    const poKey = (s.po || '').trim().toUpperCase();
    if (poKey && s.ptn_no) pkgByPO[poKey] = s.ptn_no.trim().toUpperCase();
  });

  const map = new Map();
  allJobs.forEach(j => {
    if (!j.order_no || !j.po) return;
    const poKey = j.po.trim().toUpperCase();
    map.set(poKey, {
      order_no:   j.order_no.trim(),
      batch_date: j.batch_date || '',
      sn:         (j.sn || '').trim().replace(/\s/g, '').toUpperCase(),
      ptn_no:     pkgByPO[poKey] || null,
    });
  });

  // shipments에만 있는 PO (SHT 등 master_jobs 미등록)
  Object.keys(pkgByPO).forEach(poKey => {
    if (!map.has(poKey)) {
      map.set(poKey, {
        order_no:   `po:${poKey}`,
        batch_date: '',
        sn:         null,
        ptn_no:     pkgByPO[poKey],
      });
    }
  });

  return { map, count: map.size };
}

// ── 바코드 3종 검증 ──────────────────────────────────────────────────
// input : { po, sn, ptn_no }, masterMap (선택 — 스캐너는 메모리 Map 전달)
// output: { pass, order_no, batch_date, mismatch_field?, error? }
async function verifyBarcodeSet({ po, sn, ptn_no }, masterMap) {
  const poKey  = (po     || '').trim().toUpperCase();
  const snKey  = (sn     || '').trim().replace(/\s/g, '').toUpperCase();
  const ptnKey = (ptn_no || '').trim().toUpperCase();

  if (!poKey) return { pass: false, order_no: null, mismatch_field: 'po', error: 'PO 값 없음' };

  let data;
  if (masterMap) {
    // 스캐너: 앱 로드 시 구성한 메모리 Map 사용 (Supabase 호출 없음)
    data = masterMap.get(poKey) || null;
  } else {
    // PC 도구 호환 경로: verification_sets 직접 조회
    const sb = getSB();
    if (!sb) return { pass: false, order_no: null, error: 'Supabase 미연결' };
    const { data: rows, error } = await sb
      .from('verification_sets')
      .select('order_no, batch_date, po, sn, ptn_no')
      .eq('po', poKey)
      .order('batch_date', { ascending: false })
      .limit(1);
    if (error) return { pass: false, order_no: null, error: error.message };
    data = rows?.[0] || null;
  }

  if (!data) return { pass: false, order_no: null, mismatch_field: 'po', error: `PO "${poKey}" 미등록 — 재로드(↻) 후 재시도` };

  if (snKey  && data.sn     && data.sn     !== snKey)  return { pass: false, order_no: data.order_no, batch_date: data.batch_date, mismatch_field: 'sn' };
  if (ptnKey && data.ptn_no && data.ptn_no !== ptnKey) return { pass: false, order_no: data.order_no, batch_date: data.batch_date, mismatch_field: 'ptn_no' };

  return { pass: true, order_no: data.order_no, batch_date: data.batch_date };
}

// ── 마스터 업데이트 ────────────────────────────────────
const BASIC_SCREW_PN   = 'A0405465';
const BASIC_SCREW_UNIT = 15;

function calcMasterFillData(mesData, partsMap) {
  let waferSealPN = '', contactPN = '', contactQty = 0;
  let basicScrewPN = '', basicScrewSetQty = 0;
  let otherScrewPN = '', otherScrewQty = 0;
  let retainerPN = '', leadInPN = '', leadInQty = 0;
  const typeQtys = {};

  for (const mat of mesData.materials) {
    if (!mat.pn) continue;
    const part = partsMap[mat.pn];
    const pt   = part ? part.partType : null;
    if (pt === 'Wafer Seal') {
      waferSealPN = waferSealPN ? waferSealPN + ',' + mat.pn : mat.pn;
      typeQtys[pt] = (typeQtys[pt]||0) + mat.qty;
    } else if (pt === 'Contact Pin') {
      if (!contactPN) contactPN = mat.pn;
      contactQty += mat.qty;
      typeQtys[pt] = (typeQtys[pt]||0) + mat.qty;
    } else if (pt === 'Screw') {
      if (mat.pn === BASIC_SCREW_PN) {
        basicScrewPN = mat.pn;
        const sets = Math.max(1, Math.round(mat.qty / BASIC_SCREW_UNIT));
        basicScrewSetQty += sets;
        typeQtys['Screw'] = (typeQtys['Screw']||0) + sets;
      } else {
        if (!otherScrewPN) otherScrewPN = mat.pn;
        otherScrewQty += mat.qty;
        typeQtys['Screw'] = (typeQtys['Screw']||0) + mat.qty;
      }
    } else if (pt === 'Retainer') {
      retainerPN = mat.pn;
      typeQtys[pt] = (typeQtys[pt]||0) + mat.qty;
    } else if (pt === 'Lead In') {
      if (!leadInPN) leadInPN = mat.pn;
      leadInQty += mat.qty;
      typeQtys[pt] = (typeQtys[pt]||0) + mat.qty;
    }
  }

  const pMap = { 'CHEM SOAK': 'Chem Soak', 'REFURB': 'Refurb', 'WIPE DOWN': 'Wipe Down' };
  const AU   = ['Wafer Seal','Contact Pin','Retainer','Lead In','Screw']
    .filter(t => typeQtys[t] > 0).map(t => `${t}*${typeQtys[t]}`).join('\n');

  return {
    AT: pMap[mesData.processType] || mesData.processType, AU, AV: '',
    AW: waferSealPN,
    AX: contactPN,     AY: contactQty     > 0 ? String(contactQty)      : '',
    AZ: basicScrewPN,  BA: basicScrewSetQty > 0 ? String(basicScrewSetQty) : '',
    BB: otherScrewPN,  BC: otherScrewQty  > 0 ? String(otherScrewQty)   : '',
    BD: retainerPN,
    BE: leadInPN,      BF: leadInQty      > 0 ? String(leadInQty)       : '',
  };
}

async function buildMasterFillResult(mesFile, masterFile) {
  console.log(`[buildMasterFillResult] 시작 — ver=${CORE_JS_VERSION} mesFile=${!!mesFile} masterFile=${!!masterFile}`);
  console.log(`[buildMasterFillResult] mes_cache=${!!localStorage.getItem('mes_rows_cache')} master_cache=${!!localStorage.getItem('master_rows_cache')} active_batch=${getActiveBatch()}`);

  let mesRows;
  if (mesFile) {
    let mesWb;
    try { mesWb = await _drmBridgeParse(mesFile, 'mes'); } catch { mesWb = await parseExcel(mesFile); }
    const allRows = XLSX.utils.sheet_to_json(mesWb.Sheets[mesWb.SheetNames[0]], { header: 1, defval: '' });
    localStorage.setItem('mes_rows_cache', JSON.stringify(allRows));
    mesRows = allRows;
  } else {
    const cached = localStorage.getItem('mes_rows_cache');
    if (!cached) throw new Error(`[v${CORE_JS_VERSION}] MES 파일을 업로드해 주세요. (mes_rows_cache 없음)`);
    mesRows = JSON.parse(cached);
    console.log(`[buildMasterFillResult] MES 캐시 사용: ${mesRows.length}행`);
  }

  let masterRows;
  if (masterFile) {
    const masterWb = await parseExcel(masterFile, 'master');
    const msName   = masterWb.SheetNames.find(n => /safeseal master/i.test(n))
                     || masterWb.SheetNames[1] || masterWb.SheetNames[0];
    masterRows = XLSX.utils.sheet_to_json(masterWb.Sheets[msName], { header: 1, defval: '' });
  } else {
    // masterFile 없음 → 항상 Supabase master_jobs 최신 로드 (캐시 stale 문제 방지)
    const sbMf = getSB();
    if (!sbMf) throw new Error(`[v${CORE_JS_VERSION}] 마스터파일을 업로드해 주세요. (Supabase 미연결)`);

    const activeBatchForFill = getActiveBatch();
    console.log(`[buildMasterFillResult] Supabase 직접 로드 — active_batch: ${activeBatchForFill}`);
    let allMj = await fetchMasterJobsBatch('order_no, pn, sn, po, tkm_no, cln_date');
    console.log(`[buildMasterFillResult] 1차 조회: ${allMj.length}건 (batch=${activeBatchForFill})`);

    let latestBatchDate = '';
    if (!allMj || !allMj.length) {
      const { data: latestBatch, error: lbErr } = await sbMf.from('master_jobs')
        .select('batch_date').order('batch_date', { ascending: false }).limit(1);
      latestBatchDate = latestBatch?.[0]?.batch_date || '';
      console.log(`[buildMasterFillResult] 최신 배치 조회: ${latestBatchDate} (err=${lbErr?.message})`);
      if (latestBatchDate) {
        allMj = await fetchMasterJobsBatch('order_no, pn, sn, po, tkm_no, cln_date', latestBatchDate);
        console.log(`[buildMasterFillResult] 2차 조회: ${allMj.length}건 (batch=${latestBatchDate})`);
      }
    }

    if (!allMj || !allMj.length) throw new Error(`[v${CORE_JS_VERSION}] 마스터파일을 업로드해 주세요. (master_jobs 데이터 없음 — active=${activeBatchForFill}, latest=${latestBatchDate})`);

    masterRows = [[], []];
    for (const job of allMj) {
      if (!job.order_no) continue;
      const row = new Array(58).fill('');
      row[6]  = job.pn       || '';
      row[7]  = job.sn       || '';
      row[8]  = job.po       || '';
      row[9]  = job.tkm_no   || '';
      row[10] = job.order_no || '';
      // cln_date=null이면 '' — CLN Finish Date 없는 행은 업데이트 대상 제외
      row[19] = job.cln_date || '';
      // row[20]은 '' (Delivery Date — Supabase에 미저장, 비어있는 것으로 처리)
      masterRows.push(row);
    }
  }

  // ── masterFile 없을 때: ext_quote_lines auto_quotation에서 미포함 견적 PO 보충 ──
  // master_rows_cache 또는 master_jobs에 없는 견적 수주번호를 Supabase에서 직접 보충
  if (!masterFile) {
    try {
      const sbSup = getSB();
      if (sbSup) {
        const supBatch = getActiveBatch();
        const { data: autoEql } = await sbSup.from('ext_quote_lines')
          .select('order_no, pn, sn, po, batch_date')
          .eq('source_file', 'auto_quotation')
          .eq('batch_date', supBatch);
        if (autoEql && autoEql.length > 0) {
          while (masterRows.length < 2) masterRows.push([]);
          const existOrd = new Set(masterRows.slice(2).map(r => String(r[10]||'').trim()).filter(Boolean));
          let supCnt = 0;
          for (const eql of autoEql) {
            if (!eql.order_no || existOrd.has(eql.order_no)) continue;
            const row = new Array(58).fill('');
            row[6]  = eql.pn  || '';
            row[7]  = eql.sn  || '';
            row[8]  = eql.po  || '';
            row[10] = eql.order_no;
            row[19] = '';  // ext_quote_lines 보충 행은 CLN Finish Date 없음 → 업데이트 대상 제외
            masterRows.push(row);
            existOrd.add(eql.order_no);
            supCnt++;
          }
          if (supCnt > 0) console.log(`[buildMasterFillResult] ext_quote_lines 보충: ${supCnt}건 추가 (batch: ${supBatch})`);
        }
      }
    } catch (_eSup) { console.warn('[buildMasterFillResult] ext_quote_lines 보충 실패:', _eSup.message); }
  }

  // ── MES 헤더 행 + 컬럼 동적 탐색 (generateQuotation과 동일 로직) ──
  // 고정 인덱스(r[2], r[8], r[9])를 사용하면 MES 파일 포맷 변경 시
  // 자재 PN 컬럼을 읽지 못해 typeQtys가 비어 AU가 전체 누락되는 문제를 방지
  // 반출번호를 우선 탐색 (사용자 요구: 반출번호+SN 복합 매칭)
  const ORDER_COL_NAMES_MF = ['반출번호', '반입번호', '수주번호'];
  let mfHeaderRow = 0, mfOrderCol = 3;
  outer_mf: for (let ri = 0; ri < Math.min(10, mesRows.length); ri++) {
    const row = mesRows[ri];
    for (let ci = 0; ci < row.length; ci++) {
      if (ORDER_COL_NAMES_MF.includes(String(row[ci] || '').trim())) {
        mfHeaderRow = ri; mfOrderCol = ci; break outer_mf;
      }
    }
  }
  const mfHdr = mesRows[mfHeaderRow];
  function _findMesFillCol(name, def) {
    for (let ci = 0; ci < mfHdr.length; ci++) {
      if (String(mfHdr[ci] || '').trim() === name) return ci;
    }
    return def;
  }
  const MF_COL_ORDER   = mfOrderCol;
  const MF_COL_SN      = _findMesFillCol('SN', 5);
  const MF_COL_PROCESS = _findMesFillCol('SafeSeal타입',  2);
  const MF_COL_MATPN   = _findMesFillCol('사용자재목록', 8);
  const MF_COL_MATQTY  = _findMesFillCol('사용수량목록', 9);
  console.log(`[buildMasterFillResult] MES 컬럼 탐지 — 헤더행:${mfHeaderRow}, 반출번호:${MF_COL_ORDER}, SN:${MF_COL_SN}, 공정:${MF_COL_PROCESS}, 자재PN:${MF_COL_MATPN}, 자재QTY:${MF_COL_MATQTY}`);

  // 반출번호+SN 복합 키 구조: 동일 반출번호에 여러 SN이 있을 때 각각 개별 처리
  const mesBySn = {};  // key: `${orderNo}|||${mesSn}`
  for (let i = mfHeaderRow + 1; i < mesRows.length; i++) {
    const r       = mesRows[i];
    const orderNo = String(r[MF_COL_ORDER] || '').trim();
    if (!orderNo) continue;
    // SN 추출 (generateQuotation과 동일: "PN SN" 형식에서 SN만 분리)
    const snRawMf = String(r[MF_COL_SN] || '').trim();
    const snSpMf  = snRawMf.indexOf(' ');
    const mesSn   = snSpMf > 0 ? snRawMf.slice(snSpMf + 1) : snRawMf;
    const process = String(r[MF_COL_PROCESS] || '').trim();
    const matPN   = String(r[MF_COL_MATPN]   || '').trim();
    const matQty  = parseInt(String(r[MF_COL_MATQTY] || '').replace(/[^0-9]/g, '')) || 1;
    // SN이 없어도 key를 만들되 mesSn은 '' → 처리 루프에서 SN_MISSING으로 분류
    const key = `${orderNo}|||${mesSn}`;
    if (!mesBySn[key]) mesBySn[key] = { orderNo, sn: mesSn, processType: normalizeProcessKey(process), materials: [] };
    if (matPN) mesBySn[key].materials.push({ pn: matPN, qty: matQty });
  }
  try { localStorage.setItem('mes_order_nos_cache', JSON.stringify([...new Set(Object.values(mesBySn).map(v => v.orderNo))])); } catch {}

  const parts = DB.parts.get();
  const partsMap = {};
  // p.type: parts.json 기본 필드명. Supabase 스키마가 다를 경우(part_type 등)도 대비
  for (const p of parts) {
    const pt = p.type || p.part_type || p.partType || '';
    if (p.part_number) partsMap[p.part_number] = { partType: pt };
    if (p.alt_numbers) p.alt_numbers.forEach(a => { if (a) partsMap[a] = { partType: pt }; });
  }
  if (!Object.keys(partsMap).length) {
    console.warn('[buildMasterFillResult] partsMap이 비어 있음 — DB.parts.get() 반환값:', parts.length, '건');
  }

  // 헤더 행 탐색 — 단순 row[1] 고정 대신 "SN"/"CLN"/"Delivery" 키워드가 있는 행을 탐색
  {
    let hdrRow = masterRows[1] || masterRows[0] || [];
    let hdrRowIdx = 1;
    for (let _ri = 0; _ri < Math.min(5, masterRows.length); _ri++) {
      const _r = masterRows[_ri] || [];
      if (_r.some(c => /CLN|Delivery Date|SN\b/i.test(String(c || '').trim()))) {
        hdrRow = _r; hdrRowIdx = _ri; break;
      }
    }
    console.log(`[buildMasterFillResult] Master Excel 헤더 행: row[${hdrRowIdx}]`);
    console.log('[buildMasterFillResult] 컬럼 매핑 확인:',
      `r[6]="${String(hdrRow[6]||'').trim()}"`,   // 기대: PN
      `r[7]="${String(hdrRow[7]||'').trim()}"`,   // 기대: SN
      `r[8]="${String(hdrRow[8]||'').trim()}"`,   // 기대: PO
      `r[9]="${String(hdrRow[9]||'').trim()}"`,   // 기대: TKM No
      `r[10]="${String(hdrRow[10]||'').trim()}"`, // 기대: 반출번호/수주번호
      `r[15]="${String(hdrRow[15]||'').trim()}"`, // 기대: SHT 여부
      `r[19]="${String(hdrRow[19]||'').trim()}"`, // 기대: CLN Finish Date
      `r[20]="${String(hdrRow[20]||'').trim()}"`, // 기대: Delivery Date
    );
  }

  const COL = { AT:45,AU:46,AV:47,AW:48,AX:49,AY:50,AZ:51,BA:52,BB:53,BC:54,BD:55,BE:56,BF:57 };
  const updates=[], alreadyFilled=[], noMesMatch=[], wipeShtSkipped=[];

  // master 복합 맵: 반출번호(r[10])+SN(r[7]) 복합 키 → [{r, idx, clnDate, delivery}]
  // cln_date/delivery 필터를 여기서 제거 — 매칭과 업데이트 가능 여부를 별도로 판단
  const masterByOrderSn = {};
  for (let i = 2; i < masterRows.length; i++) {
    const r       = masterRows[i];
    const orderNo = String(r[10] || '').trim();
    if (!orderNo) continue;
    const sn       = String(r[7]  || '').trim().replace(/\s/g, '').toUpperCase();
    const clnDate  = String(r[19] || '').trim();
    const delivery = String(r[20] || '').trim();
    const key      = `${orderNo}|||${sn}`;
    if (!masterByOrderSn[key]) masterByOrderSn[key] = [];
    masterByOrderSn[key].push({ r, idx: i, clnDate, delivery });
  }

  // MES primary 순회 — 반출번호+SN 복합 매칭
  for (const [key, mesData] of Object.entries(mesBySn)) {
    const { orderNo, sn: mesSn } = mesData;

    // SN 추출 실패 — 반출번호만으로 매칭하지 않음
    if (!mesSn) {
      noMesMatch.push({ orderNo, pn: '', sn: '', po: '', tkmNo: '', clnDate: '', reason: 'SN_MISSING' });
      continue;
    }

    const candidates = masterByOrderSn[key] || [];

    // 반출번호+SN 모두 일치하는 행 없음
    if (candidates.length === 0) {
      noMesMatch.push({ orderNo, pn: '', sn: mesSn, po: '', tkmNo: '', clnDate: '', reason: 'NO_MATCH' });
      continue;
    }

    // 중복 후보 — 임의 선택 금지
    if (candidates.length > 1) {
      noMesMatch.push({ orderNo, pn: '', sn: mesSn, po: '', tkmNo: '', clnDate: '', reason: 'DUPLICATE' });
      continue;
    }

    const matched = candidates[0];
    const r = matched.r;
    const rowInfo = {
      excelRow: matched.idx + 1,
      orderNo,
      pn:      String(r[6]  || '').trim(),
      sn:      String(r[7]  || '').trim(),
      po:      String(r[8]  || '').trim(),
      tkmNo:   String(r[9]  || '').trim(),
      clnDate: matched.clnDate,
    };

    // 업데이트 가능 여부: cln_date 있어야 하고 delivery 없어야 함 (매칭과 별도 판단)
    if (!matched.clnDate || matched.delivery) {
      const eligReason = !matched.clnDate ? 'NOT_ELIGIBLE_NO_CLN' : 'NOT_ELIGIBLE_HAS_DELIVERY';
      noMesMatch.push({ ...rowInfo, reason: eligReason });
      continue;
    }

    if (mesData.processType === 'WIPE DOWN' && String(r[15]||'').trim().toUpperCase() === 'SHT') {
      wipeShtSkipped.push({ ...rowInfo, process: mesData.processType }); continue;
    }
    const currentAT = String(r[COL.AT] || '').trim();
    if (currentAT) { alreadyFilled.push({ ...rowInfo, existingProcess: currentAT }); continue; }

    const toWrite = calcMasterFillData(mesData, partsMap);
    for (const [col, idx] of Object.entries(COL)) {
      if (String(r[idx]||'').trim()) toWrite[col] = null;
    }
    updates.push({ ...rowInfo, toWrite });
  }

  // master_jobs sync: updates + alreadyFilled + noMesMatch (PO/SN 있는 마스터 전체)
  const sbFill = getSB();
  if (sbFill) {
    const now = new Date().toISOString();
    const batchDate = now.slice(0, 10);

    // strict sync — cln_date 포함 행
    const syncRows = [...updates, ...alreadyFilled, ...noMesMatch]
      .filter(u => u.orderNo && u.po)
      .map(u => ({
        order_no: u.orderNo, pn: u.pn, sn: u.sn,
        po: u.po, tkm_no: u.tkmNo, cln_date: u.clnDate, synced_at: now,
        batch_date: batchDate,
      }));
    // broad rows 먼저 구성 (sync 배열과 독립적으로 계산 가능)
    const strictKeys = new Set(
      [...updates, ...alreadyFilled, ...noMesMatch].map(u => u.orderNo).filter(Boolean)
    );
    const keyMap = {};
    for (let i = 2; i < masterRows.length; i++) {
      const r   = masterRows[i];
      const po  = String(r[8]  || '').trim().toUpperCase();
      const sn  = String(r[7]  || '').trim().replace(/\s/g, '').toUpperCase();
      const ono = String(r[10] || '').trim();
      const pn  = String(r[6]  || '').trim();
      const tkm = String(r[9]  || '').trim();
      if (!po && !ono) continue;
      const key = ono || `po:${po}`;
      if (strictKeys.has(key)) continue;
      const prev = keyMap[key];
      if (!prev || (!prev.sn && sn)) {
        keyMap[key] = { order_no: key, pn: pn||null, sn: sn||null, po: po||null,
                        tkm_no: tkm||null, batch_date: batchDate, synced_at: now };
      }
    }
    const verRows = Object.values(keyMap);

    // strict/broad upsert 병렬 실행 (두 집합의 order_no가 겹치지 않음)
    const fillUpsertPromises = [];
    if (syncRows.length) {
      fillUpsertPromises.push(
        sbFill.from('master_jobs').upsert(syncRows, { onConflict: 'order_no,batch_date' })
          .then(() => {
            setActiveBatch(batchDate);
            console.log('master_jobs strict sync:', syncRows.length, '배치:', batchDate);
          })
          .catch(e => console.warn('master_jobs sync error:', e.message))
      );
    }
    if (verRows.length) {
      fillUpsertPromises.push(
        sbFill.from('master_jobs').upsert(verRows, { onConflict: 'order_no,batch_date' })
          .then(() => console.log(`✅ 검증용 전체 PO 누적(buildMaster): ${verRows.length}건`))
          .catch(e => console.warn('검증용 PO 누적 오류:', e.message))
      );
    }
    if (fillUpsertPromises.length) await Promise.all(fillUpsertPromises);
  }

  return {
    stats: {
      totalMesCompleted: Object.keys(mesBySn).length,
      toUpdate: updates.length, alreadyFilled: alreadyFilled.length,
      noMesMatch: noMesMatch.length, wipeShtSkipped: wipeShtSkipped.length,
      noMesMatchDetail: {
        SN_MISSING:              noMesMatch.filter(r => r.reason === 'SN_MISSING').length,
        NO_MATCH:                noMesMatch.filter(r => r.reason === 'NO_MATCH').length,
        DUPLICATE:               noMesMatch.filter(r => r.reason === 'DUPLICATE').length,
        NOT_ELIGIBLE_NO_CLN:     noMesMatch.filter(r => r.reason === 'NOT_ELIGIBLE_NO_CLN').length,
        NOT_ELIGIBLE_HAS_DELIVERY: noMesMatch.filter(r => r.reason === 'NOT_ELIGIBLE_HAS_DELIVERY').length,
      },
    },
    updates, alreadyFilled, noMesMatch, wipeShtSkipped,
  };
}

// ── 클라이언트 Excel 다운로드 (견적) ─────────────────
async function downloadQuotationExcel(quotation) {
  const PART_ORDER = [
    { type: 'Wafer Seal',     label: 'Wafer Seal'     },
    { type: 'Wafer Shipping', label: 'Wafer Shipping'  },
    { type: 'Contact Pin',    label: 'Contact Pin'     },
    { type: 'Retainer',       label: 'Retainer ring'   },
    { type: 'Screw',          label: 'Screw'           },
    { type: 'Lead In',        label: 'Lead In'         },
  ];
  const usedTypes = new Set(
    quotation.flatMap(q => q.replParts)
      .filter(p => p.totalUSD > 0)
      .map(p => p.partType)
  );
  const activeParts = PART_ORDER.filter(p => usedTypes.has(p.type));

  // TSV Resistivity Test 컬럼: 해당 항목이 하나라도 있을 때만 컬럼 추가
  const hasResistivity = quotation.some(q =>
    (q.addonItems || []).some(a => a.type === 'RESISTIVITY_TEST')
  );
  // Retainer Ring Re-Work 컬럼: 해당 항목이 하나라도 있을 때만 컬럼 추가
  const hasRetainerRework = quotation.some(q =>
    (q.addonItems || []).some(a => a.type === 'RETAINER_REWORK')
  );

  const headers = [
    'Customer Name', 'SS P/N', 'SS S/N', 'PO', '0247#', 'Process',
    'Cleaning price\n(USD)', 'Cleaning price\n(KRW)',
    ...activeParts.flatMap(p => [`${p.label}\n(USD)`, `${p.label}\n(KRW)`]),
    ...(hasRetainerRework ? ['Retainer Ring Re-Work\n(USD)', 'Retainer Ring Re-Work\n(KRW)'] : []),
    ...(hasResistivity ? ['Resistivity Test\n(USD)', 'Resistivity Test\n(KRW)'] : []),
    'Total\n(USD)', 'Total\n(KRW)', 'Remark',
  ];

  if (typeof ExcelJS !== 'undefined') {
    // ── ExcelJS 서식 적용 ─────────────────────────────
    const HDR_BG   = 'FFD9E1F2'; // 헤더 배경 (연파랑)
    const HDR_FONT = 'FF1F3864'; // 헤더 글자 (진남색)
    const BRD_BLUE = 'FF8DB4E2'; // 파랑 테두리
    const BRD_GRAY = 'FFD9D9D9'; // 회색 테두리
    const SUM_BG   = 'FFFFF2CC'; // 합계 행 배경 (연노랑)
    const colWidths = [18, 12, 14, 13, 12, 13, 13, 15,
      ...activeParts.flatMap(() => [12, 15]),
      ...(hasRetainerRework ? [18, 20] : []),
      ...(hasResistivity ? [14, 17] : []),
      12, 15, 26];

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('견적');
    ws.columns = colWidths.map(w => ({ width: w }));

    // 컬럼 인덱스 상수 (1-based)
    const NUM_START   = 7;                    // Cleaning USD 컬럼 (Customer Name 추가로 +1)
    const REMARK_COL  = headers.length;       // Remark 컬럼
    const TOTAL_USD   = REMARK_COL - 2;       // Total USD 컬럼
    const TOTAL_KRW   = REMARK_COL - 1;       // Total KRW 컬럼

    // 숫자→엑셀 컬럼 문자 변환 (A, B, ..., Z, AA, ...)
    const col = n => { let s=''; while(n>0){s=String.fromCharCode(64+(n-1)%26+1)+s;n=Math.floor((n-1)/26);} return s; };

    // USD 컬럼 목록: NUM_START, NUM_START+2, ... TOTAL_USD-1
    const usdCols = [];
    for (let c = NUM_START; c < TOTAL_USD; c += 2) usdCols.push(c);
    // KRW 컬럼 목록: NUM_START+1, NUM_START+3, ... TOTAL_KRW-1
    const krwCols = [];
    for (let c = NUM_START + 1; c < TOTAL_KRW; c += 2) krwCols.push(c);

    // Row 1: 빈 구분행 — 하단 테두리만
    const row1 = ws.addRow(new Array(headers.length).fill(null));
    row1.height = 8;
    for (let c = 1; c <= headers.length; c++) {
      row1.getCell(c).border = { bottom: { style: 'thin', color: { argb: BRD_BLUE } } };
    }

    // Row 2: 헤더행
    const row2 = ws.addRow(headers);
    row2.height = 36;
    row2.eachCell((cell, c) => {
      cell.font      = { name: 'Calibri', size: 10, bold: true, color: { argb: HDR_FONT } };
      cell.fill      = { type: 'pattern', pattern: 'solid', fgColor: { argb: HDR_BG } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border    = {
        top:    { style: 'thin', color: { argb: BRD_BLUE } },
        bottom: { style: 'thin', color: { argb: BRD_BLUE } },
        left:   { style: 'thin', color: { argb: BRD_BLUE } },
        right:  { style: 'thin', color: { argb: BRD_BLUE } },
      };
    });
    // Retainer Ring Re-Work 헤더 강조 (연주황 배경)
    if (hasRetainerRework) {
      const reworkOffset = hasResistivity ? 4 : 2;
      const reworkUsdCol = TOTAL_USD - reworkOffset;
      const reworkKrwCol = TOTAL_USD - reworkOffset + 1;
      for (const c of [reworkUsdCol, reworkKrwCol]) {
        const cell = row2.getCell(c);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3E0' } };
      }
    }
    // Resistivity Test 헤더 강조 (TSV 컬럼 — 연보라 배경)
    if (hasResistivity) {
      const resistUsdCol = TOTAL_USD - 2;
      const resistKrwCol = TOTAL_USD - 1;
      for (const c of [resistUsdCol, resistKrwCol]) {
        const cell = row2.getCell(c);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDE7F6' } };
      }
    }

    // 데이터 행 (3행부터 시작)
    const DATA_START_ROW = 3;
    const applyDataStyle = (row, rowIdx) => {
      row.height = 18;
      row.eachCell((cell, c) => {
        cell.font   = { name: 'Calibri', size: 10 };
        cell.border = {
          top:    { style: 'thin', color: { argb: BRD_BLUE } },
          bottom: { style: 'thin', color: { argb: BRD_GRAY } },
          left:   { style: 'thin', color: { argb: BRD_GRAY } },
          right:  { style: 'thin', color: { argb: BRD_GRAY } },
        };
        if (c === REMARK_COL) {
          cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
        } else if (c >= NUM_START && c < REMARK_COL) {
          cell.numFmt    = (c - NUM_START) % 2 === 0 ? '"$"#,##0.00' : '[$₩-412]#,##0';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else {
          cell.alignment = { vertical: 'middle' };
        }
      });
    };

    let currentRow = DATA_START_ROW;
    for (const q of quotation) {
      const partCols = activeParts.flatMap(fp => {
        const ps = q.replParts.filter(r => r.partType === fp.type);
        if (!ps.length) return [0, 0];
        return [ps.reduce((s,p) => s + p.totalUSD, 0), ps.reduce((s,p) => s + p.totalKRW, 0)];
      });

      // ── 자동 검증: breakdown 합계 ≠ totalKRW/USD이면 생성 차단 ──
      const _knownTypes = new Set(PART_ORDER.map(p => p.type));
      const _unknownParts = q.replParts.filter(p => p.totalUSD > 0 && !_knownTypes.has(p.partType));
      if (_unknownParts.length) {
        throw new Error(`견적서 생성 오류 (PO ${q.po}): PART_ORDER에 등록되지 않은 파트 타입 "${_unknownParts.map(p=>p.partType).join(', ')}" — js/core.js의 PART_ORDER에 추가 필요`);
      }
      const _bdUSD = partCols.filter((_,i)=>i%2===0).reduce((s,v)=>s+v,0);
      const _bdKRW = partCols.filter((_,i)=>i%2===1).reduce((s,v)=>s+v,0);
      const _expectUSD = +(q.totalUSD - q.processUSD - ((q.addonItems||[]).reduce((s,a)=>s+(a.usd||0),0))).toFixed(2);
      const _expectKRW = q.totalKRW - q.processKRW - ((q.addonItems||[]).reduce((s,a)=>s+(a.krw||0),0));
      if (Math.abs(_bdKRW - _expectKRW) > 1 || Math.abs(_bdUSD - _expectUSD) > 0.01) {
        throw new Error(`견적서 생성 오류 (PO ${q.po}): Breakdown 합계(KRW ${_bdKRW.toLocaleString()})가 부품 합계(KRW ${_expectKRW.toLocaleString()})와 불일치 — 데이터 확인 필요`);
      }

      // Retainer Ring Re-Work 컬럼 값
      const retainerReworkItem = hasRetainerRework
        ? ((q.addonItems || []).find(a => a.type === 'RETAINER_REWORK') || { usd: 0, krw: 0 })
        : null;
      const reworkCols = hasRetainerRework ? [retainerReworkItem.usd || 0, retainerReworkItem.krw || 0] : [];

      // Resistivity Test 컬럼 값
      const resistItem = hasResistivity
        ? ((q.addonItems || []).find(a => a.type === 'RESISTIVITY_TEST') || { usd: 0, krw: 0 })
        : null;
      const resistCols = hasResistivity ? [resistItem.usd || 0, resistItem.krw || 0] : [];

      const remark = [
        ...q.replParts.map(p => `${p.pn} ×${p.qty}`),
        ...(retainerReworkItem && (retainerReworkItem.usd || retainerReworkItem.krw) ? ['Retainer Ring Re-Work'] : []),
        ...(resistItem && (resistItem.usd || resistItem.krw) ? ['Resistivity Test'] : []),
      ].join('\n');

      // Total USD/KRW를 수식으로 — 단가·수량 셀을 직접 수정해도 자동 재계산
      const usdFormula = usdCols.map(c => `${col(c)}${currentRow}`).join('+');
      const krwFormula = krwCols.map(c => `${col(c)}${currentRow}`).join('+');

      const row = ws.addRow([
        q.customer || '', q.pn, q.sn, q.po, q.tkmNo, q.processName || q.process,
        q.processUSD, q.processKRW, ...partCols, ...reworkCols, ...resistCols,
        { formula: usdFormula, result: q.totalUSD },
        { formula: krwFormula, result: q.totalKRW },
        remark,
      ]);
      applyDataStyle(row, currentRow);
      // Retainer Ring Re-Work 행 연주황 배경 강조
      if (hasRetainerRework && (q.addonItems || []).some(a => a.type === 'RETAINER_REWORK')) {
        row.eachCell(cell => {
          if (!cell.fill || cell.fill.fgColor?.argb === 'FFFFFFFF' || !cell.fill.fgColor) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3E0' } };
          }
        });
      }
      // TSV 행 연한 배경 강조
      if (hasResistivity && (q.addonItems || []).some(a => a.type === 'RESISTIVITY_TEST')) {
        row.eachCell(cell => {
          if (!cell.fill || cell.fill.fgColor?.argb === 'FFFFFFFF' || !cell.fill.fgColor) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF8E1' } };
          }
        });
      }
      currentRow++;
    }

    // 합계 행 — 모든 숫자 컬럼에 SUM 수식
    const lastDataRow = currentRow - 1;
    const sumValues = new Array(headers.length).fill(null);
    sumValues[0] = '합계';
    for (let c = NUM_START; c < REMARK_COL; c++) {
      sumValues[c - 1] = {
        formula: `SUM(${col(c)}${DATA_START_ROW}:${col(c)}${lastDataRow})`,
        result: 0,
      };
    }
    const sumRow = ws.addRow(sumValues);
    sumRow.height = 20;
    sumRow.eachCell((cell, c) => {
      cell.font = { name: 'Calibri', size: 10, bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUM_BG } };
      cell.border = {
        top:    { style: 'medium', color: { argb: BRD_BLUE } },
        bottom: { style: 'medium', color: { argb: BRD_BLUE } },
        left:   { style: 'thin',   color: { argb: BRD_GRAY } },
        right:  { style: 'thin',   color: { argb: BRD_GRAY } },
      };
      if (c >= NUM_START && c < REMARK_COL) {
        cell.numFmt    = (c - NUM_START) % 2 === 0 ? '"$"#,##0.00' : '[$₩-412]#,##0';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { vertical: 'middle' };
      }
    });

    const buffer = await wb.xlsx.writeBuffer();
    const blob   = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url    = URL.createObjectURL(blob);
    const a      = document.createElement('a');
    a.href = url; a.download = `견적_${new Date().toISOString().slice(0,10)}.xlsx`;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a); URL.revokeObjectURL(url);
    return;
  }

  // ExcelJS 미로드 시 SheetJS 폴백
  const rows = [new Array(headers.length).fill(''), headers];
  for (const q of quotation) {
    const pc = activeParts.flatMap(fp => { const ps = q.replParts.filter(r=>r.partType===fp.type); if(!ps.length) return [0,0]; return [ps.reduce((s,p)=>s+p.totalUSD,0), ps.reduce((s,p)=>s+p.totalKRW,0)]; });
    // ── 자동 검증 (SheetJS 경로) ──
    const _knownT = new Set(PART_ORDER.map(p=>p.type));
    const _unk = q.replParts.filter(p=>p.totalUSD>0 && !_knownT.has(p.partType));
    if (_unk.length) throw new Error(`견적서 생성 오류 (PO ${q.po}): 미등록 타입 "${_unk.map(p=>p.partType).join(', ')}" — PART_ORDER 추가 필요`);
    const _bu=pc.filter((_,i)=>i%2===0).reduce((s,v)=>s+v,0), _bk=pc.filter((_,i)=>i%2===1).reduce((s,v)=>s+v,0);
    const _eu=+(q.totalUSD-q.processUSD-((q.addonItems||[]).reduce((s,a)=>s+(a.usd||0),0))).toFixed(2);
    const _ek=q.totalKRW-q.processKRW-((q.addonItems||[]).reduce((s,a)=>s+(a.krw||0),0));
    if (Math.abs(_bk-_ek)>1||Math.abs(_bu-_eu)>0.01) throw new Error(`견적서 생성 오류 (PO ${q.po}): Breakdown KRW ${_bk.toLocaleString()} ≠ 부품합계 KRW ${_ek.toLocaleString()}`);
    const retainerReworkItem2 = hasRetainerRework
      ? ((q.addonItems || []).find(a => a.type === 'RETAINER_REWORK') || { usd: 0, krw: 0 })
      : null;
    const reworkCols2 = hasRetainerRework ? [retainerReworkItem2.usd || 0, retainerReworkItem2.krw || 0] : [];
    const resistItem = hasResistivity
      ? ((q.addonItems || []).find(a => a.type === 'RESISTIVITY_TEST') || { usd: 0, krw: 0 })
      : null;
    const resistCols = hasResistivity ? [resistItem.usd || 0, resistItem.krw || 0] : [];
    const rm = [
      ...q.replParts.map(p=>`${p.pn} ×${p.qty}`),
      ...(retainerReworkItem2 && (retainerReworkItem2.usd || retainerReworkItem2.krw) ? ['Retainer Ring Re-Work'] : []),
      ...(resistItem && (resistItem.usd || resistItem.krw) ? ['Resistivity Test'] : []),
    ].join('\n');
    rows.push([q.customer||'',q.pn,q.sn,q.po,q.tkmNo,q.processName||q.process,q.processUSD,q.processKRW,...pc,...reworkCols2,...resistCols,q.totalUSD,q.totalKRW,rm]);
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!rows'] = [{ hpt: 15 }, { hpt: 32 }];
  const wbk = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbk, ws, '견적');
  XLSX.writeFile(wbk, `견적_${new Date().toISOString().slice(0,10)}.xlsx`);
}
