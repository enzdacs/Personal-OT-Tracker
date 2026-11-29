// =============================================
// companies.js — Work history (Companies page)
// =============================================

let currentUser  = null;
let userSettings = null;
let companies    = [];
let attachments  = {};          // companyId -> [{ id, name, type, size, thumb, chunks }]
let activeRecordCount = 0;
let earliestRecordDate = null;
let loadError = '';

const ATT_EXTS      = ['pdf', 'png', 'jpg', 'jpeg'];
const ATT_MAX_FILES = 8;                 // per company
const ATT_MAX_PDF   = 3 * 1024 * 1024;   // 3 MB
const ATT_CHUNK     = 700000;            // chars per Firestore doc (limit is ~1 MB)

document.addEventListener('DOMContentLoaded', () => {
  showLoader();
  requireAuth(async user => {
    currentUser  = user;
    userSettings = await getUserSettings(user.uid);
    updateSidebarUser();
    initSidebar();
    startLiveClock(document.getElementById('clock-time'), document.getElementById('clock-date'));
    try {
      await loadCompanies();
      initNotifications(user, userSettings);
    } catch (e) {
      console.error(e);
    } finally {
      hideLoader(); // always release the loader, even if something above failed
    }
  });
  document.getElementById('btn-logout').addEventListener('click', confirmAndSignOut);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLightbox(); });
  document.querySelectorAll('[data-close-modal]').forEach(btn => btn.addEventListener('click', () => closeModal(btn.dataset.closeModal)));
  document.querySelectorAll('.modal-overlay').forEach(o => o.addEventListener('click', e => { if (e.target === o) closeModal(o.id); }));
  document.getElementById('btn-details-export')?.addEventListener('click', () => detailsCompanyId && exportCompany(detailsCompanyId));
});

function updateSidebarUser() {
  const name = userSettings.fullName || currentUser.email;
  document.getElementById('sidebar-username').textContent = name;
  document.getElementById('sidebar-dept').textContent     = userSettings.jobPosition || userSettings.department || 'Employee';
  document.getElementById('sidebar-avatar').textContent   = getInitials(name);
}

async function loadCompanies() {
  const userRef = db.collection('users').doc(currentUser.uid);
  // Read separately so a problem with one never blanks out the page
  try {
    const cSnap = await userRef.collection('companies').get();
    companies = cSnap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.endDate || '').localeCompare(a.endDate || ''));
    loadError = '';
  } catch (e) {
    console.error(e);
    companies = [];
    loadError = e.code === 'permission-denied'
      ? "Couldn't load your company history — your Firestore rules don't allow access to the companies collection yet."
      : "Couldn't load your company history. Please try again.";
  }
  try {
    const aSnap = await userRef.collection('attendance').get();
    const ids = aSnap.docs.map(d => d.id).sort();
    activeRecordCount  = aSnap.size;
    earliestRecordDate = ids[0] || null;
  } catch (e) {
    activeRecordCount = 0; earliestRecordDate = null;
  }
  // Attachment details (small thumbnails only — full files load when opened)
  attachments = {};
  await Promise.all(companies.map(async c => {
    try {
      const snap = await userRef.collection('companies').doc(c.id).collection('attachments').get();
      attachments[c.id] = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.createdMs || 0) - (b.createdMs || 0));
    } catch (e) { attachments[c.id] = []; }
  }));
  renderCompanies();
}

// ── helpers ──────────────────────────────────
function fmtMonthYear(ymd) {
  if (!ymd) return '';
  const [y, m] = ymd.split('-').map(Number);
  return ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m - 1] + ' ' + y;
}
function fmtDuration(startYmd, endYmd) {
  if (!startYmd || !endYmd) return '';
  const [sy, sm] = startYmd.split('-').map(Number), [ey, em] = endYmd.split('-').map(Number);
  const total = Math.max(1, (ey - sy) * 12 + (em - sm) + 1); // inclusive, like LinkedIn
  const yrs = Math.floor(total / 12), mos = total % 12;
  return [yrs ? `${yrs} yr${yrs > 1 ? 's' : ''}` : '', mos ? `${mos} mo${mos > 1 ? 's' : ''}` : ''].filter(Boolean).join(' ');
}
function logoHtml(name, gray) {
  const colors = ['#2563EB','#7C3AED','#DB2777','#EA580C','#059669','#0891B2','#CA8A04','#4F46E5'];
  let h = 0; for (const ch of name || '?') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const words = (name || '?').trim().split(/\s+/);
  const initials = ((words[0] || '?')[0] + (words[1] ? words[1][0] : '')).toUpperCase();
  return `<div class="co-logo" style="background:${gray ? '#94A3B8' : colors[h % colors.length]}">${escapeHtml(initials)}</div>`;
}

