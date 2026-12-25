// ==================== FIREBASE & GLOBALS ====================
const firebaseConfig = {
    apiKey: "AIzaSyBmy0tmvaYcw9KsQQRH7RLKcXC8EN6WFqY",
    authDomain: "dls-premier-league.firebaseapp.com",
    projectId: "dls-premier-league",
    storageBucket: "dls-premier-league.firebasestorage.app",
    messagingSenderId: "975087030284",
    appId: "1:975087030284:web:7708718fffd9180c009e29"
};
firebase.initializeApp(firebaseConfig);
const db = firebase.database();

// LOCKED TO PREMIER LEAGUE ONLY
const CURRENT_LEAGUE = 'championsleague';

function getTournamentRef() {
    return db.ref(`${CURRENT_LEAGUE}/tournament_data`);
}
function getChatRef() {
    return db.ref(`${CURRENT_LEAGUE}/chat_messages`);
}
function getPollsRef() {
    return db.ref(`${CURRENT_LEAGUE}/chat_polls`);
}
function getTypingRef() {
    return db.ref(`${CURRENT_LEAGUE}/chat_typing`);
}

let teams = {}, knockoutMatches = [], tournamentPhase = 'league';
let currentSelectedRound = 1, isAdmin = false, adminHash = "";
let tickerInterval = null, currentTickerFactIndex = 0, tickerFacts = [];
let pendingFixtureId = null, pendingHomeScore = null, pendingAwayScore = null;
let currentPenaltyTeam = null, pendingAssignFixtureId = null, pendingAssignSide = null, currentViewerFixtureId = null;
let currentPredictionFixtureId = null, currentBanterFixtureId = null;
let chatMessagesRef = null;
let autoStartNextRound = false;
let releasedGameweeks = {};
let roundStartTimes = {};
let roundPaused = {};
let typingTimeout = null;
let isTyping = false;
let unreadMessagesCount = 0;
let lastReadTimestamp = localStorage.getItem('chatLastRead') ? parseInt(localStorage.getItem('chatLastRead')) : Date.now();
let isChatModalOpen = false;
let currentMentionText = '';
let pendingReplaceOldTeam = null;
let isLoadingLeague = false;
let userRole = null;

let _fixIdCounter = Date.now();
function nextFixtureId() { return ++_fixIdCounter; }

