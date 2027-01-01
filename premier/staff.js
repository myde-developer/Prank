// Helper admins + admin notifications
(() => {
  const originalInit = initializeRole, originalSave = saveToStorage;
  let staff = null, latest = {};
  const list = v => Object.values(v || {}).filter(Boolean);
  getTournamentRef().on('value', s => latest = JSON.parse(JSON.stringify(s.val() || {})));

  window.initializeRole = async () => {
    const number = sessionStorage.getItem('dlsStaff');
    if (new URLSearchParams(location.search).get('boss') || !number) {
      sessionStorage.removeItem('dlsStaff');
      await originalInit();
      if (userRole === 'admin') bossPanel();
      else if (timerBar()) timerBar().style.display = 'none';
      return;
    }
    if (timerBar()) timerBar().style.display = 'none';
    const me = (await db.ref('portal/admins/' + number).once('value')).val();
    if (!me) { sessionStorage.removeItem('dlsStaff'); return originalInit(); }
    staff = me.name || number;
    userRole = 'staff'; isAdmin = true;
    updateRoleUI();
    ['set-deadline-btn', 'modal-penalty-btn', 'modal-replace-btn'].forEach(id => document.getElementById(id)?.remove());
    document.querySelector('[onclick="openDirectFixtureEditor()"]')?.remove();
    ['swapFixture', 'editFixtureTeamName', 'openDirectFixtureEditor', 'resetTournament', 'openChangePasswordModal',
     'openPenaltyModal', 'openReplaceTeamModal', 'openSetDeadlineModal', 'relegateTeam', 'restoreTeam']
      .forEach(n => window[n] = () => showToast('Only the main admin can do that'));
    checkAndLoadTournament();
    showToast('Signed in as ' + staff);
  };

  // Log what a helper changed
  window.saveToStorage = () => {
    const before = latest;
    originalSave();
    if (!staff) return;
    const changes = [];
    for (const key of ['fixtures', 'knockoutMatches']) {
      const old = new Map(list(before[key]).map(f => [f.id, f]));
      for (const f of list(key === 'fixtures' ? fixtures : knockoutMatches)) {
        const o = old.get(f.id) || {};
        if (f.played && (!o.played || o.homeScore !== f.homeScore || o.awayScore !== f.awayScore))
          changes.push(`${f.home || f.homeTeam || f.team1} ${f.homeScore}-${f.awayScore} ${f.away || f.awayTeam || f.team2}`);
      }
    }
    Object.keys(releasedGameweeks || {}).forEach(r => {
      if (releasedGameweeks[r] && !(before.releasedGameweeks || {})[r]) changes.push('Released gameweek ' + r);
    });
    changes.forEach(action => db.ref('portal/log').push({ by: staff, league: CURRENT_LEAGUE, action, time: Date.now() }));
  };

  const timerBar = () => document.getElementById('round-timer-countdown')?.parentElement.parentElement;

  // Refresh viewers' gameweeks when a deadline passes while the page is open
  let shown = '';
  setInterval(() => {
    const open = [...new Set(list(latest.fixtures).map(f => f.round))].filter(r => isGameweekReleased(r)).join();
    if (shown && open !== shown) { renderGameweekTabs(); renderFixtures(); }
    shown = open;
  }, 10000);

  function el(tag, text, css) {
    const e = document.createElement(tag);
    if (text) e.textContent = text;
    if (css) e.style.cssText = css;
    return e;
  }

  function bossPanel() {
    const btn = el('button', '🔔', 'position:fixed;left:16px;bottom:16px;z-index:60;width:52px;height:52px;border-radius:50%;background:#4f46e5;font-size:22px');
    const box = el('div', '', 'position:fixed;inset:10% 5%;z-index:70;background:#fff;color:#111;border:1px solid #ccc;border-radius:16px;padding:16px;overflow:auto;display:none;max-width:420px;margin:auto');
    const input = el('input', '', 'border:1px solid #ccc;border-radius:8px;padding:8px;width:65%');
    input.placeholder = '0803... or +218...'; input.inputMode = 'tel';
    const add = el('button', 'Add admin', 'margin-left:8px;padding:8px;font-weight:bold;color:#4f46e5');
    const close = el('button', 'Close', 'float:right');
    const people = el('div'), log = el('div');
    add.onclick = () => {
      const n = (v => { const t = v.trim(); let d = t.replace(/\D/g, '');
  if (t.startsWith('+')) return d;
  if (d.startsWith('00')) return d.slice(2);
  if (d.startsWith('0')) return '234' + d.slice(1);
  return d.length === 10 ? '234' + d : d; })(input.value);
      if (n.length < 10) return showToast('Enter the full number');
      db.ref('portal/admins/' + n).update({ added: Date.now() }); input.value = '';
    };
    close.onclick = () => box.style.display = 'none';
    btn.onclick = () => { box.style.display = 'block'; btn.textContent = '🔔'; };
    box.append(close, el('h3', 'Helper admins', 'font-weight:bold'), input, add, people,
      el('h3', 'Activity', 'font-weight:bold;margin-top:16px'), log);
    document.body.append(btn, box);

    db.ref('portal/admins').on('value', s => {
      people.replaceChildren();
      Object.entries(s.val() || {}).forEach(([n, a]) => {
        const row = el('div', `${a.name || 'Not logged in yet'} (${n}) `, 'padding:6px 0');
        const rm = el('button', 'Remove', 'color:#e11d48');
        rm.onclick = () => confirm('Remove this admin?') && db.ref('portal/admins/' + n).remove();
        row.append(rm); people.append(row);
      });
    });
    const opened = Date.now();
    db.ref('portal/log').limitToLast(30).on('child_added', s => {
      const x = s.val();
      log.prepend(el('div', `${x.by} (${x.league}): ${x.action} · ${new Date(x.time).toLocaleString()}`, 'padding:6px 0;border-bottom:1px solid #eee;font-size:13px'));
      if (x.time > opened) { showToast(`🔔 ${x.by}: ${x.action}`); btn.textContent = '🔴'; }
    });
  }
})();