// Stats shown depend on the job's employment type
function statsHtml(c) {
  const st = c.stats || {};
  const isIntern = /intern/i.test(c.employmentType || '');
  const items = [
    [st.presentDays || 0, 'days present'],
    [st.absences || 0,    'absences'],
    [st.lateDays != null ? st.lateDays : '—', 'lates'],
    [minutesToHm(st.workMins || 0), 'hours rendered'],
  ];
  if (!isIntern) {
    items.push([minutesToHm(st.otEarnedMins || 0), 'total OT earned']);
    items.push([st.leaveDays || 0, 'leave days']);
  }
  return `<div class="co-stats">${items.map(([v, l]) => `<span><strong>${v}</strong> ${l}</span>`).join('')}</div>`;
}

function attachmentsHtml(c) {
  const list = attachments[c.id] || [];
  const tiles = list.map(a => {
    const isPdf = a.type === 'application/pdf';
    return `
      <div class="co-att" title="${escapeHtml(a.name)}">
        <button class="co-att-open" onclick="openAttachment('${c.id}','${a.id}')">
          ${isPdf
            ? `<span class="co-att-pdf"><span>PDF</span></span>`
            : `<img src="${a.thumb}" alt="${escapeHtml(a.name)}"/>`}
        </button>
        <button class="co-att-del" title="Remove" onclick="deleteAttachment('${c.id}','${a.id}')">✕</button>
        <div class="co-att-name">${escapeHtml(a.name)}</div>
      </div>`;
  }).join('');
  return `
    <div class="co-atts">
      ${tiles}
      ${list.length < ATT_MAX_FILES ? `<button class="co-att-add" onclick="pickAttachments('${c.id}')" title="Add PDF, PNG or JPG"><span>＋</span><small>Add</small></button>` : ''}
    </div>`;
}