function shuffleArray(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

function getStageWinners(stageId) {
    const stage = tournament.knockoutStages[stageId];
    if (!stage || !Array.isArray(stage.ties)) return [];
    const winners = stage.ties.map(t => t.winner).filter(w => w);
    return winners;
}

function getStageLosers(stageId) {
    const stage = tournament.knockoutStages[stageId];
    if (!stage || !Array.isArray(stage.ties)) return [];
    const losers = stage.ties.map(t => {
        if (!t.winner) return null;
        return t.winner === t.home ? t.away : t.home;
    }).filter(l => l);
    return losers;
}

// ==================== KNOCKOUT SCORE EDITOR ====================
let currentEditingTie = null;
let currentEditingStage = null;

function openTieEditor(stageId, tieIndex) {
    if (!isAdmin) return;
    const stage = tournament.knockoutStages[stageId];
    if (!stage || !stage.ties[tieIndex]) return;
    const tie = stage.ties[tieIndex];
    currentEditingTie = { stageId, tieIndex };
    currentEditingStage = stageId;

    const modal = document.getElementById('tie-editor-modal');
    const title = document.getElementById('tie-editor-title');
    const body = document.getElementById('tie-editor-body');

    title.innerText = `${getStageLabel(stageId)} – ${tie.home} vs ${tie.away}`;

    let html = '';
    tie.legs.forEach((leg, idx) => {
        const legLabel = `Leg ${idx + 1}`;
        const homeScore = leg.played ? leg.homeScore : '';
        const awayScore = leg.played ? leg.awayScore : '';
        html += `
            <div class="border-b border-gray-200 pb-3 mb-3">
                <p class="text-xs font-semibold text-gray-500">${legLabel}</p>
                <div class="flex items-center gap-3 mt-1">
                    <span class="text-sm font-medium w-20 truncate">${leg.home}</span>
                    <input type="number" id="tie-home-${idx}" value="${homeScore}" placeholder="0" class="w-12 text-center border rounded-lg px-2 py-1 text-sm">
                    <span class="text-gray-400">:</span>
                    <input type="number" id="tie-away-${idx}" value="${awayScore}" placeholder="0" class="w-12 text-center border rounded-lg px-2 py-1 text-sm">
                    <span class="text-sm font-medium w-20 truncate">${leg.away}</span>
                </div>
                ${leg.played ? `<div class="text-xs text-gray-400 mt-1">✅ Already played – overwriting will reset aggregate.</div>` : ''}
            </div>
        `;
    });
    html += `<label class="text-xs font-semibold text-gray-500">Penalty winner (only if level)</label>
        <select id="tie-penalty" class="w-full border rounded-lg p-2 text-sm"><option value="">—</option>${[tie.home, tie.away].map(n => `<option ${tie.penaltyWinner === n ? 'selected' : ''}>${n}</option>`).join('')}</select>`;
    body.innerHTML = html;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function closeTieEditor() {
    document.getElementById('tie-editor-modal').classList.add('hidden');
    document.getElementById('tie-editor-modal').classList.remove('flex');
    currentEditingTie = null;
    currentEditingStage = null;
}



// ==================== TOURNAMENT DATA STRUCTURE ====================
const TOURNAMENT_CONFIG = {
    qualificationRounds: 4,
    qualifiers: 16,
    knockoutStages: ['ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'FINAL'],
    legs: { ROUND_OF_16: 2, QUARTER_FINAL: 2, SEMI_FINAL: 2, FINAL: 1 }
};

let tournament = {
    players: {},
    qualificationPlayoffs: [],
    qualificationStandings: [],
    knockoutStages: {
        ROUND_OF_16: { ties: [], status: 'NOT_CREATED' },
        QUARTER_FINAL: { ties: [], status: 'NOT_CREATED' },
        SEMI_FINAL: { ties: [], status: 'NOT_CREATED' },
        THIRD_PLACE: { ties: [], status: 'NOT_CREATED' },
        FINAL: { ties: [], status: 'NOT_CREATED' }
    },
    currentStage: null,
    champion: null,
    championDate: null,
    commandHistory: [],
    qualificationConfirmed: false,
    format: 'playoffs',            // ← ADD
    celebration: { intro: '', remarks: {}, trophyImage: null },   // ← ADD
    aliases: {}                    // ← ADD
};

function applyBulkImport() {
    const raw = document.getElementById('bulk-import-text').value.trim();
    if (!raw) { showToast("Paste some names first"); return; }

    const names = raw
        .split('\n')
        .map(l => l.replace(/^\s*\d+[\.\)\-:]*\s*/, '').replace(/^[-•*]\s*/, '').trim())
        .filter(n => n.length > 0);

    if (names.length === 0) { showToast("No valid names found"); return; }

    const count = parseInt(document.getElementById('team-count').value);
    let filled = 0;
    for (let i = 1; i <= count; i++) {
        const input = document.getElementById(`team-input-${i}`);
        if (input && names[i - 1]) {
            input.value = names[i - 1];
            filled++;
        }
    }
    showToast(`✅ Imported ${filled} name(s)`);
}
// ==================== ROLE SELECTION ====================




function loadTournamentData(data) {
    adminHash = data.adminHash || adminHash;
    teams = data.players || {};

    // Format
    tournament.format = data.format || 'playoffs';

    // Qualification playoffs / groups
    if (data.fixtures && data.fixtures.length > 0 && !data.qualificationPlayoffs) {
        tournament.qualificationPlayoffs = [{ round: 1, fixtures: data.fixtures }];
    } else {
        tournament.qualificationPlayoffs = data.qualificationPlayoffs || [];
    }

    // Build default knockout stages (ensures every stage exists with ties array)
    const defaultStages = {
        ROUND_OF_16: { ties: [], status: 'NOT_CREATED' },
        QUARTER_FINAL: { ties: [], status: 'NOT_CREATED' },
        SEMI_FINAL: { ties: [], status: 'NOT_CREATED' },
        THIRD_PLACE: { ties: [], status: 'NOT_CREATED' },
        FINAL: { ties: [], status: 'NOT_CREATED' }
    };
    if (data.knockoutStages) {
        for (let stage in defaultStages) {
            if (data.knockoutStages[stage]) {
                defaultStages[stage].ties = Array.isArray(data.knockoutStages[stage].ties)
                    ? data.knockoutStages[stage].ties
                    : [];
                defaultStages[stage].status = data.knockoutStages[stage].status || 'NOT_CREATED';
            }
        }
    }
    tournament.knockoutStages = defaultStages;

    tournament.currentStage = data.currentStage || null;
    tournament.champion = data.champion || null;
    tournament.championDate = data.championDate || null;
    tournament.commandHistory = data.commandHistory || [];
    tournament.qualificationConfirmed = data.qualificationConfirmed || false;
    tournament.celebration = data.celebration || { intro: '', remarks: {}, trophyImage: null };
    tournament.aliases = data.aliases || {};

    // Recalculate standings & render everything
    updateQualificationStandings();
    renderQualificationTable();
    renderPlayoffTabs();
    renderPlayoffFixtures();
    renderKnockoutBracket();
    updateTournamentStatusBar();

    const setup = document.getElementById('setup-section');
    if (setup) setup.classList.add('hidden');
    const dashboard = document.getElementById('dashboard-section');
    if (dashboard) dashboard.classList.remove('hidden');

    // Show format chip on status bar
    updateFormatChip();

}

// Small helper to show the current format on the status bar
function updateFormatChip() {
    const bar = document.getElementById('tournament-status-bar');
    if (!bar) return;
    let chip = document.getElementById('format-chip');
    if (!chip) {
        chip = document.createElement('span');
        chip.id = 'format-chip';
        chip.className = 'text-[10px] font-bold uppercase tracking-wider px-3 py-1 rounded-full';
        const row = bar.querySelector('.flex.items-center.gap-4');
        if (row) row.appendChild(chip);
    }
    const isGroups = tournament.format === 'groups';
    chip.innerText = isGroups ? '👥 Groups' : '🎲 Match Days';
    chip.className = 'text-[10px] font-bold uppercase tracking-wider px-3 py-1 rounded-full ' +
        (isGroups ? 'bg-purple-100 text-purple-700' : 'bg-indigo-100 text-indigo-700');
}

// ==================== HELPERS ====================
function showToast(msg) {
    const c = document.getElementById("toast-container");
    if (c) { let t = document.createElement("div"); t.className = "toast"; t.innerText = msg; c.appendChild(t); setTimeout(() => t.remove(), 2500); }
}
function saveToStorage() {
    if (!isAdmin) return;
    const data = {
        adminHash,
        players: teams,
        qualificationPlayoffs: tournament.qualificationPlayoffs,
        knockoutStages: tournament.knockoutStages,
        currentStage: tournament.currentStage,
        champion: tournament.champion,
        championDate: tournament.championDate,
        commandHistory: tournament.commandHistory,
        qualificationConfirmed: tournament.qualificationConfirmed,
        celebration: tournament.celebration || null,
        format: tournament.format || 'playoffs',
        aliases: tournament.aliases || {}
    };
    getTournamentRef().set(data)
        .then(() => console.log("✅ Firebase write OK"))
        .catch(err => { console.error("❌ Firebase write FAILED:", err); showToast("⚠️ Save failed"); });
}

function getCurrentUserId() {
    let id = localStorage.getItem('chatUserId');
    if (!id) {
        id = 'user_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
        localStorage.setItem('chatUserId', id);
    }
    return id;
}

// ==================== GROUP STAGE MODE ====================
function generateGroupStage() {
    if (!isAdmin) return;
    const playerNames = Object.keys(teams).filter(n => !teams[n].relegated);
    if (!validPlayerCount(playerNames.length)) {
        showToast("Group stage needs an even number of players from 16 to 40");
        return;
    }

    const shuffled = shuffleArray([...playerNames]);
    const groupNames = ['A', 'B', 'C', 'D'];
    const groups = [];

    groupNames.forEach((gName, gIdx) => {
        const groupPlayers = shuffled.filter((_, i) => i % 4 === gIdx);
        const rounds = generateRoundRobinWithRest(groupPlayers);
        const fixtures = [];

        rounds.forEach((roundPairs, roundIdx) => {
            roundPairs.forEach(({ home, away }) => {
                fixtures.push({
                    id: nextFixtureId(),
                    home,
                    away,
                    homeScore: null,
                    awayScore: null,
                    played: false,
                    cancelled: false,
                    events: [],
                    report: null,
                    predictions: [],
                    banter: [],
                    group: gName,
                    round: roundIdx + 1
                });
            });
        });

        groups.push({
            round: gIdx + 1,
            groupName: gName,
            fixtures
        });
    });

    tournament.qualificationPlayoffs = groups;
    tournament.format = 'groups';
    saveToStorage();
    updateQualificationStandings();
    renderQualificationTable();
    renderPlayoffTabs();
    renderPlayoffFixtures();
    showToast("✅ Group stage created — 4 groups");
}

// Circle-method round robin with 1 resting player per round
function generateRoundRobinWithRest(players) {
    const arr = [...players];
    if (arr.length % 2 !== 0) arr.push(null);

    const n = arr.length;
    const rounds = [];

    for (let r = 0; r < n - 1; r++) {
        const roundPairs = [];
        for (let i = 0; i < n / 2; i++) {
            const a = arr[i];
            const b = arr[n - 1 - i];
            if (a !== null && b !== null) {
                roundPairs.push(r % 2 === 0 ? { home: a, away: b } : { home: b, away: a });
            }
        }
        rounds.push(roundPairs);
        const last = arr.pop();
        arr.splice(1, 0, last);
    }

    return rounds;
}

function updateGroupQualifiers() {
    if (tournament.format !== 'groups') return;
    const groupNames = ['A', 'B', 'C', 'D'];
    const qualifiedNames = new Set();

    groupNames.forEach(gName => {
        const group = tournament.qualificationPlayoffs.find(p => p.groupName === gName);
        if (!group) return;
        const groupPlayerNames = new Set();
        group.fixtures.forEach(f => {
            if (f.home) groupPlayerNames.add(f.home);
            if (f.away) groupPlayerNames.add(f.away);
        });
        const groupPlayers = tournament.qualificationStandings.filter(p => groupPlayerNames.has(p.name));
        groupPlayers.forEach((p, idx) => { if (idx < 4) qualifiedNames.add(p.name); });
    });

    tournament.qualificationStandings.forEach(p => {
        p.qualified = qualifiedNames.has(p.name);
    });
    tournament.qualificationConfirmed = true;
    saveToStorage();
    renderQualificationTable();
    showToast(`✅ ${qualifiedNames.size} players qualified (top 4 per group)`);
}

function getPlayerGroup(playerName) {
    for (const group of tournament.qualificationPlayoffs) {
        if (!group.groupName) continue;
        for (const f of group.fixtures) {
            if (f.home === playerName || f.away === playerName) return group.groupName;
        }
    }
    return '?';
}

// ==================== QUALIFICATION PLAYOFFS ====================
function generateQualificationPlayoff(roundIndex) {
    if (!isAdmin) return;
    if (roundIndex > TOURNAMENT_CONFIG.qualificationRounds) { showToast('Only four match days'); return; }
    const playerNames = Object.keys(teams).filter(name => !teams[name].relegated);
    if (playerNames.length % 2 !== 0) {
        showToast("Odd number of players – add a BYE or remove one.");
        return;
    }
    const met = new Set(tournament.qualificationPlayoffs.filter(p => p.round !== roundIndex)
        .flatMap(p => p.fixtures.map(f => [f.home, f.away].sort().join('|'))));
    let shuffled, tries = 0;
    do { shuffled = shuffleArray([...playerNames]); }
    while (++tries < 500 && shuffled.some((n, i) => i % 2 === 0 && met.has([n, shuffled[i + 1]].sort().join('|'))));
    const fixtures = [];
    for (let i = 0; i < shuffled.length; i += 2) {
        fixtures.push({
            id: nextFixtureId(),
            home: shuffled[i],
            away: shuffled[i+1],
            homeScore: null,
            awayScore: null,
            played: false,
            cancelled: false,
            events: [],
            report: null,
            predictions: [],
            banter: []
        });
    }
    tournament.qualificationPlayoffs = tournament.qualificationPlayoffs.filter(p => p.round !== roundIndex);
    tournament.qualificationPlayoffs.push({ round: roundIndex, fixtures });
    saveToStorage();
    updateQualificationStandings();
    renderQualificationTable();
    renderPlayoffTabs();
    renderPlayoffFixtures();
    showToast(`Match Day ${roundIndex} created with ${fixtures.length} matches.`);
    addCommandHistory(`Created Match Day ${roundIndex} randomly.`);
}

function updateQualificationStandings() {
    for (let name in teams) {
        const p = teams[name];
        p.mp = 0; p.w = 0; p.d = 0; p.l = 0; p.gf = 0; p.ga = 0; p.gd = 0; p.pts = 0; p.formHistory = [];
        p.qualified = false;
    }
    tournament.qualificationPlayoffs.forEach(playoff => {
        playoff.fixtures.forEach(f => {
            if (f.played && !f.cancelled && teams[f.home] && teams[f.away]) {
                const h = f.home, a = f.away;
                const hs = parseInt(f.homeScore), as = parseInt(f.awayScore);
                teams[h].mp++; teams[a].mp++;
                teams[h].gf += hs; teams[h].ga += as;
                teams[a].gf += as; teams[a].ga += hs;
                if (hs > as) { teams[h].w++; teams[h].pts += 3; teams[a].l++; teams[h].formHistory.push('W'); teams[a].formHistory.push('L'); }
                else if (as > hs) { teams[a].w++; teams[a].pts += 3; teams[h].l++; teams[h].formHistory.push('L'); teams[a].formHistory.push('W'); }
                else { teams[h].d++; teams[h].pts += 1; teams[a].d++; teams[a].pts += 1; teams[h].formHistory.push('D'); teams[a].formHistory.push('D'); }
                if (teams[h].formHistory.length > 10) teams[h].formHistory.shift();
                if (teams[a].formHistory.length > 10) teams[a].formHistory.shift();
            }
        });
    });
    for (let name in teams) {
        const p = teams[name];
        p.pts = Math.max(0, p.pts - (p.deductedPoints || 0));
        p.gd = p.gf - p.ga;
    }
    const sorted = Object.values(teams).filter(t => !t.relegated).sort((a,b) => 
        b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || b.w - a.w
    );
    tournament.qualificationStandings = sorted;
    const totalPlayed = tournament.qualificationPlayoffs.reduce((sum, p) => sum + p.fixtures.filter(f => f.played).length, 0);
    const totalFixtures = tournament.qualificationPlayoffs.reduce((sum, p) => sum + p.fixtures.length, 0);

    if (qualificationComplete()) {
    if (tournament.format === 'groups') {
        sorted.forEach(p => { p.qualified = false; });
        const groupNames = ['A', 'B', 'C', 'D'];
        groupNames.forEach(gName => {
            const group = tournament.qualificationPlayoffs.find(p => p.groupName === gName);
            if (!group) return;
            const groupPlayerNames = new Set();
            group.fixtures.forEach(f => {
                if (f.home) groupPlayerNames.add(f.home);
                if (f.away) groupPlayerNames.add(f.away);
            });
            const groupPlayers = sorted.filter(p => groupPlayerNames.has(p.name));
            groupPlayers.forEach((p, idx) => { if (idx < 4) p.qualified = true; });
        });
    } else {
        sorted.forEach((p, idx) => {
            p.qualified = (idx < TOURNAMENT_CONFIG.qualifiers);
        });
    }
}
}

function renderQualificationTable() {
    const isGroups = tournament.format === 'groups';
    const singleTable = document.getElementById('qualification-single-table');
    const groupContainer = document.getElementById('qualification-group-tables');

    if (isGroups) {
        if (singleTable) singleTable.classList.add('hidden');
        if (groupContainer) {
            groupContainer.classList.remove('hidden');
            renderGroupTables(groupContainer);
        }
        // Update status bar text
        const statusSpan = document.getElementById('qualification-status');
        if (statusSpan && tournament.qualificationConfirmed) {
            statusSpan.innerText = '✅ Top 4 from each group qualified';
            statusSpan.className = 'text-xs font-medium text-emerald-600';
        }
        return;
    }

    // ---------- PLAYOFFS MODE ----------
    if (singleTable) singleTable.classList.remove('hidden');
    if (groupContainer) groupContainer.classList.add('hidden');

    const tbody = document.getElementById('qualification-table-body');
    if (!tbody) return;
    const sorted = tournament.qualificationStandings;
    if (!sorted || sorted.length === 0) {
        tbody.innerHTML = '<tr><td colspan="11" class="text-center py-8 text-gray-400">No qualification data yet.</td></tr>';
        return;
    }

    let html = '';
    sorted.forEach((p, idx) => {
        const pos = idx + 1;
        const isQualified = p.qualified === true;
        const isEliminated = tournament.qualificationConfirmed && !isQualified && idx >= TOURNAMENT_CONFIG.qualifiers;
        const statusClass = isQualified ? 'text-emerald-600 font-bold' : (isEliminated ? 'text-rose-500' : 'text-gray-400');
        const statusText = isQualified ? '✅ Qualified' : (isEliminated ? '❌ Eliminated' : '—');
        const rowClass = isQualified ? 'bg-emerald-50/50' : (isEliminated ? 'bg-rose-50/50' : '');
        html += `<tr class="${rowClass} hover:bg-gray-50 transition cursor-pointer" onclick="showTeamDetails('${p.name}')">
            <td class="py-2 px-2 text-center font-bold text-xs">${pos}</td>
            <td class="py-2 px-2"><span class="font-semibold text-xs">${p.name}</span></td>
            <td class="py-2 px-1 text-center text-xs">${p.mp}</td>
            <td class="py-2 px-1 text-center text-emerald-600 text-xs">${p.w}</td>
            <td class="py-2 px-1 text-center text-xs">${p.d}</td>
            <td class="py-2 px-1 text-center text-rose-500 text-xs">${p.l}</td>
            <td class="py-2 px-1 text-center text-xs">${p.gf}</td>
            <td class="py-2 px-1 text-center text-xs">${p.ga}</td>
            <td class="py-2 px-1 text-center font-mono text-xs ${p.gd >= 0 ? 'text-emerald-600' : 'text-rose-500'}">${p.gd > 0 ? '+' + p.gd : p.gd}</td>
            <td class="py-2 px-2 text-center font-black text-indigo-600 text-xs">${p.pts}</td>
            <td class="py-2 px-2 text-center text-xs ${statusClass}">${statusText}</td>
        </tr>`;
    });
    tbody.innerHTML = html;

    const statusSpan = document.getElementById('qualification-status');
    if (statusSpan) {
        const totalPlayed = tournament.qualificationPlayoffs.reduce((sum, p) => sum + p.fixtures.filter(f => f.played).length, 0);
        const totalFixtures = tournament.qualificationPlayoffs.reduce((sum, p) => sum + p.fixtures.length, 0);
        const completed = qualificationComplete();
        if (completed) {
            statusSpan.innerText = `✅ ${TOURNAMENT_CONFIG.qualifiers} qualified • ${Object.keys(teams).length - TOURNAMENT_CONFIG.qualifiers} eliminated`;
            statusSpan.className = 'text-xs font-medium text-emerald-600';
        } else {
            statusSpan.innerText = `⏳ ${totalPlayed}/${totalFixtures} matches played`;
            statusSpan.className = 'text-xs font-medium text-amber-600';
        }
    }
}

function renderGroupTables(container) {
    const groupNames = ['A', 'B', 'C', 'D'];
    let html = '';

    groupNames.forEach(gName => {
        const group = tournament.qualificationPlayoffs.find(p => p.groupName === gName);
        if (!group) return;

        const playerNames = new Set();
        group.fixtures.forEach(f => {
            if (f.home) playerNames.add(f.home);
            if (f.away) playerNames.add(f.away);
        });

        const groupStandings = tournament.qualificationStandings.filter(p => playerNames.has(p.name));

        let rowsHtml = '';
        groupStandings.forEach((p, idx) => {
            const pos = idx + 1;
            const isQualified = tournament.qualificationConfirmed && pos <= 4;
            const isEliminated = tournament.qualificationConfirmed && pos > 4;
            const rowClass = isQualified ? 'bg-emerald-50/60' : (isEliminated ? 'bg-rose-50/60' : '');
            const statusIcon = isQualified ? '✅' : (isEliminated ? '❌' : '');
            rowsHtml += `<tr class="${rowClass} hover:bg-gray-50 cursor-pointer" onclick="showTeamDetails('${p.name}')">
                <td class="py-1.5 px-2 text-center font-bold text-[10px]">${pos}</td>
                <td class="py-1.5 px-2 text-[11px] font-semibold">${p.name} ${statusIcon}</td>
                <td class="py-1.5 px-1 text-center text-[10px]">${p.mp}</td>
                <td class="py-1.5 px-1 text-center text-emerald-600 text-[10px]">${p.w}</td>
                <td class="py-1.5 px-1 text-center text-[10px]">${p.d}</td>
                <td class="py-1.5 px-1 text-center text-rose-500 text-[10px]">${p.l}</td>
                <td class="py-1.5 px-1 text-center text-[10px]">${p.gf}</td>
                <td class="py-1.5 px-1 text-center text-[10px]">${p.ga}</td>
                <td class="py-1.5 px-2 text-center text-[10px] font-black text-indigo-600">${p.pts}</td>
            </tr>`;
        });

        html += `<div class="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div class="px-3 py-2 bg-gradient-to-r from-indigo-500 to-indigo-600 text-white">
                <h3 class="font-bold text-xs">Group ${gName}</h3>
            </div>
            <table class="w-full text-[10px]">
                <thead class="bg-gray-50 text-gray-500 font-mono uppercase">
                    <tr>
                        <th class="py-1.5 px-2 text-center">#</th>
                        <th class="py-1.5 px-2 text-left">Player</th>
                        <th class="py-1.5 px-1 text-center">P</th>
                        <th class="py-1.5 px-1 text-center">W</th>
                        <th class="py-1.5 px-1 text-center">D</th>
                        <th class="py-1.5 px-1 text-center">L</th>
                        <th class="py-1.5 px-1 text-center">GF</th>
                        <th class="py-1.5 px-1 text-center">GA</th>
                        <th class="py-1.5 px-2 text-center">PTS</th>
                    </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
            </table>
        </div>`;
    });

    container.innerHTML = html;
}

function renderPlayoffTabs() {
    const container = document.getElementById('playoff-tabs');
    if (!container) return;
    const playoffs = tournament.qualificationPlayoffs;
    if (playoffs.length === 0) {
        container.innerHTML = '<span class="text-xs text-gray-400">No match days created yet.</span>';
        return;
    }
    container.innerHTML = '';
    playoffs.forEach((p, idx) => {
        const btn = document.createElement('button');
        const isActive = (currentSelectedRound === p.round);
        btn.className = `px-3 py-1 text-[11px] font-mono rounded-full transition shrink-0 ${isActive ? 'bg-indigo-600 text-white shadow' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`;
        btn.innerText = p.groupName ? `Group ${p.groupName}` : `Match Day ${p.round}`;
        btn.onclick = () => { currentSelectedRound = p.round; renderPlayoffTabs(); renderPlayoffFixtures(); };
        container.appendChild(btn);
    });
}

function renderPlayoffFixtures() {
    const container = document.getElementById('playoff-fixtures-container');
    if (!container) return;
    const playoff = tournament.qualificationPlayoffs.find(p => p.round === currentSelectedRound);
    if (!playoff) {
        container.innerHTML = '<div class="text-center text-gray-400 py-8">No fixtures for this stage.</div>';
        return;
    }

    let html = '';

    // ---------- GROUPS MODE ----------
    if (playoff.groupName) {
        const byRound = {};
        playoff.fixtures.forEach(f => {
            const r = f.round || 1;
            if (!byRound[r]) byRound[r] = [];
            byRound[r].push(f);
        });

        const allPlayers = new Set();
        playoff.fixtures.forEach(f => {
            if (f.home) allPlayers.add(f.home);
            if (f.away) allPlayers.add(f.away);
        });

        Object.keys(byRound).sort((a, b) => a - b).forEach(r => {
            const roundFixtures = byRound[r];
            const playingThisRound = new Set();
            roundFixtures.forEach(f => {
                if (f.home) playingThisRound.add(f.home);
                if (f.away) playingThisRound.add(f.away);
            });
            const resting = [...allPlayers].filter(p => !playingThisRound.has(p));

            html += `<div class="bg-gradient-to-r from-indigo-500 to-purple-500 text-white rounded-lg p-2 mt-3 mb-2">
                <div class="flex justify-between items-center flex-wrap gap-1">
                    <span class="text-xs font-bold">Round ${r}</span>
                    ${resting.length ? `<span class="text-[10px] bg-white/20 px-2 py-0.5 rounded-full">💤 Rest: ${resting.join(', ')}</span>` : ''}
                </div>
            </div>`;

            roundFixtures.forEach(f => {
                html += renderFixtureCard(f);
            });
        });

        container.innerHTML = html;
        return;
    }

    // ---------- PLAYOFFS MODE ----------
    playoff.fixtures.forEach(f => {
        html += renderFixtureCard(f);
    });
    container.innerHTML = html;
}

// Helper — reusable fixture card
function renderFixtureCard(f) {
    const played = f.played;
    const cancelled = f.cancelled;

    if (cancelled) {
        return `<div class="bg-gray-100 p-3 rounded-xl border border-red-200 flex justify-between"><span class="line-through">${f.home}</span><span class="text-red-500 text-xs">CANCELLED</span><span class="line-through">${f.away}</span></div>`;
    }

    if (isAdmin) {
        const homeDisplay = `<span class="font-semibold cursor-pointer hover:text-indigo-600 transition text-sm" >${f.home}</span>`;
        const awayDisplay = `<span class="font-semibold cursor-pointer hover:text-indigo-600 transition text-sm" >${f.away}</span>`;
        return `<div class="bg-gray-50/60 p-3 rounded-xl border border-gray-100 shadow-sm w-full fixture-card" data-fixture-id="${f.id}">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div class="flex-1 flex items-center justify-center gap-2 text-center">${homeDisplay}</div>
                <div class="flex items-center justify-center">
                    <div class="flex items-center gap-1 bg-gray-100 px-2 py-1 rounded-full">
                        <input type="number" id="home-score-${f.id}" value="${played ? f.homeScore : ''}" placeholder="0" class="w-10 text-center bg-transparent font-mono font-bold text-indigo-600 text-sm">
                        <span class="text-gray-400">:</span>
                        <input type="number" id="away-score-${f.id}" value="${played ? f.awayScore : ''}" placeholder="0" class="w-10 text-center bg-transparent font-mono font-bold text-indigo-600 text-sm">
                    </div>
                </div>
                <div class="flex-1 flex items-center justify-center gap-2 text-center">${awayDisplay}</div>
            </div>
            <div class="mt-2 flex justify-center gap-1">
                <button onclick="saveQualificationResult(${f.id})" class="text-[10px] font-bold bg-indigo-50 text-indigo-700 px-2 py-1 rounded-full hover:bg-indigo-100">💾 Save</button>
                <button onclick="showMatchComment(${f.id})" class="text-[10px] font-bold bg-gray-100 text-gray-600 px-2 py-1 rounded-full hover:bg-gray-200">📖</button>
                <button onclick="openBanterModal(${f.id})" class="text-[10px] font-bold bg-purple-50 text-purple-600 px-2 py-1 rounded-full hover:bg-purple-100">🤣</button>
            </div>
        </div>`;
    }

    const predictionBtn = !played ? `<button onclick="openPredictionsModal(${f.id})" class="text-[11px] bg-gray-100 hover:bg-indigo-50 px-3 py-1 rounded-full">🔮 Predictions</button>` : `<div class="bg-gray-100 px-3 py-1 rounded-full font-mono font-bold text-sm">${f.homeScore} - ${f.awayScore}</div>`;
    return `<div class="bg-gray-50/60 p-3 rounded-xl border border-gray-100 shadow-sm w-full fixture-card">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div class="flex-1 text-right ${played && f.homeScore > f.awayScore ? 'text-gray-900 font-bold' : 'text-gray-600'}">${f.home}</div>
            <div class="flex justify-center">${predictionBtn}</div>
            <div class="flex-1 text-left ${played && f.awayScore > f.homeScore ? 'text-gray-900 font-bold' : 'text-gray-600'}">${f.away}</div>
        </div>
        <div class="mt-2 flex justify-center gap-1">
            <button onclick="showMatchComment(${f.id})" class="text-[11px] bg-gray-100 hover:bg-gray-200 px-3 py-1 rounded-full">📖</button>
            <button onclick="openBanterModal(${f.id})" class="text-[11px] bg-purple-50 hover:bg-purple-100 px-3 py-1 rounded-full">🤣</button>
        </div>
    </div>`;
}

function saveQualificationResult(fixtureId) {
    let found = null;
    for (let p of tournament.qualificationPlayoffs) {
        const f = p.fixtures.find(f => String(f.id) === String(fixtureId));
        if (f) { found = f; break; }
    }
    if (!found) {
        console.warn("Fixture not found. ID:", fixtureId);
        showToast("⚠️ Fixture not found");
        return;
    }

    const homeInput = document.getElementById(`home-score-${fixtureId}`);
    const awayInput = document.getElementById(`away-score-${fixtureId}`);
    if (!homeInput || !awayInput) {
        console.warn("Score inputs missing. ID:", fixtureId);
        showToast("⚠️ Score inputs missing");
        return;
    }

    const homeScore = homeInput.value.trim();
    const awayScore = awayInput.value.trim();
    if (homeScore === "" || awayScore === "") { alert("Enter both scores"); return; }

    found.homeScore = parseInt(homeScore, 10);
    found.awayScore = parseInt(awayScore, 10);
    found.played = true;
    found.events = [];
    found.report = `${found.home} ${found.homeScore}-${found.awayScore} ${found.away}`;

    updateQualificationStandings();
    renderQualificationTable();
    renderPlayoffFixtures();
    saveToStorage();
    showToast(`✅ Saved: ${found.home} ${found.homeScore}-${found.awayScore} ${found.away}`);
}

function hasDuplicateFixtureIds() {
    const seen = new Set();
    for (const p of tournament.qualificationPlayoffs) {
        for (const f of p.fixtures) {
            if (seen.has(f.id)) return true;
            seen.add(f.id);
        }
    }
    for (const s in tournament.knockoutStages) {
        for (const t of tournament.knockoutStages[s].ties) {
            for (const l of t.legs) {
                if (seen.has(l.id)) return true;
                seen.add(l.id);
            }
        }
    }
    return false;
}

// ==================== COMMAND PARSER ====================
function normalizeCommandText(cmd) {
    return cmd.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function detectIntent(normalized) {
    if (normalized.includes('create') || normalized.includes('generate') || normalized.includes('make')) return 'CREATE_STAGE';
    if (normalized.includes('qualify') || normalized.includes('top')) return 'QUALIFY';
    if (normalized.includes('show') || normalized.includes('view') || normalized.includes('display')) return 'VIEW';
    if (normalized.includes('reset') || normalized.includes('delete') || normalized.includes('wipe')) return 'RESET';
    if (normalized.includes('release')) return 'RELEASE';
    if (normalized.includes('lock')) return 'LOCK';
    return 'UNKNOWN';
}

function detectStage(normalized) {
    const day = normalized.match(/match ?day ?([1-4])/);
    if (day) return { stage: `PLAYOFF_${day[1]}`, type: 'qualification' };
    if (normalized.includes('playoff 1') || normalized.includes('playoff1') || normalized.includes('qualification 1')) return { stage: 'PLAYOFF_1', type: 'qualification' };
    if (normalized.includes('playoff 2') || normalized.includes('playoff2') || normalized.includes('qualification 2')) return { stage: 'PLAYOFF_2', type: 'qualification' };
    if (normalized.includes('playoff 3') || normalized.includes('playoff3') || normalized.includes('qualification 3')) return { stage: 'PLAYOFF_3', type: 'qualification' };
    if (normalized.includes('playoff 4') || normalized.includes('playoff4') || normalized.includes('qualification 4')) return { stage: 'PLAYOFF_4', type: 'qualification' };
    if (normalized.includes('third place') || normalized.includes('3rd place') || normalized.includes('bronze')) return { stage: 'THIRD_PLACE', type: 'knockout' };  // ← ADD
    if (normalized.includes('round of 16') || normalized.includes('r16') || normalized.includes('ro16') || normalized.includes('last 16')) return { stage: 'ROUND_OF_16', type: 'knockout' };
    if (normalized.includes('quarter final') || normalized.includes('quarter-final') || normalized.includes('quarterfinals') || normalized.includes('qf')) return { stage: 'QUARTER_FINAL', type: 'knockout' };
    if (normalized.includes('semi final') || normalized.includes('semi-final') || normalized.includes('semifinals') || normalized.includes('sf')) return { stage: 'SEMI_FINAL', type: 'knockout' };
    if (normalized.includes('final') || normalized.includes('championship')) return { stage: 'FINAL', type: 'knockout' };
    return null;
}

function detectDrawType(normalized) {
    if (normalized.includes('random')) return 'RANDOM';
    if (normalized.includes('fixed') || normalized.includes('seeded')) return 'FIXED';
    return 'RANDOM';
}

function detectLegs(normalized) {
    if (normalized.includes('one leg') || normalized.includes('single leg') || normalized.includes('1 leg')) return 1;
    if (normalized.includes('two legs') || normalized.includes('2 legs') || normalized.includes('two leg')) return 2;
    return null;
}

function getSource(stageObj) {
    if (stageObj.type === 'qualification') return 'ALL_PLAYERS';
    if (stageObj.stage === 'ROUND_OF_16') return 'QUALIFIED_TOP_16';
    if (stageObj.stage === 'THIRD_PLACE') return 'SEMI_FINAL_LOSERS';   // ← ADD
    return 'PREVIOUS_STAGE_WINNERS';
}

function parseAdminCommand(command) {
    const normalized = normalizeCommandText(command);
    const intent = detectIntent(normalized);
    if (intent === 'UNKNOWN') return null;
    if (intent === 'QUALIFY') {
        return { intent: 'QUALIFY', stage: 'QUALIFICATION', source: 'ALL_PLAYERS' };
    }
    const stageObj = detectStage(normalized);
    if (!stageObj) return null;
    const drawType = detectDrawType(normalized);
    let legs = detectLegs(normalized);
    if (legs === null) {
        legs = (stageObj.stage === 'FINAL') ? 1 : 2;
    }
    const source = getSource(stageObj);
    return {
        intent: intent,
        stage: stageObj.stage,
        stageType: stageObj.type,
        source: source,
        drawType: drawType,
        legs: legs
    };
}

function previewCommand(parsed) {
    if (!parsed) return null;
    const stageLabel = getStageLabel(parsed.stage);
    let sourceLabel = '';
    if (parsed.source === 'ALL_PLAYERS') sourceLabel = 'All players';
    else if (parsed.source === 'QUALIFIED_TOP_16') sourceLabel = 'Top 16 qualified players';
    else if (parsed.source === 'PREVIOUS_STAGE_WINNERS') sourceLabel = 'Winners of previous stage';
    const legsLabel = parsed.legs === 2 ? 'Two legs' : 'One leg';
    let ties = 0, matches = 0;
    if (parsed.stageType === 'knockout') {
        const totalPlayers = (parsed.stage === 'ROUND_OF_16') ? 16 : (parsed.stage === 'QUARTER_FINAL') ? 8 : (parsed.stage === 'SEMI_FINAL') ? 4 : 2;
        ties = totalPlayers / 2;
        matches = ties * parsed.legs;
    }
    return {
        action: 'Create knockout stage',
        stage: stageLabel,
        source: sourceLabel,
        draw: parsed.drawType === 'RANDOM' ? 'Random draw' : 'Fixed draw',
        format: legsLabel,
        ties: ties,
        matches: matches
    };
}

function executeAdminCommandFromInput() {
    if (!isAdmin) { showToast("Admin access required"); return; }
    const input = document.getElementById('command-input');
    const command = input.value.trim();
    if (!command) { showToast("Enter a command"); return; }
    const parsed = parseAdminCommand(command);
    if (!parsed) { showToast("Command not understood. Try: 'Create Round of 16 randomly. Two legs.'"); return; }
    const preview = previewCommand(parsed);
    const previewDiv = document.getElementById('command-preview');
    if (preview && parsed.intent !== 'QUALIFY') {
        previewDiv.classList.remove('hidden');
        previewDiv.innerHTML = `
            <p class="font-bold text-indigo-700">COMMAND UNDERSTOOD</p>
            <div class="grid grid-cols-2 gap-1 text-xs">
                <span class="text-gray-500">Action:</span><span>${preview.action}</span>
                <span class="text-gray-500">Stage:</span><span>${preview.stage}</span>
                <span class="text-gray-500">Source:</span><span>${preview.source}</span>
                <span class="text-gray-500">Draw:</span><span>${preview.draw}</span>
                <span class="text-gray-500">Format:</span><span>${preview.format}</span>
                <span class="text-gray-500">Ties:</span><span>${preview.ties}</span>
                <span class="text-gray-500">Matches:</span><span>${preview.matches}</span>
            </div>
            <div class="flex gap-3 mt-3">
                <button onclick="confirmCommand('${command}')" class="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-1.5 rounded-lg text-sm font-bold">✅ Generate</button>
                <button onclick="document.getElementById('command-preview').classList.add('hidden')" class="bg-gray-200 hover:bg-gray-300 px-4 py-1.5 rounded-lg text-sm">Cancel</button>
            </div>
        `;
    } else {
        executeParsedCommand(parsed, command);
    }
}

function confirmCommand(command) {
    document.getElementById('command-preview').classList.add('hidden');
    const parsed = parseAdminCommand(command);
    if (!parsed) return;
    executeParsedCommand(parsed, command);
}

function executeParsedCommand(parsed, originalCommand) {
    if (parsed.intent === 'QUALIFY') {
    updateQualificationStandings();
    if (!qualificationComplete()) { showToast('Finish all qualification matches first'); return; }
    if (tournament.format === 'groups') {
        updateQualificationStandings();
        updateGroupQualifiers();
        addCommandHistory(originalCommand);
        return;
    }
    updateQualificationStandings();
    const sorted = tournament.qualificationStandings;
    sorted.forEach((p, idx) => { p.qualified = (idx < TOURNAMENT_CONFIG.qualifiers); });
    tournament.qualificationConfirmed = true;
    saveToStorage();
    renderQualificationTable();
    showToast(`Top ${TOURNAMENT_CONFIG.qualifiers} qualified.`);
    addCommandHistory(originalCommand);
    return;
}
    if (parsed.stageType === 'qualification') {
    const roundMap = { 'PLAYOFF_1': 1, 'PLAYOFF_2': 2, 'PLAYOFF_3': 3, 'PLAYOFF_4': 4 };
    const round = roundMap[parsed.stage];
    if (!round) { showToast("Unknown playoff round."); return; }
    generateQualificationPlayoff(round);
    addCommandHistory(originalCommand);
    return;
}
    if (parsed.stageType === 'knockout') {
        createKnockoutStage(parsed.stage, parsed.source, parsed.drawType, parsed.legs);
        addCommandHistory(originalCommand);
    }
}

function addCommandHistory(text) {
    const entry = { text, timestamp: Date.now() };
    tournament.commandHistory.push(entry);
    if (tournament.commandHistory.length > 50) tournament.commandHistory.shift();
    saveToStorage();
    renderCommandHistory();
}

function renderCommandHistory() {
    const container = document.getElementById('command-history-list');
    if (!container) return;
    const history = tournament.commandHistory;
    if (history.length === 0) {
        container.innerHTML = '<div class="text-gray-400 text-xs">No commands yet.</div>';
        return;
    }
    container.innerHTML = history.slice().reverse().map(entry => 
        `<div class="flex justify-between border-b border-gray-100 py-1"><span class="text-gray-700">${escapeHtml(entry.text)}</span><span class="text-gray-400 text-[10px]">${new Date(entry.timestamp).toLocaleString()}</span></div>`
    ).join('');
}

function toggleCommandHistory() {
    const list = document.getElementById('command-history-list');
    if (list) list.classList.toggle('hidden');
}

function quickCommand(text) {
    document.getElementById('command-input').value = text;
    executeAdminCommandFromInput();
}

// ==================== KNOCKOUT STAGE ENGINE ====================
function createKnockoutStage(stageId, source, drawType, legs, force = false) {
    if (!isAdmin) return;

    // Confirm overwrite if ties already exist
    if (tournament.knockoutStages[stageId].ties.length > 0 && !force) {
        if (!confirm(`${getStageLabel(stageId)} already exists. Overwrite?`)) return;
    }

    let eligible = [];

    // ---------- SOURCE: TOP 16 QUALIFIED ----------
    if (source === 'QUALIFIED_TOP_16') {
    // Groups mode → derive top 4 per group directly from standings
    if (tournament.format === 'groups') {
        const groupNames = ['A', 'B', 'C', 'D'];
        eligible = [];
        groupNames.forEach(gName => {
            const group = tournament.qualificationPlayoffs.find(p => p.groupName === gName);
            if (!group) return;
            const groupPlayerNames = new Set();
            group.fixtures.forEach(f => {
                if (f.home) groupPlayerNames.add(f.home);
                if (f.away) groupPlayerNames.add(f.away);
            });
            const groupPlayers = tournament.qualificationStandings
                .filter(p => groupPlayerNames.has(p.name))
                .slice(0, 4);
            groupPlayers.forEach(p => eligible.push(p.name));
        });
    } else {
        // Playoffs mode → top 16 in standings
        eligible = tournament.qualificationStandings
            .filter(p => p.qualified)
            .map(p => p.name);
    }

    if (eligible.length !== TOURNAMENT_CONFIG.qualifiers) {
        showToast(`Need exactly ${TOURNAMENT_CONFIG.qualifiers} qualified players. Found ${eligible.length}.`);
        return;
    }
}

    // ---------- SOURCE: PREVIOUS STAGE WINNERS ----------
    else if (source === 'PREVIOUS_STAGE_WINNERS') {
        const prevStageMap = {
            'ROUND_OF_16': null,          // comes from QUALIFIED_TOP_16 instead
            'QUARTER_FINAL': 'ROUND_OF_16',
            'SEMI_FINAL': 'QUARTER_FINAL',
            'FINAL': 'SEMI_FINAL',
            'THIRD_PLACE': 'SEMI_FINAL'   // (handled by SEMI_FINAL_LOSERS, but fallback here too)
        };
        const prevStage = prevStageMap[stageId];
        if (!prevStage) {
            showToast("No previous stage defined for this stage.");
            return;
        }
        const prevTies = tournament.knockoutStages[prevStage].ties;
        if (prevTies.length === 0) {
            showToast(`No ties found in ${getStageLabel(prevStage)}.`);
            return;
        }
        const allHaveWinners = prevTies.every(t => t.winner);
        if (!allHaveWinners) {
            showToast(`Not all ties in ${getStageLabel(prevStage)} have a winner. Complete all ties first.`);
            return;
        }
        eligible = prevTies.map(t => t.winner);
    }

    // ---------- SOURCE: SEMI-FINAL LOSERS (for Third Place) ----------
    else if (source === 'SEMI_FINAL_LOSERS') {
        const semiTies = tournament.knockoutStages['SEMI_FINAL'].ties;
        if (semiTies.length !== 2) {
            showToast("Semi-finals incomplete – cannot create third place match.");
            return;
        }
        const allHaveWinners = semiTies.every(t => t.winner);
        if (!allHaveWinners) {
            showToast("Not all semi-final ties have a winner yet.");
            return;
        }
        eligible = getStageLosers('SEMI_FINAL');
        if (eligible.length !== 2) {
            showToast("Could not determine both semi-final losers.");
            return;
        }
    }

    // ---------- UNKNOWN SOURCE ----------
    else {
        showToast("Unknown source for stage.");
        return;
    }

    // Odd-number check
    if (eligible.length % 2 !== 0) {
        showToast("Odd number of players – cannot create ties.");
        return;
    }

    // Shuffle if requested
    let tiePlayers = [...eligible];
    if (drawType === 'RANDOM') shuffleArray(tiePlayers);

    // ---------- BUILD TIES ----------
    const ties = [];
    for (let i = 0; i < tiePlayers.length; i += 2) {
        const home = tiePlayers[i];
        const away = tiePlayers[i + 1];
        const tieId = `${stageId}_tie_${i / 2 + 1}`;

        const tie = {
            tieId: tieId,
            stage: stageId,
            home: home,
            away: away,
            legs: [],
            winner: null,
            status: 'PENDING'
        };

        for (let leg = 1; leg <= legs; leg++) {
            const isHomeLeg = (leg === 1);
            const legHome = isHomeLeg ? home : away;
            const legAway = isHomeLeg ? away : home;

            const match = {
                id: nextFixtureId(),
                tieId: tieId,
                leg: leg,
                home: legHome,
                away: legAway,
                homeScore: null,
                awayScore: null,
                played: false,
                cancelled: false,
                events: [],
                report: null,
                predictions: [],
                banter: []
            };
            tie.legs.push(match);
        }

        ties.push(tie);
    }

    // ---------- SAVE & RENDER ----------
    tournament.knockoutStages[stageId].ties = ties;
    tournament.knockoutStages[stageId].status = 'DRAW_CREATED';
    tournament.currentStage = stageId;
    saveToStorage();
    renderKnockoutBracket();
    updateTournamentStatusBar();
    showToast(`${getStageLabel(stageId)} created with ${ties.length} ties.`);
}

function calculateAggregate(tie) {
    const legs = tie.legs;
    if (legs.length < 2) return null;
    const leg1 = legs[0];
    const leg2 = legs[1];
    if (!leg1.played || !leg2.played) return null;
    const aggHome = leg1.homeScore + leg2.awayScore;
    const aggAway = leg1.awayScore + leg2.homeScore;
    return { home: aggHome, away: aggAway };
}

function updateTournamentStatusBar() {
    const stageDisplay = document.getElementById('current-stage-display');
    const statusDisplay = document.getElementById('stage-status-display');
    const progressBar = document.getElementById('tournament-progress-bar');
    const progressText = document.getElementById('tournament-progress');

    // --- Update stage & status ---
    if (stageDisplay) {
        const current = tournament.currentStage;
        if (current && tournament.knockoutStages && tournament.knockoutStages[current]) {
            stageDisplay.innerText = getStageLabel(current);
            const status = tournament.knockoutStages[current].status || 'UNKNOWN';
            if (statusDisplay) {
                statusDisplay.innerText = status;
                statusDisplay.className = 'text-xs font-mono bg-gray-100 px-3 py-1 rounded-full';
                if (status === 'COMPLETED') statusDisplay.classList.add('text-emerald-600');
                else if (status === 'DRAW_CREATED') statusDisplay.classList.add('text-indigo-600');
                else if (status === 'IN_PROGRESS') statusDisplay.classList.add('text-amber-600');
                else statusDisplay.classList.add('text-gray-500');
            }
        } else {
            stageDisplay.innerText = '—';
            if (statusDisplay) statusDisplay.innerText = '—';
        }
    }

    // --- Update progress bar ---
    let totalTies = 0, completedTies = 0;
    if (tournament.knockoutStages) {
        for (let stage in tournament.knockoutStages) {
            const stageObj = tournament.knockoutStages[stage];
            if (stageObj && Array.isArray(stageObj.ties)) {
                const ties = stageObj.ties;
                totalTies += ties.length;
                ties.forEach(t => {
                    if (t.status === 'COMPLETED' || t.status === 'ADVANCED') completedTies++;
                });
            }
        }
    }

    if (progressBar && progressText) {
        if (totalTies > 0) {
            const pct = Math.round((completedTies / totalTies) * 100);
            progressBar.style.width = pct + '%';
            progressText.innerText = `${pct}% complete`;
        } else {
            progressBar.style.width = '0%';
            progressText.innerText = '0% complete';
        }
    }

    // --- Champion display (removed from HTML) – just skip if elements missing ---
    // No longer needed – champion is shown on bracket overlay.
    // If you still have the champion-display section, these lines will work.
    const championDisplay = document.getElementById('champion-display');
    if (championDisplay) {
        if (tournament.champion) {
            championDisplay.classList.remove('hidden');
            const nameEl = document.getElementById('champion-name');
            const dateEl = document.getElementById('champion-date');
            if (nameEl) nameEl.innerText = tournament.champion;
            if (dateEl) dateEl.innerText = tournament.championDate ? new Date(tournament.championDate).toLocaleDateString() : '';
        } else {
            championDisplay.classList.add('hidden');
        }
    }
}

function getStageLabel(stageId) {
    const map = {
        'ROUND_OF_16': 'Round of 16',
        'QUARTER_FINAL': 'Quarter-finals',
        'SEMI_FINAL': 'Semi-finals',
        'THIRD_PLACE': ' Third Place',
        'FINAL': 'Final'
    };
    return map[stageId] || stageId;
}

function simulateTournament() {
    if (!isAdmin) {
        showToast("Admin only.");
        return;
    }
    if (!confirm("Simulate fills unplayed matches with fake scores and redraws knockouts. Continue?")) return;
    const playerNames = Object.keys(teams).filter(name => !teams[name].relegated);
    if (playerNames.length === 0) {
        showToast("No players. Launch tournament first.");
        return;
    }

    // ========== STEP 1: Qualification (playoffs OR groups) ==========
    if (tournament.format === 'groups') {
        if (tournament.qualificationPlayoffs.length === 0) {
            generateGroupStage();
        }
    } else {
        for (let r = 1; r <= TOURNAMENT_CONFIG.qualificationRounds; r++) {
            if (!tournament.qualificationPlayoffs.some(p => p.round === r)) {
                generateQualificationPlayoff(r);
            }
        }
    }

    // Fill random scores for all qualification fixtures
    tournament.qualificationPlayoffs.forEach(playoff => {
        playoff.fixtures.forEach(f => {
            if (!f.played) {
                f.homeScore = Math.floor(Math.random() * 5);
                f.awayScore = Math.floor(Math.random() * 5);
                f.played = true;
                f.report = `${f.home} ${f.homeScore}-${f.awayScore} ${f.away}`;
                f.events = [];
            }
        });
    });
    saveToStorage();
    updateQualificationStandings();
    renderQualificationTable();
    renderPlayoffFixtures();

    // ========== STEP 2: Qualify top 16 ==========
    if (tournament.format === 'groups') {
        updateQualificationStandings();
        updateGroupQualifiers();
    } else {
        const sorted = tournament.qualificationStandings;
        sorted.forEach((p, idx) => {
            p.qualified = (idx < TOURNAMENT_CONFIG.qualifiers);
        });
        tournament.qualificationConfirmed = true;
        saveToStorage();
        renderQualificationTable();
    }

    // ========== STEP 3: Knockout stages (R16, QF, SF) ==========
    const knockoutSequence = ['ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL'];
    let previousStage = null;

    for (let stage of knockoutSequence) {
        let source = 'QUALIFIED_TOP_16';
        if (previousStage) source = 'PREVIOUS_STAGE_WINNERS';

        createKnockoutStage(stage, source, 'RANDOM', 2, true);

        const stageObj = tournament.knockoutStages[stage];
        stageObj.ties.forEach(tie => {
            tie.legs.forEach(leg => {
                if (!leg.played) {
                    leg.homeScore = Math.floor(Math.random() * 4);
                    leg.awayScore = Math.floor(Math.random() * 4);
                    leg.played = true;
                    leg.report = `${leg.home} ${leg.homeScore}-${leg.awayScore} ${leg.away}`;
                    leg.events = [];
                }
            });
            const agg = calculateAggregate(tie);
            if (agg) {
                if (agg.home > agg.away) tie.winner = tie.home;
                else if (agg.away > agg.home) tie.winner = tie.away;
                else tie.winner = Math.random() < 0.5 ? tie.home : tie.away;
                tie.status = 'COMPLETED';
            }
        });
        stageObj.status = 'COMPLETED';
        saveToStorage();
        renderKnockoutBracket();
        updateTournamentStatusBar();
        previousStage = stage;
    }

    // ========== STEP 4: Third Place Match (SF losers, single leg) ==========
    const semiTies = tournament.knockoutStages['SEMI_FINAL'].ties;
    if (semiTies.length === 2 && semiTies.every(t => t.winner)) {
        const losers = semiTies.map(t => t.winner === t.home ? t.away : t.home);
        const thirdTie = {
            tieId: 'THIRD_PLACE_tie_1',
            stage: 'THIRD_PLACE',
            home: losers[0],
            away: losers[1],
            legs: [{
                id: Date.now() + 2000,
                tieId: 'THIRD_PLACE_tie_1',
                leg: 1,
                home: losers[0],
                away: losers[1],
                homeScore: null,
                awayScore: null,
                played: false,
                cancelled: false,
                events: [], report: null, predictions: [], banter: []
            }],
            winner: null,
            status: 'PENDING'
        };
        const leg = thirdTie.legs[0];
        leg.homeScore = Math.floor(Math.random() * 4);
        leg.awayScore = Math.floor(Math.random() * 4);
        leg.played = true;
        leg.report = `${leg.home} ${leg.homeScore}-${leg.awayScore} ${leg.away}`;
        if (leg.homeScore > leg.awayScore) thirdTie.winner = thirdTie.home;
        else if (leg.awayScore > leg.homeScore) thirdTie.winner = thirdTie.away;
        else thirdTie.winner = Math.random() < 0.5 ? thirdTie.home : thirdTie.away;
        thirdTie.status = 'COMPLETED';

        tournament.knockoutStages['THIRD_PLACE'].ties = [thirdTie];
        tournament.knockoutStages['THIRD_PLACE'].status = 'COMPLETED';
        saveToStorage();
        renderKnockoutBracket();
    }

    // ========== STEP 5: Final (SF winners, single leg) ==========
    if (semiTies.length === 2 && semiTies.every(t => t.winner)) {
        const finalists = semiTies.map(t => t.winner);
        const finalTie = {
            tieId: 'FINAL_tie_1',
            stage: 'FINAL',
            home: finalists[0],
            away: finalists[1],
            legs: [{
                id: Date.now() + 3000,
                tieId: 'FINAL_tie_1',
                leg: 1,
                home: finalists[0],
                away: finalists[1],
                homeScore: null,
                awayScore: null,
                played: false,
                cancelled: false,
                events: [], report: null, predictions: [], banter: []
            }],
            winner: null,
            status: 'PENDING'
        };
        const leg = finalTie.legs[0];
        leg.homeScore = Math.floor(Math.random() * 4);
        leg.awayScore = Math.floor(Math.random() * 4);
        leg.played = true;
        leg.report = `${leg.home} ${leg.homeScore}-${leg.awayScore} ${leg.away}`;
        if (leg.homeScore > leg.awayScore) finalTie.winner = finalTie.home;
        else if (leg.awayScore > leg.homeScore) finalTie.winner = finalTie.away;
        else finalTie.winner = Math.random() < 0.5 ? finalTie.home : finalTie.away;
        finalTie.status = 'COMPLETED';

        tournament.knockoutStages['FINAL'].ties = [finalTie];
        tournament.knockoutStages['FINAL'].status = 'COMPLETED';
        tournament.champion = finalTie.winner;
        tournament.championDate = Date.now();
        tournament.currentStage = 'FINAL';
        saveToStorage();
    }

    // ========== STEP 6: Render & celebrate ==========
    renderKnockoutBracket();
    updateTournamentStatusBar();
    updateFormatChip();

    if (tournament.champion) {
        showToast(`🏆 ${tournament.champion} is the CHAMPION!`);
        if (typeof confetti === 'function') {
            confetti({ particleCount: 300, spread: 100, origin: { y: 0.6 } });
        }
        setTimeout(() => {
            if (typeof openCelebrationModal === 'function') {
                openCelebrationModal();
            }
        }, 1400);
    } else {
        showToast("Simulation complete! Check the bracket.");
    }
}








// ==================== FIXTURE GENERATION ====================


// ==================== DIRECT FIXTURE EDITOR ====================










// ==================== INTEGRITY VALIDATION ====================


// ==================== CHAT ====================
function initChatListener() {
    chatMessagesRef = getChatRef();
    chatMessagesRef.off();
    chatMessagesRef.on('child_added', (snapshot) => { appendChatMessage(snapshot.val()); });
    initTypingListener();
    initPollListener();
}

function openChatModal() {
    const modal = document.getElementById('chat-modal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        modal.style.display = 'flex';
        const savedName = localStorage.getItem('chatNickname');
        if (savedName) document.getElementById('chat-nickname').value = savedName;
        const container = document.getElementById('chat-messages-container');
        if (container) container.scrollTop = container.scrollHeight;
        isChatModalOpen = true;
        lastReadTimestamp = Date.now();
        localStorage.setItem('chatLastRead', lastReadTimestamp);
        unreadMessagesCount = 0;
        updateUnreadBadge();
        const pollBtn = document.getElementById('create-poll-btn');
        if (pollBtn) { if (isAdmin) pollBtn.classList.remove('hidden'); else pollBtn.classList.add('hidden'); }
    }
}

function closeChatModal() {
    const modal = document.getElementById('chat-modal');
    if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
        modal.style.display = '';
    }
    isChatModalOpen = false;
}

function updateUnreadBadge() {
    const badge = document.getElementById('chat-unread-badge');
    if (badge) {
        if (unreadMessagesCount > 0) {
            badge.classList.remove('hidden');
            badge.innerText = unreadMessagesCount > 99 ? '99+' : unreadMessagesCount;
        } else { badge.classList.add('hidden'); }
    }
}

function sendTypingStatus() {
    if (!userRole) return;
    if (!isTyping) {
        isTyping = true;
        getTypingRef().set({ user: userRole === 'admin' ? 'Admin' : (localStorage.getItem('chatNickname') || 'Fan'), timestamp: Date.now() });
    }
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => { isTyping = false; getTypingRef().remove(); }, 1500);
}

function initTypingListener() {
    getTypingRef().on('value', (snapshot) => {
        const data = snapshot.val();
        const typingDiv = document.getElementById('chat-typing-indicator');
        if (data && data.user) { typingDiv.innerText = `${data.user} is typing...`; typingDiv.classList.remove('hidden'); }
        else { typingDiv.classList.add('hidden'); }
    });
}

function appendChatMessage(msg) {
    const container = document.getElementById('chat-messages-container');
    if (!container) return;
    if (container.children.length === 1 && container.children[0].innerText.includes('Loading')) container.innerHTML = '';
    if (msg.isPoll && msg.pollId) { renderPollMessage(msg.pollId); return; }
    const date = new Date(msg.timestamp).toLocaleString();
    const currentUserId = getCurrentUserId();
    const isCurrentUser = (msg.userId === currentUserId);
    const bubbleClass = isCurrentUser ? 'sent' : 'received';
    let formattedText = escapeHtml(msg.text);
    formattedText = formattedText.replace(/@(\w+)/g, '<span class="text-blue-600 font-semibold">@$1</span>');
    const canDelete = (isAdmin || isCurrentUser);
    const deleteBtn = canDelete ? `<button onclick="deleteChatMessage('${msg.messageId}', '${msg.userId}')" class="chat-delete-btn" title="Delete">🗑️</button>` : '';
    const messageDiv = document.createElement('div');
    messageDiv.className = `chat-message ${bubbleClass}`;
    messageDiv.innerHTML = `<div class="bubble">${deleteBtn}<p>${formattedText}</p><div class="message-meta"><span class="message-author">${escapeHtml(msg.nickname)}</span><span class="message-time">${date}</span></div></div>`;
    container.appendChild(messageDiv);
    container.scrollTop = container.scrollHeight;
    if (!isChatModalOpen && !isCurrentUser && msg.timestamp > lastReadTimestamp) { unreadMessagesCount++; updateUnreadBadge(); }
}

function sendChatMessage() {
    const nicknameInput = document.getElementById('chat-nickname');
    let nickname = nicknameInput.value.trim();
    if (nickname === "") { alert("Please enter your name"); return; }
    const text = document.getElementById('chat-input').value.trim();
    if (text === "") return;
    localStorage.setItem('chatNickname', nickname);
    const userId = getCurrentUserId();
    const message = { nickname: nickname.slice(0,20), text: text.slice(0,200), timestamp: Date.now(), userId: userId, messageId: Date.now() + '_' + Math.random().toString(36).substr(2, 6) };
    if (chatMessagesRef) { chatMessagesRef.push(message); document.getElementById('chat-input').value = ''; hideMentionDropdown(); }
    else { showToast("Chat not ready"); }
}

function deleteChatMessage(messageId, messageUserId) {
    const currentUserId = getCurrentUserId();
    if (!isAdmin && currentUserId !== messageUserId) { showToast("You can only delete your own messages"); return; }
    chatMessagesRef.orderByChild('messageId').equalTo(messageId).once('value', snapshot => { snapshot.forEach(child => { child.ref.remove(); showToast("Message deleted"); }); });
}

function onChatInput() {
    const input = document.getElementById('chat-input');
    const value = input.value;
    const cursorPos = input.selectionStart;
    const textBeforeCursor = value.slice(0, cursorPos);
    const lastAtIndex = textBeforeCursor.lastIndexOf('@');
    if (lastAtIndex !== -1 && (lastAtIndex === 0 || value[lastAtIndex-1] === ' ')) {
        currentMentionText = textBeforeCursor.slice(lastAtIndex + 1);
        showMentionSuggestions(currentMentionText);
    } else { hideMentionDropdown(); }
    sendTypingStatus();
}

function showMentionSuggestions(query) {
    const nicknames = new Set();
    document.querySelectorAll('#chat-messages-container .message-author').forEach(el => nicknames.add(el.innerText));
    nicknames.add(localStorage.getItem('chatNickname'));
    const filtered = Array.from(nicknames).filter(n => n && n.toLowerCase().includes(query.toLowerCase()));
    const dropdown = document.getElementById('mention-dropdown');
    if (filtered.length === 0) { dropdown.classList.add('hidden'); return; }
    dropdown.innerHTML = filtered.map(n => `<div class="mention-item px-3 py-2 hover:bg-gray-100 cursor-pointer text-sm" data-name="${escapeHtml(n)}">@${escapeHtml(n)}</div>`).join('');
    dropdown.classList.remove('hidden');
    const input = document.getElementById('chat-input');
    const rect = input.getBoundingClientRect();
    dropdown.style.bottom = `${window.innerHeight - rect.top + 5}px`;
    dropdown.style.left = `${rect.left}px`;
    document.querySelectorAll('.mention-item').forEach(item => { item.onclick = () => { insertMention(item.dataset.name); }; });
}

function insertMention(name) {
    const input = document.getElementById('chat-input');
    const value = input.value;
    const cursorPos = input.selectionStart;
    const lastAtIndex = value.lastIndexOf('@', cursorPos-1);
    if (lastAtIndex !== -1) {
        const newValue = value.slice(0, lastAtIndex) + `@${name} ` + value.slice(cursorPos);
        input.value = newValue;
        input.focus();
        input.selectionStart = input.selectionEnd = lastAtIndex + name.length + 2;
    }
    hideMentionDropdown();
}

function hideMentionDropdown() { document.getElementById('mention-dropdown').classList.add('hidden'); }

// ==================== POLLS ====================
function initPollListener() { getPollsRef().on('child_changed', (snapshot) => { const poll = snapshot.val(); if (poll) updatePollUI(poll.id); }); }
function openPollModal() { if (!isAdmin) return; document.getElementById('poll-modal').classList.remove('hidden'); document.getElementById('poll-modal').classList.add('flex'); }
function closePollModal() { document.getElementById('poll-modal').classList.add('hidden'); document.getElementById('poll-modal').classList.remove('flex'); }
function addPollOption() { const container = document.getElementById('poll-options-container'); const div = document.createElement('div'); div.className = 'flex gap-2 mb-2'; div.innerHTML = `<input type="text" placeholder="Option" class="poll-option flex-1 bg-gray-50 border rounded-lg p-2"><button onclick="removePollOption(this)" class="text-red-500">✖</button>`; container.appendChild(div); }
function removePollOption(btn) { btn.parentElement.remove(); }
function createPoll() {
    const question = document.getElementById('poll-question').value.trim();
    if (!question) { alert("Enter a question"); return; }
    const options = Array.from(document.querySelectorAll('.poll-option')).map(inp => inp.value.trim()).filter(v => v);
    if (options.length < 2) { alert("At least 2 options"); return; }
    const pollId = Date.now();
    const poll = { id: pollId, question: question, options: options.map(opt => ({ text: opt, votes: 0 })), totalVotes: 0, voters: {}, createdAt: Date.now() };
    getPollsRef().child(`${pollId}`).set(poll);
    const msg = { nickname: "System", text: `📊 New poll: ${question}`, timestamp: Date.now(), userId: `poll_${pollId}`, isPoll: true, pollId: pollId };
    getChatRef().push(msg);
    closePollModal();
    document.getElementById('poll-question').value = '';
    document.getElementById('poll-options-container').innerHTML = `<div class="flex gap-2 mb-2"><input type="text" placeholder="Option 1" class="poll-option flex-1 bg-gray-50 border rounded-lg p-2"><button onclick="removePollOption(this)" class="text-red-500">✖</button></div><div class="flex gap-2 mb-2"><input type="text" placeholder="Option 2" class="poll-option flex-1 bg-gray-50 border rounded-lg p-2"><button onclick="removePollOption(this)" class="text-red-500">✖</button></div>`;
}
function votePoll(pollId, optionIndex) {
    const nickname = localStorage.getItem('chatNickname') || 'Fan';
    const pollRef = getPollsRef().child(`${pollId}`);
    pollRef.child(`voters/${nickname}`).once('value', snap => {
        if (snap.exists()) { showToast("You already voted"); return; }
        pollRef.child(`options/${optionIndex}/votes`).transaction(votes => (votes || 0) + 1);
        pollRef.child('totalVotes').transaction(total => (total || 0) + 1);
        pollRef.child(`voters/${nickname}`).set(true);
        showToast("Vote cast!");
    });
}
function renderPollMessage(pollId) {
    getPollsRef().child(`${pollId}`).once('value', (snapshot) => {
        const poll = snapshot.val();
        if (!poll) return;
        const container = document.getElementById('chat-messages-container');
        const pollDiv = document.createElement('div');
        pollDiv.className = 'poll-card bg-white rounded-lg p-3 shadow my-2 border relative';
        pollDiv.id = `poll-${poll.id}`;
        const deleteBtn = isAdmin ? `<button onclick="deletePoll('${poll.id}')" class="absolute top-2 right-2 text-red-500 hover:text-red-700 text-xs bg-white rounded-full p-1 shadow">🗑️</button>` : '';
        pollDiv.innerHTML = `${deleteBtn}<p class="font-bold">📊 ${escapeHtml(poll.question)}</p><div class="space-y-2 mt-2" id="poll-options-${poll.id}"></div><div class="text-xs text-gray-500 mt-2">${poll.totalVotes || 0} vote(s)</div>`;
        container.appendChild(pollDiv);
        updatePollUI(poll.id);
    });
}
function updatePollUI(pollId) {
    getPollsRef().child(`${pollId}`).once('value', (snapshot) => {
        const poll = snapshot.val();
        if (!poll) return;
        const optionsContainer = document.getElementById(`poll-options-${pollId}`);
        if (!optionsContainer) return;
        optionsContainer.innerHTML = '';
        const total = poll.totalVotes || 1;
        poll.options.forEach((opt, idx) => {
            const percent = ((opt.votes || 0) / total) * 100;
            optionsContainer.innerHTML += `<div class="flex items-center justify-between gap-2 text-sm"><span class="flex-1">${escapeHtml(opt.text)}</span><span class="w-16 text-right">${opt.votes || 0}</span><div class="w-24 h-2 bg-gray-200 rounded-full overflow-hidden"><div class="h-full bg-emerald-500 rounded-full" style="width: ${percent}%"></div></div><button onclick="votePoll(${pollId}, ${idx})" class="text-[10px] bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full hover:bg-indigo-200">Vote</button></div>`;
        });
        const totalSpan = optionsContainer.parentElement?.querySelector('.text-xs');
        if (totalSpan) totalSpan.innerText = `${poll.totalVotes || 0} vote(s)`;
    });
}
function deletePoll(pollId) {
    if (!isAdmin) return;
    if (confirm("Delete this poll permanently?")) {
        getPollsRef().child(`${pollId}`).remove();
        getChatRef().orderByChild('pollId').equalTo(pollId).once('value', (snapshot) => { snapshot.forEach(child => { child.ref.remove(); }); });
        const pollCard = document.getElementById(`poll-${pollId}`);
        if (pollCard) pollCard.remove();
        showToast("Poll deleted");
    }
}

// ==================== DATABASE SYNC ====================


// ==================== BACK TO TOP ====================
function initBackToTop() {
    const backBtn = document.getElementById('backToTop');
    if (!backBtn) return;
    window.addEventListener('scroll', () => { if (window.scrollY > 300) backBtn.classList.remove('hidden'); else backBtn.classList.add('hidden'); });
    backBtn.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
}

// ==================== TICKER ====================



// ==================== ADMIN MODE ====================







// ==================== PASSWORD CHANGE ====================
function openChangePasswordModal() { if (!isAdmin) return; document.getElementById('new-password').value = ''; document.getElementById('confirm-password').value = ''; document.getElementById('password-match-error').classList.add('hidden'); document.getElementById('change-password-modal').classList.remove('hidden'); }
function closeChangePasswordModal() { document.getElementById('change-password-modal').classList.add('hidden'); }


// ==================== PENALTY ====================
function openPenaltyModal(teamName) { if (!isAdmin) return; currentPenaltyTeam = teamName; const team = teams[teamName]; document.getElementById('penalty-team-name').innerText = teamName; document.getElementById('current-penalty').innerText = team.deductedPoints || 0; document.getElementById('penalty-modal').classList.remove('hidden'); }
function closePenaltyModal() { document.getElementById('penalty-modal').classList.add('hidden'); currentPenaltyTeam = null; }
function adjustPenalty(delta) { if (!currentPenaltyTeam) return; const team = teams[currentPenaltyTeam]; let newVal = (team.deductedPoints || 0) + delta; if (newVal < 0) newVal = 0; team.deductedPoints = newVal; document.getElementById('current-penalty').innerText = newVal; saveToStorage(); refreshAll(); showToast(`${currentPenaltyTeam} penalty now ${newVal} pts`); }
function clearPenaltyPoints() { if (!currentPenaltyTeam) return; teams[currentPenaltyTeam].deductedPoints = 0; document.getElementById('current-penalty').innerText = "0"; saveToStorage(); refreshAll(); showToast(`Penalty cleared for ${currentPenaltyTeam}`); closePenaltyModal(); }

// ==================== TOURNAMENT SETUP ====================
function validPlayerCount(n) { return n >= 16 && n <= 40 && n % 2 === 0; }
function generateTeamInputs() {
    const count = parseInt(document.getElementById('team-count').value);
    if (!validPlayerCount(count)) { alert("Enter an even number of players from 16 to 40"); return; }
    const container = document.getElementById('team-inputs-container');
    container.innerHTML = "";
    for (let i = 1; i <= count; i++) { container.innerHTML += `<div class="bg-gray-50 p-3 rounded-xl border border-gray-200"><div class="flex items-center gap-2"><span class="bg-gray-200 text-gray-600 w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold">${i}</span><input type="text" id="team-input-${i}" placeholder="Club name" class="flex-1 bg-white border border-gray-200 rounded-lg px-3 py-1.5 text-sm"></div></div>`; }
    document.getElementById('step-1').classList.add('hidden');
    document.getElementById('step-2').classList.remove('hidden');
}
function initializeTournament() {
    const count = parseInt(document.getElementById('team-count').value);
    // Read chosen format
    const formatEl = document.querySelector('input[name="tournament-format"]:checked');
    const format = formatEl ? formatEl.value : 'playoffs';

    let list = [];
    for (let i = 1; i <= count; i++) {
        let name = cleanName(document.getElementById(`team-input-${i}`).value);
        if (name === "") name = `Team ${i}`;
        list.push({ name });
    }
    if (!validPlayerCount(list.length)) { alert('Enter an even number of players from 16 to 40'); return; }
    if (new Set(list.map(x => x.name)).size !== list.length) { alert('Every player needs a different name'); return; }
    if (list.length % 2 !== 0) list.push({ name: "BYE" });

    teams = {};
    list.forEach(item => {
        if (item.name !== "BYE") {
            teams[item.name] = {
                name: item.name,
                mp: 0, w: 0, d: 0, l: 0,
                gf: 0, ga: 0, gd: 0, pts: 0,
                deductedPoints: 0,
                formHistory: [],
                relegated: false,
                qualified: false
            };
        }
    });

    // Reset tournament object
    tournament.players = teams;
    tournament.format = format;
    tournament.qualificationPlayoffs = [];
    tournament.qualificationStandings = [];
    tournament.knockoutStages = {
        ROUND_OF_16: { ties: [], status: 'NOT_CREATED' },
        QUARTER_FINAL: { ties: [], status: 'NOT_CREATED' },
        SEMI_FINAL: { ties: [], status: 'NOT_CREATED' },
        THIRD_PLACE: { ties: [], status: 'NOT_CREATED' },
        FINAL: { ties: [], status: 'NOT_CREATED' }
    };
    tournament.currentStage = null;
    tournament.champion = null;
    tournament.championDate = null;
    tournament.commandHistory = [];
    tournament.qualificationConfirmed = false;
    tournament.celebration = { intro: '', remarks: {}, trophyImage: null };
    tournament.aliases = {};

    // ===== Auto-generate qualification fixtures based on format =====
    if (format === 'groups') {
        // Save first so generateGroupStage can use tournament state
        saveToStorage();
        generateGroupStage();
    } else {
        saveToStorage();
    }

    // UI transition
    document.getElementById('setup-section').classList.add('hidden');
    document.getElementById('dashboard-section').classList.remove('hidden');

    // Render
    updateQualificationStandings();
    renderQualificationTable();
    renderPlayoffTabs();
    renderPlayoffFixtures();
    renderKnockoutBracket();
    updateTournamentStatusBar();
    updateFormatChip();

    if (isAdmin) {
        document.getElementById('admin-toggle-container')?.classList.remove('hidden');
        document.getElementById('admin-reset-container')?.classList.remove('hidden');
        document.getElementById('command-center')?.classList.remove('hidden');
        document.getElementById('floating-admin-menu')?.classList.remove('hidden');
    }

    const formatLabel = format === 'groups' ? 'Group Stage' : 'Match Days';
    showToast(`🚀 ${formatLabel} launched with ${Object.keys(teams).length} players!`);
}

function openReplaceTeamModal(teamName) {
    if (!isAdmin) return;
    pendingReplaceOldTeam = teamName;
    document.getElementById('replace-old-team-name').innerText = teamName;
    document.getElementById('replace-new-team-name').value = '';
    document.getElementById('replace-team-modal').classList.remove('hidden');
    document.getElementById('replace-team-modal').classList.add('flex');
}
function closeReplaceTeamModal() {
    document.getElementById('replace-team-modal').classList.add('hidden');
    document.getElementById('replace-team-modal').classList.remove('flex');
    pendingReplaceOldTeam = null;
}
function confirmReplaceTeam() {
    if (!pendingReplaceOldTeam) {
        showToast("No team selected for replacement.");
        return;
    }

    const newName = cleanName(document.getElementById('replace-new-team-name').value);
    if (newName === "") {
        alert("Please enter a new team name");
        return;
    }
    if (teams[newName] && !teams[newName].relegated) {
        alert(`Team "${newName}" already exists.`);
        return;
    }
    if (newName.length > 30) {
        alert("Team name too long (max 30 characters).");
        return;
    }

    const oldName = pendingReplaceOldTeam;
    const oldTeamData = teams[oldName];
    if (!oldTeamData) {
        showToast("Old team not found.");
        return;
    }

    // --- 1. Rename in teams object ---
    teams[newName] = { ...oldTeamData, name: newName };
    delete teams[oldName];

    // --- 2. Update qualification playoffs ---
    tournament.qualificationPlayoffs.forEach(playoff => {
        playoff.fixtures.forEach(f => {
            if (f.home === oldName) f.home = newName;
            if (f.away === oldName) f.away = newName;
        });
    });

    // --- 3. Update knockout stages (ties and legs) ---
    for (let stageId in tournament.knockoutStages) {
        const stage = tournament.knockoutStages[stageId];
        if (!stage || !Array.isArray(stage.ties)) continue;
        stage.ties.forEach(tie => {
            if (tie.home === oldName) tie.home = newName;
            if (tie.away === oldName) tie.away = newName;
            // Update legs as well
            if (tie.legs) {
                tie.legs.forEach(leg => {
                    if (leg.home === oldName) leg.home = newName;
                    if (leg.away === oldName) leg.away = newName;
                });
            }
        });
    }

    // --- 4. Save and re-render ---
    saveToStorage();
    updateQualificationStandings();
    renderQualificationTable();
    renderPlayoffTabs();
    renderPlayoffFixtures();
    renderKnockoutBracket();
    updateTournamentStatusBar();

    showToast(`Team "${oldName}" replaced with "${newName}"`);
    closeReplaceTeamModal();
}

// ==================== FIXTURE MANAGEMENT ====================







// Helper function to regenerate second half based on first half
 

// ==================== RENDER LEAGUE TABLE ====================


// ==================== RENDER GAMEWEEK TABS ====================






// ==================== RENDER FIXTURES ====================


// ==================== TEAM DETAILS ====================
function showTeamDetails(teamName) {
    const team = teams[teamName];
    if (!team) return;

    // Get all matches for this team
    const teamMatches = allFixtures().filter(f =>
        (f.home === teamName || f.away === teamName) &&
        f.played &&
        !f.cancelled
    ).reverse();

    // Calculate advanced stats (same as before)
    let cleanSheets = 0;
    let homeWins = 0, homeDraws = 0, homeLosses = 0;
    let homeGF = 0, homeGA = 0;
    let awayWins = 0, awayDraws = 0, awayLosses = 0;
    let awayGF = 0, awayGA = 0;
    let goalsScored = [], goalsConceded = [];
    let biggestWin = { score: "", opponent: "" };
    let biggestLoss = { score: "", opponent: "" };
    let currentStreak = { type: "", length: 0 };

    teamMatches.forEach(f => {
        const isHome = f.home === teamName;
        const scored = isHome ? f.homeScore : f.awayScore;
        const conceded = isHome ? f.awayScore : f.homeScore;
        const opponent = isHome ? f.away : f.home;
        const won = (isHome && f.homeScore > f.awayScore) || (!isHome && f.awayScore > f.homeScore);
        const lost = (isHome && f.homeScore < f.awayScore) || (!isHome && f.awayScore < f.homeScore);

        if (conceded === 0) cleanSheets++;
        goalsScored.push(scored);
        goalsConceded.push(conceded);

        const margin = scored - conceded;
        if (margin > 0 && margin > (parseInt(biggestWin.score.split('-')[0]) || 0)) {
            biggestWin = { score: `${scored}-${conceded}`, opponent };
        }
        if (margin < 0 && Math.abs(margin) > (parseInt(biggestLoss.score.split('-')[1]) || 0)) {
            biggestLoss = { score: `${scored}-${conceded}`, opponent };
        }

        if (isHome) {
            if (won) homeWins++;
            else if (lost) homeLosses++;
            else homeDraws++;
            homeGF += scored;
            homeGA += conceded;
        } else {
            if (won) awayWins++;
            else if (lost) awayLosses++;
            else awayDraws++;
            awayGF += scored;
            awayGA += conceded;
        }
    });

    // Current streak
    if (teamMatches.length > 0) {
        let streak = 0, streakType = null;
        for (let i = 0; i < teamMatches.length; i++) {
            const f = teamMatches[i];
            const isHome = f.home === teamName;
            const won = (isHome && f.homeScore > f.awayScore) || (!isHome && f.awayScore > f.homeScore);
            const lost = (isHome && f.homeScore < f.awayScore) || (!isHome && f.awayScore < f.homeScore);
            if (i === 0) {
                streakType = won ? 'W' : (lost ? 'L' : 'D');
                streak = 1;
            } else {
                const prevWon = (teamMatches[i-1].home === teamName && teamMatches[i-1].homeScore > teamMatches[i-1].awayScore) ||
                                (teamMatches[i-1].away === teamName && teamMatches[i-1].awayScore > teamMatches[i-1].homeScore);
                const prevLost = (teamMatches[i-1].home === teamName && teamMatches[i-1].homeScore < teamMatches[i-1].awayScore) ||
                                 (teamMatches[i-1].away === teamName && teamMatches[i-1].awayScore < teamMatches[i-1].homeScore);
                const prevType = prevWon ? 'W' : (prevLost ? 'L' : 'D');
                if ((won && prevType === 'W') || (lost && prevType === 'L') || (!won && !lost && prevType === 'D')) {
                    streak++;
                } else break;
            }
        }
        currentStreak = { type: streakType, length: streak };
    }

    const ppg = (team.pts / (team.mp || 1)).toFixed(2);
    const streakColor = currentStreak.type === 'W' ? 'text-emerald-600' : (currentStreak.type === 'L' ? 'text-rose-600' : 'text-amber-600');
    const streakIcon = currentStreak.type === 'W' ? '🔥' : (currentStreak.type === 'L' ? '📉' : '🤝');

    // Match history HTML
    let matchHistoryHtml = '';
    if (teamMatches.length > 0) {
        matchHistoryHtml = teamMatches.slice(0, 8).map(f => {
            const isHome = f.home === teamName;
            const scored = isHome ? f.homeScore : f.awayScore;
            const conceded = isHome ? f.awayScore : f.homeScore;
            const opponent = isHome ? f.away : f.home;
            const won = scored > conceded;
            const lost = scored < conceded;
            const resultClass = won ? 'bg-emerald-100 text-emerald-700' : (lost ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700');
            const resultIcon = won ? 'W' : (lost ? 'L' : 'D');
            const locationIcon = isHome ? '🏠' : '✈️';
            return `
                <div class="flex items-center justify-between p-2 border-b border-gray-100 hover:bg-gray-50 rounded-lg transition">
                    <div class="flex items-center gap-2 w-24">
                        <span class="text-xs font-mono text-gray-500">${f.label}</span>
                        <span class="text-xs">${locationIcon}</span>
                    </div>
                    <div class="flex-1 text-left">
                        <span class="text-sm font-medium">${opponent}</span>
                    </div>
                    <div class="flex items-center gap-2">
                        <span class="px-2 py-0.5 rounded-full text-xs font-bold ${resultClass}">${resultIcon}</span>
                        <span class="font-mono font-bold text-sm">${scored} - ${conceded}</span>
                    </div>
                </div>
            `;
        }).join('');
    } else {
        matchHistoryHtml = '<p class="text-gray-400 text-sm text-center py-4">No matches played yet</p>';
    }

    // Build footer buttons
    let footerButtons = `
        <button onclick="closeTeamModal()" class="px-5 py-2 text-sm font-medium bg-white border border-gray-300 rounded-lg hover:bg-gray-100 transition">Close</button>
        <button onclick="showUpcomingFixtures('${teamName}')" class="px-5 py-2 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition">View Team's Fixtures</button>
    `;

    // Admin-only buttons
    if (isAdmin) {
        footerButtons += `
            <button onclick="closeTeamModal(); openPenaltyModal('${teamName}')" class="px-5 py-2 text-sm font-medium bg-amber-600 text-white rounded-lg hover:bg-amber-700 transition">⚖️ Edit Penalty</button>
            <button onclick="closeTeamModal(); openReplaceTeamModal('${teamName}')" class="px-5 py-2 text-sm font-medium bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition">🔄 Replace Team</button>
        `;
    }

    // Build the full modal HTML
    const modalHtml = `
        <div id="team-modal" class="fixed inset-0 z-50 bg-gray-900/80 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target === this) closeTeamModal()">
            <div class="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
                <!-- Header -->
                <div class="bg-gradient-to-r from-indigo-600 to-purple-600 p-5 text-white sticky top-0">
                    <div class="flex justify-between items-start">
                        <div>
                            <h2 class="text-2xl font-bold">${escapeHtml(team.name)}</h2>
                            <p class="text-white/80 text-sm mt-1">${team.mp} matches • ${team.pts} points</p>
                        </div>
                        <button onclick="closeTeamModal()" class="text-white/80 hover:text-white text-2xl leading-5">&times;</button>
                    </div>
                </div>

                <div class="p-5 space-y-5">
                    <!-- Quick Stats Grid -->
                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div class="bg-gray-50 rounded-xl p-3 text-center">
                            <p class="text-2xl font-bold text-indigo-600">${team.pts}</p>
                            <p class="text-[10px] text-gray-500">POINTS</p>
                        </div>
                        <div class="bg-gray-50 rounded-xl p-3 text-center">
                            <p class="text-2xl font-bold text-emerald-600">${ppg}</p>
                            <p class="text-[10px] text-gray-500">PPG</p>
                        </div>
                        <div class="bg-gray-50 rounded-xl p-3 text-center">
                            <p class="text-2xl font-bold text-amber-600">${team.gf}</p>
                            <p class="text-[10px] text-gray-500">GOALS</p>
                        </div>
                        <div class="bg-gray-50 rounded-xl p-3 text-center">
                            <p class="text-2xl font-bold text-rose-500">${team.ga}</p>
                            <p class="text-[10px] text-gray-500">CONCEDED</p>
                        </div>
                    </div>

                    <!-- Form & Streak -->
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div class="bg-gray-50 rounded-xl p-3">
                            <p class="text-xs font-semibold text-gray-500 mb-2">📈 RECENT FORM</p>
                            <div class="flex gap-2 justify-start">
                                ${team.formHistory.slice(-5).map(r => {
                                    if (r === 'W') return '<span class="w-8 h-8 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold flex items-center justify-center">W</span>';
                                    if (r === 'L') return '<span class="w-8 h-8 bg-rose-100 text-rose-600 rounded-full text-xs font-bold flex items-center justify-center">L</span>';
                                    if (r === 'D') return '<span class="w-8 h-8 bg-amber-100 text-amber-700 rounded-full text-xs font-bold flex items-center justify-center">D</span>';
                                    return '<span class="w-8 h-8 bg-gray-200 text-gray-400 rounded-full text-xs flex items-center justify-center">-</span>';
                                }).join('')}
                            </div>
                        </div>
                        <div class="bg-gray-50 rounded-xl p-3">
                            <p class="text-xs font-semibold text-gray-500 mb-2">⚡ CURRENT STREAK</p>
                            <p class="text-lg font-bold ${streakColor}">${streakIcon} ${currentStreak.length > 0 ? currentStreak.length : 0} ${currentStreak.type === 'W' ? 'Wins' : (currentStreak.type === 'L' ? 'Losses' : 'Draws')}</p>
                        </div>
                    </div>

                    <!-- Home/Away Split -->
                    <div>
                        <p class="text-xs font-semibold text-gray-500 mb-2">🏠 HOME vs ✈️ AWAY</p>
                        <div class="grid grid-cols-2 gap-4">
                            <div class="bg-emerald-50 rounded-xl p-3 text-center">
                                <p class="text-sm font-bold text-emerald-700">🏠 HOME</p>
                                <p class="text-xl font-bold">${homeWins}-${homeDraws}-${homeLosses}</p>
                                <p class="text-xs text-gray-500">GF: ${homeGF} | GA: ${homeGA}</p>
                            </div>
                            <div class="bg-blue-50 rounded-xl p-3 text-center">
                                <p class="text-sm font-bold text-blue-700">✈️ AWAY</p>
                                <p class="text-xl font-bold">${awayWins}-${awayDraws}-${awayLosses}</p>
                                <p class="text-xs text-gray-500">GF: ${awayGF} | GA: ${awayGA}</p>
                            </div>
                        </div>
                    </div>

                    <!-- Records -->
                    <div class="grid grid-cols-2 gap-3">
                        <div class="bg-emerald-50 rounded-xl p-2 text-center">
                            <p class="text-[10px] text-gray-500">🏆 BIGGEST WIN</p>
                            <p class="text-sm font-bold text-emerald-700">${biggestWin.score || '-'}</p>
                            <p class="text-xs text-gray-600">vs ${biggestWin.opponent || '-'}</p>
                        </div>
                        <div class="bg-rose-50 rounded-xl p-2 text-center">
                            <p class="text-[10px] text-gray-500">📉 BIGGEST LOSS</p>
                            <p class="text-sm font-bold text-rose-700">${biggestLoss.score || '-'}</p>
                            <p class="text-xs text-gray-600">vs ${biggestLoss.opponent || '-'}</p>
                        </div>
                    </div>

                    <!-- Match History -->
                    <div>
                        <p class="text-xs font-semibold text-gray-500 mb-2">📋 RECENT MATCHES</p>
                        <div class="max-h-64 overflow-y-auto space-y-1">
                            ${matchHistoryHtml}
                        </div>
                    </div>

                    ${team.deductedPoints > 0 ? `
                    <div class="bg-amber-50 border border-amber-200 rounded-xl p-3 text-center">
                        <p class="text-xs text-amber-700">⚠️ POINTS DEDUCTION: -${team.deductedPoints} points</p>
                    </div>
                    ` : ''}
                </div>

                <!-- Footer with buttons -->
                <div class="p-4 bg-gray-50 flex flex-wrap gap-2 justify-end rounded-b-2xl">
                    ${footerButtons}
                </div>
            </div>
        </div>
    `;

    // Remove existing modal if any
    const existingModal = document.getElementById('team-modal');
    if (existingModal) existingModal.remove();

    // Add new modal
    document.body.insertAdjacentHTML('beforeend', modalHtml);
    document.getElementById('team-modal').classList.remove('hidden');
    document.getElementById('team-modal').classList.add('flex');
}

function closeTeamModal() {
    const modal = document.getElementById('team-modal');
    if (modal) modal.remove();
}
// ==================== UPCOMING FIXTURES MODAL ====================
function showUpcomingFixtures(teamName) {
    // Close the team modal first
    closeTeamModal();

    if (!teamName) {
        showToast("Team name not found");
        return;
    }

    // Rest of the function – filter fixtures, build list, show modal
    const filtered = allFixtures().filter(f => (f.home === teamName || f.away === teamName) && !f.played && !f.cancelled);

    const modal = document.getElementById('upcoming-fixtures-modal');
    const teamNameSpan = document.getElementById('upcoming-team-name');
    const listContainer = document.getElementById('upcoming-fixtures-list');

    if (!modal || !teamNameSpan || !listContainer) {
        showToast("Modal elements not found");
        return;
    }

    teamNameSpan.innerText = ` ${teamName}`;

    if (filtered.length === 0) {
        listContainer.innerHTML = `
            <div class="text-center text-gray-400 py-6">
                <span class="text-3xl block mb-2">✅</span>
                <p>No upcoming fixtures for ${teamName}</p>
                <p class="text-xs mt-1">All matches played or not released yet</p>
            </div>
        `;
    } else {
        listContainer.innerHTML = filtered.map(f => {
            const isHome = f.home === teamName;
            const opponent = isHome ? f.away : f.home;
            const location = isHome ? '🏠 Home' : '✈️ Away';
            return `
                <div class="bg-gray-50 rounded-xl p-3 border border-gray-200 flex flex-wrap justify-between items-center gap-2">
                    <div class="flex-1 min-w-[120px]">
                        <span class="font-mono text-xs bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full">${f.label}</span>
                        <span class="text-xs font-medium ml-2">${location}</span>
                    </div>
                    <div class="flex-1 text-center font-semibold text-sm">
                        ${isHome ? teamName : opponent} vs ${isHome ? opponent : teamName}
                    </div>
                </div>
            `;
        }).join('');
    }

    // Show upcoming fixtures modal
    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function closeUpcomingFixturesModal() {
    const modal = document.getElementById('upcoming-fixtures-modal');
    if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }
}

// ==================== RICH REPORT ====================
function generateRichReportFromEvents(home, away, homeScore, awayScore, events) {
    const goalEvents = events.filter(e => e.type === 'goal');
    let report = '';
    if (homeScore === awayScore) {
        report = `🤝 ${home} and ${away} shared the spoils in a ${homeScore}-${awayScore} draw.`;
    } else {
        const winner = homeScore > awayScore ? home : away;
        const loser = homeScore > awayScore ? away : home;
        const margin = Math.abs(homeScore - awayScore);
        if (margin >= 3) report = `🔥 ${winner} demolished ${loser} ${Math.max(homeScore,awayScore)}-${Math.min(homeScore,awayScore)}!`;
        else if (margin === 2) report = `📈 ${winner} secured a comfortable win over ${loser}.`;
        else report = `⚡ ${winner} edged past ${loser} in a tight contest.`;
    }
    if (goalEvents.length > 0) {
        const first = goalEvents[0];
        const assistText = first.assist ? ` (assisted by ${first.assist})` : '';
        const typeText = first.goalType === 'Open play' ? '' : ` (${first.goalType})`;
        report += ` The opener came in the ${first.minute}′ through ${first.player} (${first.team})${typeText}${assistText}.`;
        if (goalEvents.length > 1) {
            const last = goalEvents[goalEvents.length-1];
            const lastAssistText = last.assist ? ` (assisted by ${last.assist})` : '';
            const lastTypeText = last.goalType === 'Open play' ? '' : ` (${last.goalType})`;
            report += ` ${last.player} sealed it at ${last.minute}′${lastTypeText}${lastAssistText}.`;
        }
    } else if (homeScore === 0 && awayScore === 0) {
        report += ` A rare goalless affair with no clear chances.`;
    }
    const flavours = [`${home} dominated possession but lacked precision.`, `${away} defended deep and hit on the counter.`, `The match was a midfield battle from start to finish.`, `Both goalkeepers produced world-class saves.`, `End-to-end action thrilled the crowd.`, `Set pieces proved decisive today.`];
    report += ` ${flavours[Math.floor(Math.random() * flavours.length)]}`;
    return report;
}









// ==================== SAVE RESULT & GOAL EDITOR ====================


function openGoalEditor() {
    const fixture = findFixture(pendingFixtureId);
    const totalGoals = pendingHomeScore + pendingAwayScore;
    let modalHtml = `<div id="goal-editor-modal" class="fixed inset-0 z-50 bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4"><div class="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto"><div class="p-5 border-b border-gray-200 flex justify-between items-center sticky top-0 bg-white"><h3 class="font-bold text-lg">⚽ Enter Goal Details</h3><button onclick="closeGoalEditor()" class="text-gray-400 hover:text-gray-600 text-2xl">&times;</button></div><div class="p-5 space-y-4"><p class="text-sm text-gray-600">Match: ${fixture.home} vs ${fixture.away}</p><p class="text-sm font-semibold">Score: ${pendingHomeScore} - ${pendingAwayScore}</p><div id="goals-list-container" class="space-y-3">`;
    for (let i = 0; i < totalGoals; i++) {
        modalHtml += `<div class="goal-entry border rounded-xl p-3 bg-gray-50" data-goal-index="${i}"><div class="font-medium mb-2">Goal #${i+1}</div><div class="grid grid-cols-1 sm:grid-cols-2 gap-3"><select class="goal-team border rounded-lg px-3 py-2 text-sm bg-white"><option value="${fixture.home}">${fixture.home}</option><option value="${fixture.away}">${fixture.away}</option></select><input type="text" class="goal-scorer border rounded-lg px-3 py-2 text-sm" placeholder="Scorer name"><input type="text" class="goal-assist border rounded-lg px-3 py-2 text-sm" placeholder="Assist (optional)"><input type="number" class="goal-minute border rounded-lg px-3 py-2 text-sm" placeholder="Minute" min="1" max="120"><select class="goal-type border rounded-lg px-3 py-2 text-sm bg-white"><option value="Open play">⚽ Open play</option><option value="Penalty">🎯 Penalty</option><option value="Free kick">🦵 Free kick</option><option value="Header">👑 Header</option><option value="Own goal">😵 Own goal</option></select></div></div>`;
    }
    modalHtml += `</div><div class="flex justify-end gap-3 pt-4"><button onclick="closeGoalEditor()" class="px-4 py-2 border rounded-lg">Cancel</button><button onclick="saveGoalsAndFinish()" class="px-4 py-2 bg-indigo-600 text-white rounded-lg">Save Match & Report</button></div></div></div></div>`;
    const existingModal = document.getElementById('goal-editor-modal');
    if (existingModal) existingModal.remove();
    document.body.insertAdjacentHTML('beforeend', modalHtml);
}
function closeGoalEditor() { const modal = document.getElementById('goal-editor-modal'); if (modal) modal.remove(); pendingFixtureId = null; }
function saveGoalsAndFinish() {
    const fixture = findFixture(pendingFixtureId);
    if (!fixture) return;
    const goalEntries = document.querySelectorAll('.goal-entry');
    const events = [];
    for (let i = 0; i < goalEntries.length; i++) {
        const entry = goalEntries[i];
        const team = entry.querySelector('.goal-team').value;
        const scorer = entry.querySelector('.goal-scorer').value.trim();
        const assist = entry.querySelector('.goal-assist').value.trim();
        const minute = parseInt(entry.querySelector('.goal-minute').value);
        const type = entry.querySelector('.goal-type').value;
        if (!scorer) { alert(`Please enter scorer name for goal #${i+1}`); return; }
        if (isNaN(minute) || minute < 1 || minute > 120) { alert(`Please enter a valid minute (1-120)`); return; }
        events.push({ minute, type: 'goal', team, player: scorer, assist: assist || null, goalType: type });
    }
    events.sort((a,b) => a.minute - b.minute);
    const report = generateRichReportFromEvents(fixture.home, fixture.away, pendingHomeScore, pendingAwayScore, events);
    fixture.homeScore = pendingHomeScore;
    fixture.awayScore = pendingAwayScore;
    fixture.played = true;
    fixture.report = report;
    fixture.events = events;
    if (!fixture.predictions) fixture.predictions = [];
    if (!fixture.banter) fixture.banter = [];
    updateQualificationStandings();
    saveToStorage();
    showToast(`Saved: ${fixture.home} ${pendingHomeScore}-${pendingAwayScore} ${fixture.away}`);
    closeGoalEditor();
    pendingFixtureId = null;
    refreshAll();
    if (typeof confetti === 'function') confetti({ particleCount: 60, spread: 45, origin: { y: 0.7 } });
    
    
    // Auto-validate integrity
}

// ==================== EDIT EXISTING MATCH EVENTS ====================
function editViewerEvents() {
    if (!isAdmin || currentViewerFixtureId === null) return;
    const f = findFixture(currentViewerFixtureId);
    if (!f.played) return;
    pendingFixtureId = currentViewerFixtureId;
    pendingHomeScore = f.homeScore;
    pendingAwayScore = f.awayScore;
    openGoalEditorForEdit(f.events || []);
    closeCommentViewer();
}
function openGoalEditorForEdit(existingEvents) {
    const fixture = findFixture(pendingFixtureId);
    const totalGoals = pendingHomeScore + pendingAwayScore;
    let modalHtml = `<div id="goal-editor-modal" class="fixed inset-0 z-50 bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4"><div class="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto"><div class="p-5 border-b border-gray-200 flex justify-between items-center sticky top-0 bg-white"><h3 class="font-bold text-lg">✏️ Edit Goal Details</h3><button onclick="closeGoalEditor()" class="text-gray-400 hover:text-gray-600 text-2xl">&times;</button></div><div class="p-5 space-y-4"><p class="text-sm text-gray-600">Match: ${fixture.home} vs ${fixture.away}</p><p class="text-sm font-semibold">Score: ${pendingHomeScore} - ${pendingAwayScore}</p><div id="goals-list-container" class="space-y-3">`;
    for (let i = 0; i < totalGoals; i++) {
        const ev = existingEvents[i] || {};
        modalHtml += `<div class="goal-entry border rounded-xl p-3 bg-gray-50" data-goal-index="${i}"><div class="font-medium mb-2">Goal #${i+1}</div><div class="grid grid-cols-1 sm:grid-cols-2 gap-3"><select class="goal-team border rounded-lg px-3 py-2 text-sm bg-white"><option value="${fixture.home}" ${ev.team === fixture.home ? 'selected' : ''}>${fixture.home}</option><option value="${fixture.away}" ${ev.team === fixture.away ? 'selected' : ''}>${fixture.away}</option></select><input type="text" class="goal-scorer border rounded-lg px-3 py-2 text-sm" placeholder="Scorer name" value="${escapeHtml(ev.player || '')}"><input type="text" class="goal-assist border rounded-lg px-3 py-2 text-sm" placeholder="Assist (optional)" value="${escapeHtml(ev.assist || '')}"><input type="number" class="goal-minute border rounded-lg px-3 py-2 text-sm" placeholder="Minute" value="${ev.minute || ''}"><select class="goal-type border rounded-lg px-3 py-2 text-sm bg-white"><option value="Open play" ${ev.goalType === 'Open play' ? 'selected' : ''}>⚽ Open play</option><option value="Penalty" ${ev.goalType === 'Penalty' ? 'selected' : ''}>🎯 Penalty</option><option value="Free kick" ${ev.goalType === 'Free kick' ? 'selected' : ''}>🦵 Free kick</option><option value="Header" ${ev.goalType === 'Header' ? 'selected' : ''}>👑 Header</option><option value="Own goal" ${ev.goalType === 'Own goal' ? 'selected' : ''}>😵 Own goal</option></select></div></div>`;
    }
    modalHtml += `</div><div class="flex justify-end gap-3 pt-4"><button onclick="closeGoalEditor()" class="px-4 py-2 border rounded-lg">Cancel</button><button onclick="saveGoalsAndFinish()" class="px-4 py-2 bg-indigo-600 text-white rounded-lg">Save Changes</button></div></div></div></div>`;
    const existingModal = document.getElementById('goal-editor-modal');
    if (existingModal) existingModal.remove();
    document.body.insertAdjacentHTML('beforeend', modalHtml);
}
function showMatchComment(fixtureId) {
    const f = findFixture(fixtureId);
    if (!f) { showToast("Fixture not found"); return; }
    currentViewerFixtureId = fixtureId;
    const modal = document.getElementById('comment-viewer-modal');
    if (!modal) { showToast("Error opening match details"); return; }
    modal.style.display = 'flex';
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.getElementById('viewer-match-name').innerHTML = `${f.home} vs ${f.away}`;
    document.getElementById('viewer-score').innerText = f.played ? `${f.homeScore} - ${f.awayScore}` : 'Not played yet';
    document.getElementById('viewer-comment').innerText = f.report || (f.played ? 'No report available.' : 'Match not played.');
    const eventsContainer = document.getElementById('viewer-events-container');
    const eventsDiv = document.getElementById('viewer-events');
    if (eventsContainer && eventsDiv) {
        if (f.events && f.events.length > 0) {
            eventsContainer.classList.remove('hidden');
            eventsDiv.innerHTML = f.events.map(ev => `<div class="flex justify-between border-b border-gray-200 py-1"><span class="font-mono w-12">${ev.minute}′</span><span class="flex-1">⚽ ${escapeHtml(ev.team)} - ${escapeHtml(ev.player)}${ev.goalType && ev.goalType !== 'Open play' ? ` [${ev.goalType}]` : ''}${ev.assist ? ` (assist: ${escapeHtml(ev.assist)})` : ''}</span></div>`).join('');
        } else { eventsContainer.classList.add('hidden'); }
    }
    const editBtn = document.getElementById('viewer-edit-btn');
    const editEventsBtn = document.getElementById('viewer-edit-events-btn');
    if (editBtn && editEventsBtn) {
        if (isAdmin && f.played) { editBtn.classList.remove('hidden'); editEventsBtn.classList.remove('hidden'); }
        else { editBtn.classList.add('hidden'); editEventsBtn.classList.add('hidden'); }
    }
}
function closeCommentViewer() {
    const modal = document.getElementById('comment-viewer-modal');
    if (modal) { modal.style.display = 'none'; modal.classList.add('hidden'); modal.classList.remove('flex'); }
    currentViewerFixtureId = null;
}

// ==================== RELEGATION ====================




// ==================== PREDICTIONS ====================

function closePredictionsModal() { document.getElementById('predictions-modal').classList.add('hidden'); currentPredictionFixtureId = null; }




// ==================== EDIT REPORT ONLY ====================
function editViewerComment() {
    if (!isAdmin || currentViewerFixtureId === null) return;
    const f = findFixture(currentViewerFixtureId);
    if (!f.played) return;
    pendingFixtureId = currentViewerFixtureId;
    pendingHomeScore = f.homeScore;
    pendingAwayScore = f.awayScore;
    document.getElementById('comment-match-name').innerText = `${f.home} vs ${f.away}`;
    document.getElementById('comment-text').value = f.report || '';
    document.getElementById('comment-modal').classList.remove('hidden');
    document.getElementById('comment-modal').classList.add('flex');
    closeCommentViewer();
}
function confirmComment() {
    if (pendingFixtureId === null) return;
    const finalReport = document.getElementById('comment-text').value.trim();
    if (finalReport === "") { alert("Report cannot be empty"); return; }
    const fixture = findFixture(pendingFixtureId);
    if (!fixture) return;
    fixture.report = finalReport;
    saveToStorage();
    showToast(`Report updated for ${fixture.home} vs ${fixture.away}`);
    closeCommentModal(true);
    pendingFixtureId = null;
    refreshAll();
}
function closeCommentModal(save = false) {
    const modal = document.getElementById('comment-modal');
    if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }
    if (!save) pendingFixtureId = null;
}

// ==================== CHAMPION CELEBRATION ====================
let celebrationTypingAbort = false;

function openCelebrationModal() {
    if (!tournament.champion) {
        showToast("No champion yet.");
        return;
    }
    const modal = document.getElementById('celebration-modal');
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    celebrationTypingAbort = false;

    document.getElementById('celebration-champion-name').innerText = tournament.champion;

    // Trophy image
    const trophyEl = document.getElementById('celebration-trophy');
    if (tournament.celebration?.trophyImage) {
        trophyEl.innerHTML = `<img src="${tournament.celebration.trophyImage}" class="w-full h-full object-cover" alt="Trophy">`;
    } else {
        trophyEl.innerHTML = '<span class="text-8xl">🏆</span>';
    }

    // Admin bar
    const adminBar = document.getElementById('celebration-admin-bar');
    if (isAdmin) adminBar.classList.remove('hidden');
    else adminBar.classList.add('hidden');

    // Fire confetti again
    if (typeof confetti === 'function') {
        confetti({ particleCount: 200, spread: 120, origin: { y: 0.5 } });
    }

    // Play sequence
    playCelebrationSequence();
}

function closeCelebrationModal() {
    celebrationTypingAbort = true;
    const modal = document.getElementById('celebration-modal');
    if (modal) modal.classList.add('hidden');
    document.body.style.overflow = '';
}

function replayCelebration() {
    celebrationTypingAbort = false;
    document.getElementById('celebration-intro').textContent = '';
    document.getElementById('celebration-journey').innerHTML = '';
    playCelebrationSequence();
}

async function playCelebrationSequence() {
    const introEl = document.getElementById('celebration-intro');
    introEl.textContent = '';
    introEl.classList.add('typewriter-cursor');

    const formatWord = tournament.format === 'groups' ? 'the group stage' : 'the match days';
    const intro = tournament.celebration?.intro
        || `${tournament.champion} are the champions of the DLS Tournament after battling through ${formatWord}. Here's how they did it.`;

    await typewrite(introEl, intro, 50);
    introEl.classList.remove('typewriter-cursor');

    if (!celebrationTypingAbort) {
        await renderChampionJourney();
    }
}

async function typewrite(el, text, speed = 35) {
    el.textContent = '';
    for (let i = 0; i < text.length; i++) {
        if (celebrationTypingAbort) return;
        el.textContent += text[i];
        await new Promise(r => setTimeout(r, speed));
    }
}

function getChampionJourney(champion) {
    const journey = [];

    // Qualification playoffs
    tournament.qualificationPlayoffs.forEach(p => {
    const matches = p.fixtures.filter(f => f.home === champion || f.away === champion);
    if (matches.length > 0) {
        const isGroup = !!p.groupName;
        journey.push({
            key: isGroup ? `GROUP_${p.groupName}` : `PLAYOFF_${p.round}`,
            label: isGroup ? `Group ${p.groupName}` : `Match Day ${p.round}`,
            matches: matches.map(f => ({
                home: f.home, away: f.away,
                homeScore: f.homeScore, awayScore: f.awayScore,
                played: f.played
            }))
        });
    }
});

    // Knockout stages
    const stageOrder = ['ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'THIRD_PLACE', 'FINAL'];
    stageOrder.forEach(stageId => {
        const stage = tournament.knockoutStages[stageId];
        if (!stage || !Array.isArray(stage.ties) || stage.ties.length === 0) return;
        const ties = stage.ties.filter(t => t.home === champion || t.away === champion);
        if (ties.length === 0) return;
        journey.push({
            key: stageId,
            label: getStageLabel(stageId),
            ties: ties.map(t => ({
    stage: stageId,                 // ← ADD THIS LINE
    home: t.home, away: t.away,
    winner: t.winner,
    legs: t.legs.map(l => ({
        home: l.home, away: l.away,
        homeScore: l.homeScore, awayScore: l.awayScore,
        played: l.played
    }))
}))
        });
    });

    return journey;
}

async function renderChampionJourney() {
    const container = document.getElementById('celebration-journey');
    container.innerHTML = '';

    const champion = tournament.champion;
    const journey = getChampionJourney(champion);
    const remarks = tournament.celebration?.remarks || {};

    for (const section of journey) {
        if (celebrationTypingAbort) return;

        const sectionEl = document.createElement('div');
        sectionEl.className = 'celebration-section';

        // Stage label
        const labelEl = document.createElement('h3');
        labelEl.className = 'text-amber-400 font-bold text-xs tracking-widest uppercase mb-3 border-b border-amber-500/30 pb-2';
        labelEl.textContent = section.label;
        sectionEl.appendChild(labelEl);
        container.appendChild(sectionEl);

        // Remark (typed)
        const remark = remarks[section.key];
        if (remark) {
            const remarkEl = document.createElement('p');
            remarkEl.className = 'text-slate-300 italic text-sm mb-4 pl-3 border-l-2 border-amber-500 typewriter-cursor';
            sectionEl.appendChild(remarkEl);
            await typewrite(remarkEl, remark, 42);
            remarkEl.classList.remove('typewriter-cursor');
        }

        // Matches
        if (section.matches) {
            section.matches.forEach(m => sectionEl.appendChild(buildCelebrationMatchCard(m, champion)));
        }
        // Ties
        if (section.ties) {
            section.ties.forEach(t => sectionEl.appendChild(buildCelebrationTieCard(t, champion)));
        }
    }
}

function buildCelebrationMatchCard(m, champion) {
    const div = document.createElement('div');
    div.className = 'bg-slate-800/50 rounded-lg p-3 mb-2 flex items-center justify-between';

    const isHome = m.home === champion;
    const scored = isHome ? m.homeScore : m.awayScore;
    const conceded = isHome ? m.awayScore : m.homeScore;
    const won = scored > conceded;
    const drew = scored === conceded;
    const color = won ? 'text-emerald-400' : (drew ? 'text-amber-400' : 'text-rose-400');
    const badge = won ? 'W' : (drew ? 'D' : 'L');

    div.innerHTML = `
        <div class="flex items-center gap-3 flex-1">
            <span class="text-[10px] font-bold ${color} bg-slate-900/50 rounded px-1.5 py-0.5">${m.played ? badge : '—'}</span>
            <span class="text-slate-200 text-sm">${isHome ? 'vs ' + m.away : 'vs ' + m.home}</span>
        </div>
        <span class="font-mono font-bold text-sm ${color}">${m.played ? `${scored}-${conceded}` : '—'}</span>
    `;
    return div;
}

function buildCelebrationTieCard(tie, champion) {
    const div = document.createElement('div');
    div.className = 'bg-slate-800/50 rounded-lg p-3 mb-2';

    const legsHtml = tie.legs.map(l => {
        const isHome = l.home === champion;
        const scored = isHome ? l.homeScore : l.awayScore;
        const conceded = isHome ? l.awayScore : l.homeScore;
        const won = scored > conceded;
        const drew = scored === conceded;
        const color = won ? 'text-emerald-400' : (drew ? 'text-amber-400' : 'text-rose-400');
        const label = isHome ? `vs ${l.away}` : `vs ${l.home}`;
        return `<div class="flex justify-between text-xs mb-1">
            <span class="text-slate-400">${label}</span>
            <span class="font-mono font-bold ${color}">${l.played ? `${scored}-${conceded}` : '—'}</span>
        </div>`;
    }).join('');

    const advanced = tie.winner === champion;
    const isFinal = tie.stage === 'FINAL';
    const winLabel = isFinal ? '✓ WINNER' : '✓ ADVANCED';

    div.innerHTML = `
        <div class="flex justify-between items-center mb-2">
            <span class="text-slate-200 text-sm font-semibold">${tie.home} vs ${tie.away}</span>
            ${advanced ? `<span class="text-[10px] text-emerald-400 font-bold">${winLabel}</span>` : ''}
        </div>
        ${legsHtml}
    `;
    return div;
}

// ============ ADMIN EDITOR ============
function openCelebrationEditor() {
    if (!isAdmin || !tournament.champion) return;
    const modal = document.getElementById('celebration-editor-modal');
    const body = document.getElementById('celebration-editor-body');
    const journey = getChampionJourney(tournament.champion);
    const remarks = tournament.celebration?.remarks || {};

    let html = `
        <div>
            <label class="text-xs font-bold text-gray-500 uppercase">Intro Sentence (typewriter)</label>
            <textarea id="celebration-intro-input" rows="3" class="w-full mt-1 bg-gray-50 border rounded-xl p-3 text-sm"
                placeholder="${tournament.champion} wins the DLS Tournament! Here's their journey...">${(tournament.celebration?.intro || '').replace(/</g,'&lt;')}</textarea>
        </div>
        <div>
            <label class="text-xs font-bold text-gray-500 uppercase">Trophy Image (max 500 KB)</label>
            <input type="file" id="celebration-trophy-input" accept="image/*" class="w-full mt-1 text-sm" onchange="handleTrophyUpload(event)">
            <p id="trophy-upload-status" class="text-xs text-gray-400 mt-1"></p>
        </div>
        <div>
            <label class="text-xs font-bold text-gray-500 uppercase">Per‑Round Remarks (optional)</label>
            <p class="text-xs text-gray-400 mb-2">Typed out after each round label with the typewriter effect.</p>
            <div class="space-y-3">
    `;

    journey.forEach(section => {
        html += `
            <div>
                <label class="text-xs font-semibold text-indigo-600">${section.label}</label>
                <textarea data-remark-key="${section.key}" class="celebration-remark-input w-full mt-1 bg-gray-50 border rounded-lg p-2 text-sm" rows="2"
                    placeholder="e.g. ${tournament.champion} almost got eliminated here...">${(remarks[section.key] || '').replace(/</g,'&lt;')}</textarea>
            </div>
        `;
    });

    html += `</div></div>`;
    body.innerHTML = html;
    modal.classList.remove('hidden');
}

function closeCelebrationEditor() {
    document.getElementById('celebration-editor-modal').classList.add('hidden');
}

function handleTrophyUpload(event) {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 500_000) {
        alert("Image too large — please use an image under 500 KB.");
        event.target.value = '';
        return;
    }
    const status = document.getElementById('trophy-upload-status');
    status.innerText = "Encoding...";
    const reader = new FileReader();
    reader.onload = (e) => {
        window._pendingTrophyImage = e.target.result;
        status.innerText = "✅ Image ready — click Save to apply.";
    };
    reader.readAsDataURL(file);
}

function saveCelebrationContent() {
    if (!isAdmin) return;
    const intro = document.getElementById('celebration-intro-input').value.trim();
    const remarks = {};
    document.querySelectorAll('.celebration-remark-input').forEach(ta => {
        const key = ta.dataset.remarkKey;
        const val = ta.value.trim();
        if (val) remarks[key] = val;
    });

    tournament.celebration = tournament.celebration || {};
    tournament.celebration.intro = intro;
    tournament.celebration.remarks = remarks;
    if (window._pendingTrophyImage) {
        tournament.celebration.trophyImage = window._pendingTrophyImage;
        window._pendingTrophyImage = null;
    }

    saveToStorage();
    closeCelebrationEditor();
    showToast("✅ Celebration content saved");
    // Refresh if the modal is open
    if (!document.getElementById('celebration-modal').classList.contains('hidden')) {
        replayCelebration();
    }
}

// ==================== BANTER ====================

function closeBanterModal() { document.getElementById('banter-modal').classList.add('hidden'); currentBanterFixtureId = null; }





// ==================== RESET ====================
async function resetTournament() {
    const final = tournament.knockoutStages.FINAL.ties[0];
    if (tournament.champion && final && !hallEntries['f' + final.legs[0].id] && confirm(`Save ${tournament.champion} to the Hall of Fame first?`)) {
        if (!await addCurrentToHall()) return;
    }
    if (confirm("Wipe this tournament? The Hall of Fame stays. Cannot be undone."))
        db.ref(CURRENT_LEAGUE).update({ tournament_data: null, predictions: null, banter: null }).then(() => location.reload());
}

// ==================== ADMIN LINK: yoursite/#admin=YOUR-CODE ====================
async function hashCode(code) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function startApp() {
    const match = location.hash.match(/^#admin=(.+)$/);
    let code = sessionStorage.getItem('adminCode');
    if (match) {
        code = decodeURIComponent(match[1]);
        history.replaceState(null, '', location.pathname + location.search); // hide code from address bar
    }
    if (code) {
        const data = (await getTournamentRef().once('value')).val() || {};
        const expected = data.adminHash || await hashCode(data.password || '090541');
        if (await hashCode(code) === expected) {
            isAdmin = true; adminHash = expected;
            sessionStorage.setItem('adminCode', code);
        } else {
            sessionStorage.removeItem('adminCode');
            showToast('Wrong admin code');
        }
    }
    getTournamentRef().on('value', snap => {
        const data = snap.val();
        const has = !!(data && (data.players || data.qualificationPlayoffs));
        const show = (id, on) => document.getElementById(id).classList.toggle('hidden', !on);
        show('dashboard-section', has);
        show('setup-section', !has && isAdmin);
        show('empty-state', !has && !isAdmin);
        show('command-center', isAdmin);
        show('admin-reset-container', isAdmin);
        if (has) loadTournamentData(data);
    });
    initChatListener();
    initBackToTop();
    updateUnreadBadge();
    initHallOfFame();
}
function logoutAdmin() { sessionStorage.removeItem('adminCode'); location.reload(); }
async function updateMasterPassword() {
    const a = document.getElementById('new-password').value.trim();
    const b = document.getElementById('confirm-password').value.trim();
    if (a.length < 8) { showToast('Use at least 8 characters'); return; }
    if (a !== b) { document.getElementById('password-match-error').classList.remove('hidden'); return; }
    adminHash = await hashCode(a);
    sessionStorage.setItem('adminCode', a);
    saveToStorage();
    closeChangePasswordModal();
    showToast('Admin code updated');
}

// ==================== FIXTURE LOOKUP ====================
function allFixtures() {
    const list = [];
    tournament.qualificationPlayoffs.forEach(p => p.fixtures.forEach(f =>
        list.push(Object.assign(f, { label: p.groupName ? `Group ${p.groupName}` : `Match Day ${p.round}` }))));
    ['ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'THIRD_PLACE', 'FINAL'].forEach(s =>
        tournament.knockoutStages[s].ties.forEach(t => t.legs.forEach(l =>
            list.push(Object.assign(l, { label: getStageLabel(s).trim() })))));
    return list;
}
function findFixture(id) { return allFixtures().find(f => String(f.id) === String(id)); }
function refreshAll() {
    updateQualificationStandings();
    renderQualificationTable();
    renderPlayoffTabs();
    renderPlayoffFixtures();
    renderKnockoutBracket();
    updateTournamentStatusBar();
}
function cleanName(n) { return n.replace(/'/g, '’').replace(/[.#$\[\]\/\\"<>`]/g, '').trim(); }
function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m])); }
function qualificationComplete() {
    const p = tournament.qualificationPlayoffs;
    const needed = tournament.format === 'groups' ? 4 : TOURNAMENT_CONFIG.qualificationRounds;
    return p.length >= needed && p.every(r => r.fixtures.every(f => f.played));
}