function renderCompanies() {
  const el = document.getElementById('companies-list');
  let html = '';

  const hasCurrentJob = !!(userSettings.companyName || userSettings.jobPosition);
  const unemployed = userSettings.userType === 'unemployed' || (!hasCurrentJob && companies.length > 0);

  if (unemployed) {
    // Currently without a job
    const lastEnd = companies.length ? companies[0].endDate : null;
    html += `
      <div class="co-item">
        ${logoHtml('Unemployed', true)}
        <div class="co-main">
          <div class="co-title">Unemployed</div>
          <div class="co-meta">${lastEnd ? 'Since ' + fmtMonthYear(lastEnd) : 'Currently not employed'}</div>
          <span class="badge badge-gray" style="margin-top:.4rem">Current</span>
        </div>
      </div>`;
  } else if (hasCurrentJob) {
    const since = earliestRecordDate;
    html += `
      <div class="co-item">
        ${logoHtml(userSettings.companyName || userSettings.jobPosition)}
        <div class="co-main">
          <div class="co-title">${escapeHtml(userSettings.jobPosition || 'Current role')}</div>
          <div class="co-sub">${escapeHtml(userSettings.companyName || '')} · ${userSettings.userType === 'intern' ? 'Internship / OJT' : 'Employee'}</div>
          <div class="co-meta">${since ? fmtMonthYear(since) + ' – ' : ''}Present${since ? ' · ' + fmtDuration(since, getDateKey()) : ''}</div>
          <span class="badge badge-success" style="margin-top:.4rem">Current</span>
        </div>
      </div>`;
  }

  html += companies.map(c => {
    const reason = c.reason === 'Other' && c.reasonOther ? c.reasonOther : c.reason;
    const range = `${c.startDate ? fmtMonthYear(c.startDate) : '—'} – ${fmtMonthYear(c.endDate)}`;
    const dur = fmtDuration(c.startDate, c.endDate);
    const place = [c.location, c.workSetup].filter(Boolean).join(' · ');
    return `
      <div class="co-item">
        ${logoHtml(c.companyName)}
        <div class="co-main">
          <div class="co-title">${escapeHtml(c.jobTitle || c.companyName)}</div>
          <div class="co-sub">${escapeHtml(c.companyName)}${c.employmentType ? ' · ' + escapeHtml(c.employmentType) : ''}</div>
          <div class="co-meta">${range}${dur ? ' · ' + dur : ''}</div>
          ${place ? `<div class="co-meta">${escapeHtml(place)}</div>` : ''}
          <div style="margin-top:.35rem">
            ${c.rating ? `<span class="co-stars" title="${c.rating} out of 5">${'★'.repeat(c.rating)}${'☆'.repeat(5 - c.rating)}</span>` : ''}
            <span class="co-chip">Ended: ${escapeHtml(reason || '—')}</span>
          </div>
          ${c.description ? `<div class="co-desc">${escapeHtml(c.description)}</div>` : ''}
          ${c.achievements ? `<div class="co-desc"><strong>Achievements:</strong> ${escapeHtml(c.achievements)}</div>` : ''}
          ${(c.skills || []).length ? `<div>${c.skills.map(x => `<span class="co-chip">${escapeHtml(x)}</span>`).join('')}</div>` : ''}
          ${statsHtml(c)}
          ${attachmentsHtml(c)}
          <div class="co-actions">
            <button class="btn btn-primary btn-sm" onclick="viewDetails('${c.id}')">View Details</button>
            <button class="btn btn-ghost btn-sm" onclick="exportCompany('${c.id}')">Export</button>
            <button class="btn btn-ghost btn-sm" onclick="undoTenure('${c.id}')">↩ Undo Tenure Ended</button>
          </div>
        </div>
      </div>`;
  }).join('');

  const note = t => `<div style="text-align:center;padding:${html ? '1rem' : '2rem'} 1rem;color:var(--text-light);font-size:.88rem">${t}</div>`;
  if (loadError)              html += note(escapeHtml(loadError));
  else if (!companies.length) html += html
    ? note('No past companies yet.')
    : note('<strong>No company info yet.</strong><br>When a job ends, use <strong>+ → Tenure Ended</strong> on the Dashboard to save it here.');
  el.innerHTML = html;
  if (window.lucide) lucide.createIcons();
}

// ── Details (DTR) + Export ───────────────────
// Reads the archived daily records (users/{uid}/companies/{id}/records) and shows them like a DTR.
const recCache = {};
let detailsCompanyId = null;

async function loadCompanyRecords(id) {
  if (recCache[id]) return recCache[id];
  const snap = await db.collection('users').doc(currentUser.uid).collection('companies').doc(id).collection('records').get();
  recCache[id] = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.date.localeCompare(b.date));
  return recCache[id];
}

function fmt12(hhmm) {
  const t = timeInputToHm(hhmm);
  return t ? formatTime12(t.h, t.m) : '—';
}
function scheduleText(c) {
  const s = c.schedule;
  if (!s) return '—';
  return `${fmt12(s.workStart)} – ${fmt12(s.workEnd)}${s.breakHours ? ` · ${s.breakHours}h break` : ''}`;
}
function isInternJob(c) { return /intern/i.test(c.employmentType || ''); }

// One DTR line per archived record
function buildDtr(c, rows) {
  const wd = getWorkdayMinutes(c.schedule || userSettings);
  return rows.map(r => {
    const a = r.arch || {};
    const untimed = r.status === 'present' && !r.timeOutDisplay && r.date < (c.endDate || '9999');
    const row = { date: r.date, day: dayName(r.date).slice(0, 3), tin: '—', tout: '—', work: null, late: null, ot: 0, remark: '', tag: '',
                  usage: r.otUsageType || '', usageMins: r.otUsageMins || 0, offsetDates: r.otOffsetDates || [], kind: '' };
    if (r.status === 'holiday')      { row.tin = row.tout = 'HOL'; row.tag = 'HOL'; row.remark = 'Holiday'; }
    else if (r.status === 'absent' || untimed) { row.tin = row.tout = 'ABS'; row.tag = 'ABS'; row.remark = 'Absent'; }
    else if (r.status === 'ot-leave') {
      row.tin = row.tout = 'N/A'; row.tag = 'N/A';
      row.remark = leaveStatusLabel(r.otUsageType) || 'Leave';
      if (isOTFundedUsage(r.otUsageType)) { row.kind = offsetKind(r, wd); row.remark += ` (${row.kind === 'full' ? 'Full Day' : 'Early Out'})`; }
    } else {
      row.tin  = r.timeInDisplay  || '—';
      row.tout = r.timeOutDisplay || '—';
      if (isOTFundedUsage(r.otUsageType)) { row.kind = offsetKind(r, wd); row.remark = `Offset (${row.kind === 'full' ? 'Full Day' : 'Early Out'})`; }
    }
    // Late = timed in after the scheduled start
    if (r.status === 'present' && !untimed) {
      if (a.lateMins != null) row.late = a.lateMins;
      else if (c.schedule && r.timeInDisplay) {
        const t = parseTime12(r.timeInDisplay), ws = timeInputToHm(c.schedule.workStart);
        row.late = (t && ws) ? Math.max(0, (t.h * 60 + t.m) - (ws.h * 60 + ws.m)) : null;
      }
    }
    row.work = a.workMinutes != null ? a.workMinutes : (r.workMinutes != null ? r.workMinutes : null);
    row.ot   = a.otMinutes   != null ? a.otMinutes   : (r.otMinutes   || 0);
    if (row.late) row.remark = (row.remark ? row.remark + ' · ' : '') + `Late ${row.late}m`;
    return row;
  });
}

function summaryOf(c) {
  const st = c.stats || {};
  const earned = st.otEarnedMins || 0, used = st.otUsedMins || 0;
  return {
    present: st.presentDays || 0, absent: st.absences || 0, holidays: st.holidays || 0,
    late: st.lateDays != null ? st.lateDays : null, lateMins: st.lateMinsTotal || 0,
    hours: st.workMins || 0, earned, used,
    remaining: st.otRemainingMins != null ? st.otRemainingMins : Math.max(0, earned - used),
    fullCount: st.offsetFullCount || 0, fullMins: st.offsetFullMins || 0,
    earlyCount: st.offsetEarlyCount || 0, earlyMins: st.offsetEarlyMins || 0,
    leaveDays: st.leaveDays || 0, leaveCounts: st.leaveCounts || null,
  };
}

function tile(label, value, sub) {
  return `<div style="background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:.6rem .75rem">
    <div style="font-size:.68rem;color:var(--text-light);text-transform:uppercase;letter-spacing:.04em">${label}</div>
    <div style="font-size:1.05rem;font-weight:700;color:var(--text)">${value}</div>
    ${sub ? `<div style="font-size:.7rem;color:var(--text-light)">${sub}</div>` : ''}</div>`;
}
function tagBadge(t) {
  return t === 'HOL' ? `<span class="badge badge-holiday">HOL</span>` : t === 'ABS' ? `<span class="badge badge-danger">ABS</span>` : `<span class="badge badge-gray">N/A</span>`;
}