// ==================== FAN PREDICTIONS & BANTER (own database paths) ====================
function fanRef(kind, id) { return db.ref(`${CURRENT_LEAGUE}/${kind}/${id}`); }
let fanListener = null;
function watchFan(kind, id, boxId, empty, row) {
    if (fanListener) fanListener.off();
    fanListener = fanRef(kind, id);
    fanListener.on('value', snap => {
        const items = Object.entries(snap.val() || {});
        document.getElementById(boxId).innerHTML = items.map(([key, m]) => {
            const del = isAdmin ? `<button onclick="fanRef('${kind}','${id}').child('${key}').remove()">🗑️</button>` : '';
            return `<div class="prediction-item flex justify-between gap-2 text-sm"><span>${row(m)}</span>${del}</div>`;
        }).join('') || `<div class="text-center text-gray-400 text-sm py-4">${empty}</div>`;
    });
}
function openPredictionsModal(id) {
    const f = findFixture(id);
    if (!f) return;
    currentPredictionFixtureId = id;
    document.getElementById('prediction-match-name').innerText = `${f.home} vs ${f.away}`;
    document.getElementById('predictions-modal').classList.remove('hidden');
    watchFan('predictions', id, 'predictions-list', 'No predictions yet', m => `<b>${escapeHtml(m.nickname)}</b> ${Number(m.homeScore)} - ${Number(m.awayScore)}`);
}
function submitPrediction() {
    const get = i => document.getElementById(i);
    const nickname = get('prediction-nickname').value.trim().slice(0, 20);
    const homeScore = parseInt(get('prediction-home-score').value), awayScore = parseInt(get('prediction-away-score').value);
    if (!nickname || !(homeScore >= 0) || !(awayScore >= 0)) { alert('Enter your name and both scores'); return; }
    if (findFixture(currentPredictionFixtureId)?.played) { showToast('Match already played'); return; }
    fanRef('predictions', currentPredictionFixtureId).push({ nickname, homeScore, awayScore, timestamp: Date.now() })
        .then(() => showToast('Prediction submitted!')).catch(() => showToast('Could not submit'));
}
function openBanterModal(id) {
    const f = findFixture(id);
    if (!f) return;
    currentBanterFixtureId = id;
    document.getElementById('banter-match-name').innerText = `${f.home} vs ${f.away}`;
    document.getElementById('banter-modal').classList.remove('hidden');
    watchFan('banter', id, 'banter-messages-container', 'No banter yet', m => escapeHtml(m.text));
}
function postBanter() {
    const input = document.getElementById('banter-input'), text = input.value.trim().slice(0, 200);
    if (!text) return;
    fanRef('banter', currentBanterFixtureId).push({ text, timestamp: Date.now() })
        .then(() => { input.value = ''; }).catch(() => showToast('Could not post'));
}