async function viewDetails(id) {
  const c = companies.find(x => x.id === id);
  if (!c) return;
  detailsCompanyId = id;
  document.getElementById('details-title').textContent = c.companyName;
  const body = document.getElementById('details-body');
  body.innerHTML = '<div class="spinner" style="margin:2rem auto"></div>';
  openModal('details-modal');
  try {
    const rows = await loadCompanyRecords(id);
    const dtr = buildDtr(c, rows), sm = summaryOf(c), intern = isInternJob(c);
    const reason = c.reason === 'Other' && c.reasonOther ? c.reasonOther : c.reason;
    const dur = fmtDuration(c.startDate, c.endDate);
    const info = (k, v) => v ? `<div style="display:flex;gap:.5rem;font-size:.84rem"><span style="color:var(--text-light);min-width:120px">${k}</span><strong style="word-break:break-word">${escapeHtml(v)}</strong></div>` : '';
    const grid = `display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:.6rem;margin:.5rem 0 1.1rem`;
    const h = t => `<div style="font-size:.8rem;font-weight:700;margin-top:1.1rem;text-transform:uppercase;letter-spacing:.05em;color:var(--text-light)">${t}</div>`;

    let html = `<div style="display:grid;gap:.3rem">
      ${info('Company', c.companyName)}${info('Position', c.jobTitle)}${info('Employment Type', c.employmentType)}
      ${info('Tenure', `${c.startDate ? formatDateShort(c.startDate) : '—'} – ${formatDateShort(c.endDate)}${dur ? ' (' + dur + ')' : ''}`)}
      ${info('Work Schedule', scheduleText(c))}${info('Location', [c.location, c.workSetup].filter(Boolean).join(' · '))}
      ${info('Reason for Ending', reason)}${info('Rating', c.rating ? '★'.repeat(c.rating) + '☆'.repeat(5 - c.rating) + ` (${c.rating}/5)` : '')}
      ${c.description ? info('Job Description', c.description) : ''}${c.achievements ? info('Achievements', c.achievements) : ''}${(c.skills || []).length ? info('Skills', c.skills.join(', ')) : ''}
    </div>`;

    html += h('Attendance Summary') + `<div style="${grid}">
      ${tile('Days Present', sm.present)}${tile('Days Absent', sm.absent)}
      ${tile('Days Late', sm.late != null ? sm.late : '—', sm.late != null && sm.late ? `${sm.lateMins} min total` : '')}
      ${tile('Holidays', sm.holidays)}${tile('Hours Rendered', minutesToHm(sm.hours))}</div>`;

    if (!intern) {
      const lc = sm.leaveCounts;
      html += h('Overtime / Offset') + `<div style="${grid}">
        ${tile('Total OT Earned', minutesToHm(sm.earned))}${tile('Offset Used', minutesToHm(sm.used))}${tile('Offset Remaining', minutesToHm(sm.remaining))}
        ${tile('Full Day Leave Offset', `${sm.fullCount} day${sm.fullCount !== 1 ? 's' : ''}`, minutesToHm(sm.fullMins))}
        ${tile('Early Out Offset', `${sm.earlyCount} time${sm.earlyCount !== 1 ? 's' : ''}`, minutesToHm(sm.earlyMins))}
        ${tile('Leave Days', sm.leaveDays, lc ? `SL ${lc.SL} · VL ${lc.VL} · BL ${lc.BL}` : '')}</div>`;
    }

    html += h('Daily Time Record');
    html += dtr.length ? `<div class="table-wrap" style="margin-top:.5rem;max-height:340px;overflow:auto"><table>
      <thead><tr><th>Date</th><th>Day</th><th>Time In</th><th>Time Out</th><th>Work Hours</th><th>Late</th><th>OT</th><th>Remarks</th></tr></thead><tbody>
      ${dtr.map(r => `<tr>
        <td>${formatDateShort(r.date)}</td><td>${r.day}</td>
        <td>${r.tag ? tagBadge(r.tag) : escapeHtml(r.tin)}</td><td>${r.tag ? tagBadge(r.tag) : escapeHtml(r.tout)}</td>
        <td>${r.work != null && !r.tag ? minutesToHm(r.work) : '—'}</td>
        <td>${r.late ? `<span class="badge badge-warning">${r.late}m</span>` : (r.late === 0 ? '—' : '—')}</td>
        <td>${r.ot > 0 ? minutesToHm(r.ot) : '—'}</td>
        <td style="font-size:.78rem">${escapeHtml(r.remark || '')}</td></tr>`).join('')}
      </tbody></table></div>`
      : `<div style="font-size:.84rem;color:var(--text-light);padding:.6rem 0">No daily records were archived for this job.</div>`;

    if (!intern) {
      const offs = dtr.filter(r => isOTFundedUsage(r.usage));
      html += h('Offset Usage') + (offs.length ? `<div class="table-wrap" style="margin-top:.5rem"><table>
        <thead><tr><th>Date Used</th><th>How Used</th><th>Hours Used</th><th>OT Dates Used</th></tr></thead><tbody>
        ${offs.map(r => `<tr><td>${formatDateShort(r.date)}</td><td>${offsetKindLabel(r.kind)}</td><td>${minutesToHm(r.usageMins)}</td>
          <td style="font-size:.78rem;color:var(--text-light)">${r.offsetDates.map(formatDateShort).join(', ') || '—'}</td></tr>`).join('')}
        </tbody></table></div>`
        : `<div style="font-size:.84rem;color:var(--text-light);padding:.6rem 0">No offsets were used.</div>`);
    }
    body.innerHTML = html;
  } catch (e) {
    console.error(e);
    body.innerHTML = `<div style="padding:1.5rem;text-align:center;color:var(--text-light)">Couldn't load the records for this job.</div>`;
  }
}