// ==================== KNOCKOUT SCORES (with penalties) ====================
function saveTieScores() {
    if (!currentEditingTie) return;
    const { stageId, tieIndex } = currentEditingTie;
    const stage = tournament.knockoutStages[stageId], tie = stage.ties[tieIndex];
    const val = i => document.getElementById(i).value.trim();
    const scores = tie.legs.map((_, i) => [val(`tie-home-${i}`), val(`tie-away-${i}`)]);
    if (scores.flat().some(v => v !== '' && !/^\d+$/.test(v))) { alert('Scores must be whole numbers, 0 or more'); return; }
    tie.legs.forEach((leg, i) => {
        const [h, a] = scores[i];
        const played = h !== '' && a !== '';
        const changed = !played || leg.homeScore !== +h || leg.awayScore !== +a;
        leg.played = played;
        leg.homeScore = played ? +h : null;
        leg.awayScore = played ? +a : null;
        if (changed) { leg.events = []; leg.report = played ? `${leg.home} ${h}-${a} ${leg.away}` : null; }
    });
    tie.winner = null; tie.penaltyWinner = null; tie.status = 'PENDING';
    if (tie.legs.every(l => l.played)) {
        const total = calculateAggregate(tie) || { home: tie.legs[0].homeScore, away: tie.legs[0].awayScore };
        if (total.home === total.away) {
            const pick = val('tie-penalty');
            if (!pick) { showToast('Level tie: pick the penalty winner to finish it'); }
            else { tie.penaltyWinner = pick; tie.winner = pick; }
        } else tie.winner = total.home > total.away ? tie.home : tie.away;
        if (tie.winner) tie.status = 'COMPLETED';
    }
    stage.status = stage.ties.every(t => t.winner) ? 'COMPLETED' : 'IN_PROGRESS';
    if (stageId === 'FINAL') {
        tournament.champion = tie.winner;
        tournament.championDate = tie.winner ? Date.now() : null;
    }
    closeTieEditor();
    saveToStorage();
    refreshAll();
    if (stageId === 'FINAL' && tie.winner) setTimeout(openCelebrationModal, 800);
}