function csvCell(v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }

async function exportCompany(id) {
  const c = companies.find(x => x.id === id);
  if (!c) return;
  try {
    const rows = await loadCompanyRecords(id);
    const dtr = buildDtr(c, rows), sm = summaryOf(c), intern = isInternJob(c);
    const reason = c.reason === 'Other' && c.reasonOther ? c.reasonOther : c.reason;
    const L = [];
    const add = (...cells) => L.push(cells.map(csvCell).join(','));
    add('COMPANY TENURE RECORD');
    add('Company', c.companyName); add('Position', c.jobTitle || ''); add('Employment Type', c.employmentType || '');
    add('Location', [c.location, c.workSetup].filter(Boolean).join(' · '));
    add('Tenure Start', c.startDate ? formatDateShort(c.startDate) : ''); add('Tenure End', formatDateShort(c.endDate)); add('Duration', fmtDuration(c.startDate, c.endDate));
    add('Reason for Ending', reason || ''); add('Work Schedule', scheduleText(c)); add('Rating', c.rating ? c.rating + '/5' : '');
    add('Job Description', c.description || ''); add('Achievements', c.achievements || ''); add('Skills', (c.skills || []).join(', '));
    L.push('');
    add('SUMMARY');
    add('Days Present', sm.present); add('Days Absent', sm.absent);
    add('Days Late', sm.late != null ? sm.late : '', sm.late ? `${sm.lateMins} min total` : '');
    add('Holidays', sm.holidays); add('Hours Rendered', minutesToHm(sm.hours));
    if (!intern) {
      add('Total OT Earned', minutesToHm(sm.earned)); add('Offset Used', minutesToHm(sm.used)); add('Offset Remaining', minutesToHm(sm.remaining));
      add('Full Day Leave Offset', `${sm.fullCount} day(s)`, minutesToHm(sm.fullMins));
      add('Early Out Offset', `${sm.earlyCount} time(s)`, minutesToHm(sm.earlyMins));
      add('Leave Days', sm.leaveDays);
    }
    L.push('');
    add('DAILY TIME RECORD');
    add('Date', 'Day', 'Time In', 'Time Out', 'Work Hours', 'Late (min)', 'Overtime', 'Remarks');
    dtr.forEach(r => add(formatDateShort(r.date), r.day, r.tin, r.tout, r.work != null && !r.tag ? minutesToHm(r.work) : '', r.late || '', r.ot > 0 ? minutesToHm(r.ot) : '', r.remark));
    if (!intern) {
      const offs = dtr.filter(r => isOTFundedUsage(r.usage));
      if (offs.length) {
        L.push(''); add('OFFSET USAGE'); add('Date Used', 'How Used', 'Hours Used', 'OT Dates Used');
        offs.forEach(r => add(formatDateShort(r.date), offsetKindLabel(r.kind), minutesToHm(r.usageMins), r.offsetDates.map(formatDateShort).join('; ')));
      }
    }
    const blob = new Blob(['\uFEFF' + L.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `DTR_${(c.companyName || 'company').replace(/[^\w-]+/g, '_')}_${c.endDate}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    showToast('Exported ✓', 'success');
  } catch (e) {
    showToast('Export failed: ' + e.message, 'error');
  }
}

// ── Attachments ──────────────────────────────
// Stored in Firestore (no extra Firebase service needed): users/{uid}/companies/{id}/attachments/{attId}
// holds the name/type/thumbnail, and .../chunks/{n} holds the file data split into ≤700 KB pieces.
let attachTargetId = null;

function attRef(companyId) {
  return db.collection('users').doc(currentUser.uid).collection('companies').doc(companyId).collection('attachments');
}

function pickAttachments(companyId) {
  attachTargetId = companyId;
  const input = document.getElementById('att-input');
  input.value = '';
  input.click();
}

function fileExt(name) { return (name.split('.').pop() || '').toLowerCase(); }

function readAsDataURL(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read ' + file.name));
    r.readAsDataURL(file);
  });
}
function loadImageFile(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload  = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not read ' + file.name)); };
    img.src = url;
  });
}
function scaleToJpeg(img, maxSide, quality) {
  const k = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', quality);
}

async function onAttachmentsChosen(input) {
  const files = [...input.files];
  const companyId = attachTargetId;
  if (!files.length || !companyId) return;
  for (const file of files) {
    const have = (attachments[companyId] || []).length;
    if (have >= ATT_MAX_FILES) { showToast(`Up to ${ATT_MAX_FILES} attachments per company.`, 'error'); break; }
    if (!ATT_EXTS.includes(fileExt(file.name))) { showToast(`${file.name}: only PDF, PNG, JPG or JPEG files are allowed.`, 'error'); continue; }
    try {
      showToast(`Uploading ${file.name}…`, 'default');
      await saveAttachment(companyId, file);
    } catch (e) {
      showToast(e.message || 'Upload failed.', 'error');
    }
  }
  input.value = '';
  renderCompanies();
}

async function saveAttachment(companyId, file) {
  const isPdf = fileExt(file.name) === 'pdf';
  let dataUrl, thumb = '', type;
  if (isPdf) {
    if (file.size > ATT_MAX_PDF) throw new Error(`${file.name}: PDFs can be up to 3 MB.`);
    dataUrl = await readAsDataURL(file);
    type = 'application/pdf';
  } else {
    const img = await loadImageFile(file);          // images are resized/compressed to keep them small
    dataUrl = scaleToJpeg(img, 1600, 0.82);
    thumb   = scaleToJpeg(img, 200, 0.7);
    type = 'image/jpeg';
  }
  if (dataUrl.length > ATT_CHUNK * 6) throw new Error(`${file.name} is too large.`);

  const col = attRef(companyId);
  const docRef = col.doc();
  const parts = [];
  for (let i = 0; i < dataUrl.length; i += ATT_CHUNK) parts.push(dataUrl.slice(i, i + ATT_CHUNK));
  try {
    const batch = db.batch();
    parts.forEach((data, i) => batch.set(docRef.collection('chunks').doc(String(i).padStart(3, '0')), { i, data }));
    await batch.commit();
    const meta = { name: file.name, type, size: file.size, thumb, chunks: parts.length, createdMs: Date.now() };
    await docRef.set(meta);                          // meta last, so it only exists when the data is complete
    (attachments[companyId] = attachments[companyId] || []).push({ id: docRef.id, ...meta });
  } catch (e) {
    await removeAttachmentDocs(companyId, docRef.id).catch(() => {});
    throw e;
  }
}

async function removeAttachmentDocs(companyId, attId) {
  const ref = attRef(companyId).doc(attId);
  const chunks = await ref.collection('chunks').get();
  const batch = db.batch();
  chunks.docs.forEach(d => batch.delete(d.ref));
  batch.delete(ref);
  await batch.commit();
}

async function deleteAttachment(companyId, attId) {
  const a = (attachments[companyId] || []).find(x => x.id === attId);
  const ok = await showConfirmDialog({
    title: 'Remove Attachment?',
    message: `Remove <strong>${escapeHtml(a ? a.name : 'this file')}</strong>? This can't be undone.`,
    confirmLabel: 'Remove', danger: true,
  });
  if (!ok) return;
  try {
    await removeAttachmentDocs(companyId, attId);
    attachments[companyId] = (attachments[companyId] || []).filter(x => x.id !== attId);
    renderCompanies();
    showToast('Attachment removed.', 'default');
  } catch (e) { showToast('Error: ' + e.message, 'error'); }
}

// Lightbox — click a thumbnail to see the full image / PDF
const attCache = {};
let lightboxBlobUrl = null;

async function openAttachment(companyId, attId) {
  const a = (attachments[companyId] || []).find(x => x.id === attId);
  if (!a) return;
  const lb = document.getElementById('att-lightbox');
  const body = document.getElementById('att-lightbox-body');
  document.getElementById('att-lightbox-title').textContent = a.name;
  body.innerHTML = '<div class="spinner" style="margin:2rem auto"></div>';
  lb.classList.remove('hidden');
  try {
    let dataUrl = attCache[attId];
    if (!dataUrl) {
      const snap = await attRef(companyId).doc(attId).collection('chunks').get();
      dataUrl = snap.docs.map(d => d.data()).sort((x, y) => x.i - y.i).map(x => x.data).join('');
      attCache[attId] = dataUrl;
    }
    const dl = document.getElementById('att-lightbox-download');
    dl.href = dataUrl; dl.download = a.name;
    if (a.type === 'application/pdf') {
      const bytes = atob(dataUrl.split(',')[1]);
      const arr = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
      lightboxBlobUrl = URL.createObjectURL(new Blob([arr], { type: 'application/pdf' }));
      body.innerHTML = `<iframe src="${lightboxBlobUrl}" title="${escapeHtml(a.name)}" style="width:100%;height:100%;border:0;background:#fff;border-radius:8px"></iframe>`;
    } else {
      body.innerHTML = `<img src="${dataUrl}" alt="${escapeHtml(a.name)}" style="max-width:100%;max-height:100%;object-fit:contain;border-radius:8px"/>`;
    }
  } catch (e) {
    body.innerHTML = `<div style="color:#fff;padding:2rem;text-align:center">Couldn't load this file.</div>`;
  }
}

function closeLightbox() {
  const lb = document.getElementById('att-lightbox');
  if (!lb || lb.classList.contains('hidden')) return;
  lb.classList.add('hidden');
  document.getElementById('att-lightbox-body').innerHTML = '';
  if (lightboxBlobUrl) { URL.revokeObjectURL(lightboxBlobUrl); lightboxBlobUrl = null; }
}

// ── Undo: move the archived records back and drop the entry ──
async function undoTenure(id) {
  const c = companies.find(x => x.id === id);
  if (!c) return;
  const n = (c.stats && c.stats.records) || 0;
  const attCount = (attachments[id] || []).length;
  const proceed = await showConfirmDialog({
    title: 'Undo Tenure Ended?',
    message: `This restores the <strong>${n}</strong> archived record${n !== 1 ? 's' : ''} from <strong>${escapeHtml(c.companyName)}</strong> to your Dashboard, Attendance, Overtime and Badges, and removes it from this list.` +
      (attCount ? ` Its ${attCount} attachment${attCount !== 1 ? 's' : ''} will be removed too.` : '') +
      (activeRecordCount > 0 ? ` You already have ${activeRecordCount} record${activeRecordCount !== 1 ? 's' : ''} in your current job; they stay, but a restored record replaces any on the same date.` : ''),
    confirmLabel: 'Undo',
    danger: true,
  });
  if (!proceed) return;

  try {
    const userRef = db.collection('users').doc(currentUser.uid);
    const attCol  = userRef.collection('attendance');
    const compRef = userRef.collection('companies').doc(id);
    const arch    = await compRef.collection('records').get();

    // Restore first, delete the archive after — a failure midway never loses data
    await commitInChunks(arch.docs.map(d => b => { const { arch: _extra, ...rest } = d.data(); b.set(attCol.doc(d.id), rest); }));
    await commitInChunks(arch.docs.map(d => b => b.delete(d.ref)));

    // Attachments belong to the entry that is being removed
    for (const a of (attachments[id] || [])) await removeAttachmentDocs(id, a.id).catch(() => {});

    // Bring back the company/position/type only if the user hasn't set a newer job since
    const snap = c.settingsSnapshot || {};
    if (!userSettings.companyName && !userSettings.jobPosition && (snap.companyName || snap.jobPosition)) {
      const restore = { companyName: snap.companyName || '', jobPosition: snap.jobPosition || '' };
      if (userSettings.userType === 'unemployed' && snap.userType) restore.userType = snap.userType;
      await userRef.collection('config').doc('settings').set(restore, { merge: true });
    }
    await compRef.delete();

    clearSettingsCache();
    userSettings = await getUserSettings(currentUser.uid);
    updateSidebarUser();
    await loadCompanies();
    showToast(`Restored ${arch.size} records from ${c.companyName}.`, 'success');
  } catch(e) {
    showToast('Error: ' + e.message, 'error');
  }
}

async function commitInChunks(ops, size = 400) {
  for (let i = 0; i < ops.length; i += size) {
    const batch = db.batch();
    ops.slice(i, i + size).forEach(fn => fn(batch));
    await batch.commit();
  }
}