// ==================== KNOCKOUT BRACKET + GRAND OPENING ====================
let koPlaying = false, koTimer = null, koShowQual = false;

// Order each round so the lines join the right ties, even with a random draw
function koOrder(ties, parents) {
    const out = [];
    parents.forEach(p => [p?.home, p?.away].forEach(n => out.push(ties.find(t => n && t.winner === n && !out.includes(t)) || null)));
    const rest = ties.filter(t => !out.includes(t));
    return out.map(t => t || rest.shift() || null).map(t => t || null);
}
function koCard(tie, stageId, delay) {
    if (!tie) return '<div class="ko-card ko-empty"><div>?</div><div>?</div></div>';
    const two = tie.legs.length > 1;
    const played = tie.legs.filter(l => l.played);
    const total = side => played.length ? played.reduce((s, l) => s + (l.home === tie[side] ? l.homeScore : l.awayScore), 0) : '';
    const row = side => `<div class="${tie.winner === tie[side] ? 'ko-win' : ''}"><span>${escapeHtml(tie[side])}</span><b>${total(side)}${tie.penaltyWinner === tie[side] ? 'ᵖ' : ''}</b></div>`;
    const legs = two && played.length ? `<small>${played.map(l => l.home === tie.home ? `${l.homeScore}-${l.awayScore}` : `${l.awayScore}-${l.homeScore}`).join(' · ')}</small>` : '';
    const index = tournament.knockoutStages[stageId].ties.indexOf(tie);
    const edit = isAdmin ? `onclick="openTieEditor('${stageId}', ${index})" role="button" tabindex="0"` : '';
    return `<div class="ko-card" style="animation-delay:${delay}s" ${edit}>${row('home')}${row('away')}${legs}</div>`;
}
function renderKnockoutBracket(reveal = false) {
    const section = document.getElementById('knockout-bracket-section');
    const stages = tournament.knockoutStages;
    const has = stages.ROUND_OF_16.ties.length > 0;
    section.classList.toggle('hidden', !has);
    applyKnockoutTheme(has);
    if (!has) return;

    const final = stages.FINAL.ties;
    const sf = koOrder(stages.SEMI_FINAL.ties, final.length ? final : [null]);
    const qf = koOrder(stages.QUARTER_FINAL.ties, sf);
    const r16 = koOrder(stages.ROUND_OF_16.ties, qf);
    const row = (list, stage, span, start) => list.map((t, i) => `<div style="grid-column:span ${span}">${koCard(t, stage, (start + i) * 0.15)}</div>`).join('');
    const join = (n, span, flip) => Array(n).fill(`<div class="ko-join ${flip ? 'ko-flip' : ''}" style="grid-column:span ${span}"></div>`).join('');
    const label = t => `<p class="ko-label">${t}</p>`;
    const third = stages.THIRD_PLACE.ties[0];
    const champ = tournament.champion;

    document.getElementById('bracket-inner').innerHTML = `<div class="ko-board ${reveal ? 'ko-reveal' : ''}">
        ${label('Round of 16')}<div class="ko-grid">${row(r16.slice(0, 4), 'ROUND_OF_16', 1, 0)}${join(2, 2)}
        ${row(qf.slice(0, 2), 'QUARTER_FINAL', 2, 8)}${join(1, 4)}${row(sf.slice(0, 1), 'SEMI_FINAL', 4, 12)}</div>
        <div class="ko-stem"></div>
        <div class="ko-final">${label('The final')}${koCard(final[0], 'FINAL', 2.3)}
        ${champ ? `<div class="ko-champ">🏆 ${escapeHtml(champ)}</div><button onclick="openCelebrationModal()">View celebration</button>` : ''}</div>
        <div class="ko-stem"></div>
        <div class="ko-grid">${row(sf.slice(1, 2), 'SEMI_FINAL', 4, 13)}${join(1, 4, true)}
        ${row(qf.slice(2, 4), 'QUARTER_FINAL', 2, 10)}${join(2, 2, true)}${row(r16.slice(4, 8), 'ROUND_OF_16', 1, 4)}</div>
        ${third ? label('Third place') + `<div class="ko-third">${koCard(third, 'THIRD_PLACE', 2.6)}</div>` : ''}
        ${isAdmin ? '<button onclick="playKnockoutIntro()">▶ Preview the opening</button>' : ''}
    </div>`;
    document.getElementById('knockout-stage-label').innerText = getStageLabel(tournament.currentStage || 'ROUND_OF_16').trim();

    if (!isAdmin && !koPlaying && localStorage.getItem('koSeen') !== koDrawId()) playKnockoutIntro();
}
function koDrawId() { return String(tournament.knockoutStages.ROUND_OF_16.ties[0]?.legs[0]?.id); }

// Viewers get the night theme, with qualification tucked behind a button
function applyKnockoutTheme(has) {
    const on = has && !isAdmin;
    document.body.classList.toggle('ko-mode', on);
    document.body.classList.toggle('ko-qual', on && koShowQual);
    document.getElementById('qualification-single-table').parentElement.classList.add('qual-card');
    document.getElementById('ko-qual-btn').classList.toggle('hidden', !on);
}
function toggleQualification() { koShowQual = !koShowQual; applyKnockoutTheme(true); }

function playKnockoutIntro() {
    const ties = tournament.knockoutStages.ROUND_OF_16.ties;
    if (!ties.length || koPlaying) return;
    koPlaying = true;
    const box = document.createElement('div');
    box.id = 'ko-intro';
    box.innerHTML = `<div id="ko-stage"><p class="ko-kicker">DLS Tournament</p><div class="ko-rule"></div><h2>The Knockouts<br>Are Here</h2><p>May the best team win.</p><button onclick="koStep(0)">Begin the ceremony</button></div><button class="ko-skip" onclick="endKnockoutIntro()">Skip</button>`;
    document.body.appendChild(box);
    document.body.style.overflow = 'hidden';
}
function koStep(i) {
    const ties = tournament.knockoutStages.ROUND_OF_16.ties, tie = ties[i], stage = document.getElementById('ko-stage');
    if (!tie) {
        stage.innerHTML = `<p class="ko-kicker">The stage is set</p><div class="ko-rule"></div><h2>Sixteen enter.<br>One is crowned.</h2><button onclick="endKnockoutIntro()">View the bracket</button>`;
        return;
    }
    stage.innerHTML = `<p class="ko-kicker">Round of 16 · Tie ${i + 1} of ${ties.length}</p><div class="ko-rule"></div><div class="ko-team">${escapeHtml(tie.home)}</div><div class="ko-vs">versus</div><div class="ko-team ko-second">${escapeHtml(tie.away)}</div><div class="ko-rule"></div>`;
    koTimer = setTimeout(() => koStep(i + 1), 3800);
}
function endKnockoutIntro() {
    clearTimeout(koTimer);
    localStorage.setItem('koSeen', koDrawId());
    document.getElementById('ko-intro')?.remove();
    document.body.style.overflow = '';
    renderKnockoutBracket(true);
    koPlaying = false;
    window.scrollTo({ top: 0 });
}

// ==================== HALL OF FAME (kept when a tournament is wiped) ====================
let hallEntries = {};
function hallRef() { return db.ref(`${CURRENT_LEAGUE}/hall_of_fame`); }
function initHallOfFame() {
    hallRef().on('value', snap => { hallEntries = snap.val() || {}; renderHallOfFame(); });
}
function renderHallOfFame() {
    const list = Object.entries(hallEntries).sort((a, b) => b[1].date - a[1].date);
    const titles = {};
    list.forEach(([, e]) => titles[e.champion] = (titles[e.champion] || 0) + 1);
    document.getElementById('hall-section').classList.toggle('hidden', !list.length && !isAdmin);
    document.getElementById('hall-admin').classList.toggle('hidden', !isAdmin);
    document.getElementById('hall-list').innerHTML = list.map(([key, e], i) => `<div class="hof-card ${i === 0 ? 'hof-latest' : ''}">
        <div class="hof-icon">${i === 0 ? '👑' : '🏆'}</div>
        <div class="hof-info">
            <p class="hof-season">${escapeHtml(e.season)}</p>
            <p class="hof-name">${escapeHtml(e.champion)} ${titles[e.champion] > 1 ? `<span>×${titles[e.champion]}</span>` : ''}</p>
            ${e.runnerUp ? `<p class="hof-rest">🥈 ${escapeHtml(e.runnerUp)}${e.third ? ` · 🥉 ${escapeHtml(e.third)}` : ''}</p>` : ''}
        </div>
        ${isAdmin ? `<button onclick="removeFromHall('${key}')" aria-label="Remove">🗑️</button>` : ''}
    </div>`).join('') || '<p class="text-sm text-gray-400">No champions yet.</p>';
}
async function addCurrentToHall() {
    const final = tournament.knockoutStages.FINAL.ties[0];
    if (!isAdmin || !tournament.champion || !final) { showToast('Finish the final first'); return false; }
    const key = 'f' + final.legs[0].id; // same final = same entry, so no duplicates
    const season = prompt('Name this season:', hallEntries[key]?.season || `Season ${Object.keys(hallEntries).length + 1}`);
    if (!season) return false;
    await hallRef().child(key).set({
        season: season.slice(0, 30),
        champion: tournament.champion,
        runnerUp: final.home === tournament.champion ? final.away : final.home,
        third: tournament.knockoutStages.THIRD_PLACE.ties[0]?.winner || '',
        date: tournament.championDate || Date.now()
    });
    showToast('🏆 Added to the Hall of Fame');
    return true;
}
function addPastChampion() {
    if (!isAdmin) return;
    const champion = cleanName(prompt('Champion’s name:') || '');
    if (!champion) return;
    const season = (prompt('Season name (e.g. Season 1):') || '').trim();
    if (!season) return;
    hallRef().push({ season: season.slice(0, 30), champion, runnerUp: '', third: '', date: Date.now() });
}
function removeFromHall(key) {
    if (isAdmin && confirm('Remove this champion from the Hall of Fame?')) hallRef().child(key).remove();
}

window.onload = startApp;
