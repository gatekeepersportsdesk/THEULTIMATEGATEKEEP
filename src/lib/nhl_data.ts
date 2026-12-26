/**
 * NHL live-data layer. The server (server.ts) only relays raw JSON from the
 * official api-web.nhle.com / api.nhle.com and ESPN; ALL parsing lives here so
 * it is unit-tested against fixtures. Every parser is defensive: a missing
 * field degrades the row to ESTIMATED / UNKNOWN, never to a made-up number.
 */
import {
  NhlPlayerSnapshot,
  NhlGameMatchup,
  NhlLedgerRow,
  NhlTeamFactors
} from '../types/nhl';
import { AvailabilityStatus, fuzzyMatchName, normalizeName } from './availability';
import { classifyInputs, buildTeamFactors, TeamRates, gradeActual } from '../model/nhl_engine';

/* ------------------------------------------------------------------ */
/* Teams / seasons                                                     */
/* ------------------------------------------------------------------ */

/** ESPN / UI abbrev -> NHL API tricode */
const NHL_ABBREV: Record<string, string> = {
  SJ: 'SJS', SJS: 'SJS', LA: 'LAK', LAK: 'LAK', TB: 'TBL', TBL: 'TBL',
  NJ: 'NJD', NJD: 'NJD', WAS: 'WSH', WSH: 'WSH', MON: 'MTL', MTL: 'MTL',
  VEG: 'VGK', VGK: 'VGK', LV: 'VGK', UTAH: 'UTA', UTA: 'UTA',
  ANH: 'ANA', ANA: 'ANA', CLS: 'CBJ', CBJ: 'CBJ', CAL: 'CGY', CGY: 'CGY',
  NAS: 'NSH', NSH: 'NSH', WIN: 'WPG', WPG: 'WPG', PHO: 'UTA', ARI: 'UTA'
};

export function normalizeNhlTeam(code: string): string {
  const u = (code || '').toUpperCase();
  return NHL_ABBREV[u] || u;
}

/** "20262027" for any date from Sep 2026 to Aug 2027 (the season rolls over in September). */
export function nhlSeasonFor(dateIso: string): { season: string; prev: string } {
  const [y, m] = dateIso.split('-').map(Number);
  const start = m >= 9 ? y : y - 1;
  return { season: `${start}${start + 1}`, prev: `${start - 1}${start}` };
}

/* ------------------------------------------------------------------ */
/* Skaters                                                             */
/* ------------------------------------------------------------------ */

const num = (v: unknown): number => {
  const x = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(x) ? x : 0;
};

const nameOf = (p: any): string =>
  `${p?.firstName?.default ?? p?.firstName ?? ''} ${p?.lastName?.default ?? p?.lastName ?? ''}`.trim();

/** "mm:ss" or seconds -> minutes */
export function toiMinutes(v: unknown): number {
  if (typeof v === 'number') return v > 60 ? v / 60 : v; // club-stats gives seconds
  if (typeof v === 'string' && v.includes(':')) {
    const [m, s] = v.split(':').map(Number);
    return (m || 0) + (s || 0) / 60;
  }
  return 0;
}

function toiSeconds(v: unknown): number {
  if (typeof v === 'string' && v.includes(':')) {
    const [m, s] = v.split(':').map(Number);
    return (m || 0) * 60 + (s || 0);
  }
  return typeof v === 'number' ? v : 0;
}

/**
 * Which skaters to load game logs for: highest ice time first (current season,
 * falling back to last season for players with no games yet).
 */
export function selectTopSkaters(rawTeam: { roster?: any; stats?: any; prior?: any }, n = Infinity): number[] {
  const byId = (arr: any[] | undefined) => {
    const m: Record<number, any> = {};
    for (const s of arr || []) if (s?.playerId !== undefined) m[s.playerId] = s;
    return m;
  };
  const cur = byId(rawTeam.stats?.skaters);
  const pri = byId(rawTeam.prior?.skaters);
  const roster = [...(rawTeam.roster?.forwards || []), ...(rawTeam.roster?.defensemen || [])];
  return roster
    .map((p: any) => {
      const t = toiMinutes(cur[p.id]?.avgTimeOnIcePerGame) || toiMinutes(pri[p.id]?.avgTimeOnIcePerGame) * 0.9;
      return { id: p.id as number, t };
    })
    .filter(x => x.id !== undefined)
    .sort((a, b) => b.t - a.t)
    .slice(0, n)
    .map(x => x.id);
}

export interface NhlTeamPayload {
  team: string;
  roster?: any;
  stats?: any;
  prior?: any;
  /** player id -> raw game-log JSON */
  logs?: Record<string, any>;
}

/** Build skater snapshots for one team from the raw relayed payload. */
export function parseNhlTeamPayload(raw: NhlTeamPayload, limit = Infinity, before?:string): NhlPlayerSnapshot[] {
  if (!raw?.roster) return [];
  const cur: Record<number, any> = {};
  for (const s of raw.stats?.skaters || []) cur[s.playerId] = s;
  const pri: Record<number, any> = {};
  for (const s of raw.prior?.skaters || []) pri[s.playerId] = s;
  const live = Object.keys(cur).length > 0 || Object.keys(pri).length > 0;
  const team = normalizeNhlTeam(raw.team);

  const mk = (p: any, pos: 'F' | 'D'): NhlPlayerSnapshot | null => {
    const id = p?.id;
    if (id === undefined) return null;
    const c = cur[id];
    const q = pri[id];
    const rawLog=raw.logs?.[String(id)]?.gameLog;
    const log:any[]=(Array.isArray(rawLog)?rawLog:[]).slice(0,10);
    const valid=(x:any)=>Number.isSafeInteger(x)&&x>=0 || typeof x==='string'&&/^\d+$/.test(x)&&Number.isSafeInteger(Number(x));
    const pts=(x:any)=>x?.points!=null ? (valid(x.points)?Number(x.points):NaN)
      : valid(x?.assists)&&valid(x?.goals)?Number(x.goals)+Number(x.assists):NaN;
    const days=new Set<string>(),games=new Set<string>();
    const good=log.every(g=>{
      const day=String(g?.gameDate??''),game=String(g?.gameId??day);
      if(!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day||
        (before&&day>=before)||days.has(day)||games.has(game)||!valid(g.shots)||!Number.isFinite(pts(g)))return false;
      days.add(day);games.add(game);return true;
    });
    const last=good?log.sort((a,b)=>b.gameDate.localeCompare(a.gameDate)):[];
    const recentShots=last.map(g=>Number(g.shots));
    const recentPoints=last.map(pts);
    const toi = toiMinutes(c?.avgTimeOnIcePerGame) || toiMinutes(q?.avgTimeOnIcePerGame);
    const snap: NhlPlayerSnapshot = {
      playerId: id,
      name: nameOf(p),
      team,
      pos,
      toiAvg: Math.round(toi * 10) / 10,
      gp: num(c?.gamesPlayed),
      shots: num(c?.shots),
      points: c ? (c.points !== undefined ? num(c.points) : num(c.goals) + num(c.assists)) : q ? 0 : null,
      priorGp: num(q?.gamesPlayed),
      priorShots: num(q?.shots),
      priorPoints: q ? (q.points !== undefined ? num(q.points) : num(q.goals) + num(q.assists)) : null,
      recentShots,
      recentPoints
    };
    // a player with no stats at all has no points data either
    if (!c && !q) snap.points = null;
    const complete=(s:any)=>!s||valid(s.gamesPlayed)&&valid(s.shots)&&Number.isFinite(pts(s));
    snap.inputsSource = classifyInputs(snap, live&&good&&complete(c)&&complete(q));
    return snap;
  };

  const all: NhlPlayerSnapshot[] = [];
  for (const p of raw.roster.forwards || []) { const s = mk(p, 'F'); if (s) all.push(s); }
  for (const p of raw.roster.defensemen || []) { const s = mk(p, 'D'); if (s) all.push(s); }
  return all.sort((a, b) => b.toiAvg - a.toiAvg).slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* Team opponent table                                                 */
/* ------------------------------------------------------------------ */

const keyName = (s: string) => normalizeName(String(s || '')).replace(/\s+/g, ' ');

/**
 * standings/now supplies tricode, GP and goals against; the stats REST team
 * summary supplies shots against per game (joined on the full team name).
 */
export function parseNhlTeamTable(standings: any, summary: any): Record<string, TeamRates> {
  const shotsByName: Record<string, number> = {};
  for (const t of summary?.data || []) {
    const v = num(t.shotsAgainstPerGame);
    if (t.teamFullName && v > 0) shotsByName[keyName(t.teamFullName)] = v;
  }
  const out: Record<string, TeamRates> = {};
  for (const t of standings?.standings || []) {
    const abbr = t?.teamAbbrev?.default ?? t?.teamAbbrev;
    const gp = num(t.gamesPlayed);
    if (!abbr || gp <= 0) continue;
    const full = keyName(t?.teamName?.default ?? '');
    out[normalizeNhlTeam(String(abbr))] = {
      gp,
      goalsAgainstPerGame: t.goalAgainst !== undefined ? num(t.goalAgainst) / gp : null,
      shotsAgainstPerGame: shotsByName[full] ?? null
    };
  }
  return out;
}

export function parseNhlFactors(standings: any, summary: any): Record<string, NhlTeamFactors> {
  return buildTeamFactors(parseNhlTeamTable(standings, summary));
}

/* ------------------------------------------------------------------ */
/* Injuries (ESPN)                                                     */
/* ------------------------------------------------------------------ */

export interface NhlInjury {
  name: string;
  status: AvailabilityStatus;
  detail: string;
}

export function mapEspnStatus(s: string): AvailabilityStatus {
  const t = (s || '').toLowerCase();
  if (/injured reserve|\bir\b|ltir/.test(t)) return 'IR';
  if (/\bout\b|suspend/.test(t)) return 'OUT';
  if (/doubtful/.test(t)) return 'DOUBTFUL';
  if (/day|question|probable|game.time/.test(t)) return 'QUESTIONABLE';
  return 'QUESTIONABLE'; // listed at all = not a clean bill of health
}

export function parseEspnInjuries(json: any): NhlInjury[] {
  const out: NhlInjury[] = [];
  for (const team of json?.injuries || []) {
    for (const inj of team?.injuries || []) {
      const name = inj?.athlete?.displayName || inj?.athlete?.fullName;
      if (!name) continue;
      out.push({
        name,
        status: mapEspnStatus(inj?.status || inj?.type?.description || ''),
        detail: String(inj?.shortComment || inj?.type?.description || inj?.status || '')
      });
    }
  }
  return out;
}

/**
 * An injury list cannot establish that an unlisted skater is playing.
 */
export function applyInjuries(
  players: NhlPlayerSnapshot[],
  injuries: NhlInjury[] | null
): NhlPlayerSnapshot[] {
  return players.map(p => {
    if (injuries === null) return { ...p, availability: 'UNKNOWN' as AvailabilityStatus };
    const hit = injuries.find(i => fuzzyMatchName(p.name, i.name));
    return { ...p, availability: (hit ? hit.status : 'UNKNOWN') as AvailabilityStatus };
  });
}

/* ------------------------------------------------------------------ */
/* Box scores + grading                                                */
/* ------------------------------------------------------------------ */

export interface NhlBoxResult {
  gameDate?: string;
  gameId?: string;
  teams?:Record<string,string>;
  matchup?:string[];
  final: boolean;
  voided: boolean;
  players: Record<string, { sog: number; points: number; toiSec: number }>;
}

const NHL_VOID_SCHEDULE_STATES = new Set(['PPD', 'CNCL', 'SUSP']);
const NHL_FINAL_GAME_STATES = new Set([
  'OFF',
  'FINAL',
  'OFFICIAL',
  '7',
  'OVER',
  'FINAL_OT',
  'FINAL_SO',
  'FINAL/OT',
  'FINAL/SO',
  'FINAL OT',
  'FINAL SO',
]);

export function isNhlGameVoidedState(boxOrGame: any): boolean {
  const sched = String(boxOrGame?.gameScheduleState || '').toUpperCase().trim();
  const state = String(boxOrGame?.gameState || '').toUpperCase().trim();
  return NHL_VOID_SCHEDULE_STATES.has(sched) || NHL_VOID_SCHEDULE_STATES.has(state);
}

export function isNhlGameFinalState(boxOrGame: any): boolean {
  if (isNhlGameVoidedState(boxOrGame)) return false;
  const state = String(boxOrGame?.gameState || '').toUpperCase().trim();
  if (!state) return false;
  if (NHL_FINAL_GAME_STATES.has(state)) return true;
  if (state.startsWith('FINAL') || state.startsWith('OFFICIAL')) return true;
  return false;
}

export function parseNhlBoxscore(box: any): NhlBoxResult {
  const count = (v:unknown) => typeof v === 'number' && Number.isInteger(v) && v>=0 ? v :
    typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  const voided = isNhlGameVoidedState(box);
  const players: NhlBoxResult['players'] = {};
  const teams:Record<string,string>={};
  const matchup=['awayTeam','homeTeam'].map(side=>normalizeNhlTeam(box?.[side]?.abbrev??'')).filter(Boolean);
  const duplicated=new Set<string>();
  for (const side of ['awayTeam', 'homeTeam'] as const) {
    const grp = box?.playerByGameStats?.[side] || {};
    for (const p of [...(grp.forwards || []), ...(grp.defense || [])]) {
      if (p?.playerId === undefined) continue;
      if(players[String(p.playerId)])duplicated.add(String(p.playerId));
      if(box?.[side]?.abbrev)teams[String(p.playerId)]=normalizeNhlTeam(box[side].abbrev);
      players[String(p.playerId)] = {
        sog: count(p.sog ?? p.shots),
        points: p.points != null ? count(p.points) : count(p.goals) + count(p.assists),
        toiSec: /^\d+:[0-5]\d$/.test(String(p.toi)) ? toiSeconds(p.toi) : NaN
      };
    }
  }
  for(const key of duplicated)delete players[key];
  return {teams,matchup,gameId:box?.id!=null?String(box.id):undefined, ...(box?.gameDate ? {gameDate: String(box.gameDate).slice(0,10)} : {}), final: isNhlGameFinalState(box), voided, players };
}

export function officialNhlResult(box:NhlBoxResult|undefined,row:{date:string;gameId?:string|number;playerId?:string|number;team?:string;opp?:string;market:string}){
  if(!box||!row.gameId||!row.playerId||!row.date||box.gameDate!==row.date||
     box.gameId&&String(row.gameId)!==String(box.gameId))return;
  const id=String(row.playerId);
  if(row.team&&box.teams?.[id]&&normalizeNhlTeam(row.team)!==box.teams[id])return;
  if(box.matchup?.length===2&&[row.team,row.opp].some(t=>t&&!box.matchup!.includes(normalizeNhlTeam(t))))return;
  if(box.voided)return {voided:true,actual:null,toi:0} as const;
  const p=box.players?.[id];
  if(!box.final||!p||!Number.isSafeInteger(p.toiSec)||p.toiSec<0)return;
  if(!p.toiSec)return {voided:true,actual:null,toi:0} as const;
  const key=row.market.toLowerCase();
  const actual=['sog','shots'].includes(key)?p.sog:['pts','points'].includes(key)?p.points:NaN;
  if(Number.isSafeInteger(actual)&&actual>=0)return {voided:false,actual,toi:p.toiSec} as const;
}

export function gradeNhlLedger(
  rows: NhlLedgerRow[],
  boxes: Record<string, NhlBoxResult | undefined>
): { rows: NhlLedgerRow[]; graded: number; pending: number; voided: number } {
  let graded = 0, pending = 0, voided = 0;
  const out = rows.map(r => {
    if (r.result !== null || r.demo) return r;
    const box = boxes[String(r.gameId)];
    if (!box||!officialNhlResult(box,r)) { pending++; return r; }
    if (box.voided) {
      voided++;
      return {
        ...r,
        result: 'VOID' as const,
        voidReason: 'Game postponed / cancelled',
        predictionHit: null,
        analysisReason: 'VOID: Game postponed or cancelled.'
      };
    }
    if (!box.final) { pending++; return r; }
    const p = box.players[String(r.playerId)];
    if (p && (!Number.isFinite(p.toiSec) || (p.toiSec>0 && !Number.isFinite(r.market === 'sog' ? p.sog : p.points)))) {
      pending++;
      return r;
    }
    // not dressed (scratched) -> book rules void the prop
    if (!p || p.toiSec <= 0) {
      voided++;
      return {
        ...r,
        result: 'VOID' as const,
        voidReason: 'Did not play',
        predictionHit: null,
        analysisReason: `VOID: ${r.playerName} did not dress / logged 0 TOI.`
      };
    }
    graded++;
    const actual = r.market === 'sog' ? p.sog : p.points;
    const result = gradeActual(actual, r.line);
    const modelLean: 'OVER' | 'UNDER' = r.modelLean ?? (r.side ? (r.side.toUpperCase() as 'OVER' | 'UNDER') : (r.modelMu >= r.line ? 'OVER' : 'UNDER'));
    const predictionHit = result === 'PUSH' ? null : (result === modelLean);
    const diff = actual - r.line;
    const mkt = r.market === 'sog' ? 'SOG' : 'PTS';
    const toiMin = Math.floor(p.toiSec / 60);
    const toiSec = p.toiSec % 60;
    const toi = `${toiMin}:${toiSec < 10 ? '0' : ''}${toiSec}`;

    let analysisReason = '';
    if (result === 'PUSH') {
      analysisReason = `PUSH: Actual (${actual} ${mkt}) landed exactly on the line of ${r.line} in ${toi} TOI (Model μ ${r.modelMu.toFixed(2)}).`;
    } else if (predictionHit) {
      if (modelLean === 'OVER') {
        analysisReason = `WON (OVER): Model projected ${r.modelMu.toFixed(2)} vs line ${r.line}. Cleared by +${diff.toFixed(1)} (${actual} in ${toi} TOI). Top-six ice time and offensive volume supported over.`;
      } else {
        analysisReason = `WON (UNDER): Model projected ${r.modelMu.toFixed(2)} vs line ${r.line}. Stayed under by ${Math.abs(diff).toFixed(1)} (${actual} in ${toi} TOI). Opponent shot suppression kept volume contained.`;
      }
    } else {
      if (modelLean === 'OVER') {
        const toiNote = p.toiSec < 840 ? ` Limited ice time (${toi}) capped opportunities.` : ` Low shooting percentage/conversion despite ${toi} TOI.`;
        analysisReason = `LOST (OVER): Model projected ${r.modelMu.toFixed(2)} vs line ${r.line}. Short by ${Math.abs(diff).toFixed(1)} (${actual} in ${toi} TOI).${toiNote}`;
      } else {
        analysisReason = `LOST (UNDER): Model projected ${r.modelMu.toFixed(2)} vs line ${r.line}. Exceeded by +${diff.toFixed(1)} (${actual} in ${toi} TOI). Heavy power play time or high-event pace led to surge.`;
      }
    }

    return {
      ...r,
      actual,
      result,
      modelLean,
      predictionHit,
      analysisReason,
      timeOnIce: toi
    };
  });
  return { rows: out, graded, pending, voided };
}

/* ------------------------------------------------------------------ */
/* Client fetchers                                                     */
/* ------------------------------------------------------------------ */

export async function fetchNhlSchedule(dateStr: string, refresh = false): Promise<NhlGameMatchup[]> {
  try {
    const res = await fetch(`/api/nhl/schedule?date=${dateStr}${refresh ? '&refresh=1' : ''}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.date !== dateStr) return [];
    return (data.games || []).map((g: any) => ({
      gameId: g.gameId,
      startTimeUtc: g.startTimeUtc,
      state: g.state,
      awayTeam: normalizeNhlTeam(g.awayTeam),
      homeTeam: normalizeNhlTeam(g.homeTeam),
      venue: g.venue || ''
    }));
  } catch (e) {
    console.warn('NHL schedule fetch failed', e);
    return [];
  }
}

export async function fetchNhlTeam(team: string, date: string): Promise<NhlPlayerSnapshot[]> {
  try {
    const res = await fetch(`/api/nhl/team/${normalizeNhlTeam(team)}?date=${date}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseNhlTeamPayload(await res.json(),Infinity,date);
  } catch (e) {
    console.warn('NHL team fetch failed for', team, e);
    return [];
  }
}

export async function fetchNhlFactors(): Promise<Record<string, NhlTeamFactors> | null> {
  try {
    const res = await fetch('/api/nhl/teams');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    const f = parseNhlFactors(d.standings, d.summary);
    return Object.keys(f).length ? f : null;
  } catch (e) {
    console.warn('NHL team table fetch failed', e);
    return null;
  }
}

export async function fetchNhlInjuries(): Promise<NhlInjury[] | null> {
  try {
    const res = await fetch('/api/nhl/injuries');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    if (!Array.isArray(payload?.injuries)) return null;
    const list = parseEspnInjuries(payload);
    return list;
  } catch (e) {
    console.warn('NHL injuries fetch failed', e);
    return null;
  }
}

export async function fetchNhlBoxes(gameIds: number[], refresh = false): Promise<Record<string, NhlBoxResult> | null> {
  if (!gameIds.length) return {};
  try {
    const uniq = Array.from(new Set(gameIds.filter(id => Number.isFinite(id) && id > 0)));
    const out: Record<string, NhlBoxResult> = {};
    for (let i = 0; i < uniq.length; i += 35) {
      const chunk = uniq.slice(i, i + 35);
      const res = await fetch(`/api/nhl/boxscores?gameIds=${chunk.join(',')}${refresh ? '&refresh=1' : ''}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      for (const [id, v] of Object.entries<any>(data.games || {})) if (v) out[id] = parseNhlBoxscore(v);
    }
    return out;
  } catch (e) {
    console.warn('NHL box fetch failed', e);
    return null;
  }
}

// Only a game-specific dressed roster can confirm skaters. The season roster,
// projected lines and the preliminary play-by-play list can all include scratches.
export interface GameSheet {
  date:string;gameId:number;start:string;away:string;home:string;checked:number;
  status:'waiting'|'confirmed'|'closed';active:Record<string,string>;scratches:number[];
}
const cleanSheetName=(s:string)=>normalizeName(s.replace(/\s*\([AC]\)\s*$/,'').replace(/&#39;|&apos;/g,"'"));
export function playingSheet(pbp:any,rail:any,report:string,now=Date.now()):GameSheet|null {
  const id=pbp?.id,start=pbp?.startTimeUTC,date=pbp?.gameDate;
  const teams=[pbp?.awayTeam,pbp?.homeTeam];
  if (!Number.isSafeInteger(id)||!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(start))||
      teams.some(t=>!Number.isSafeInteger(t?.id)||!t?.abbrev)||teams[0].id===teams[1].id)return null;
  const sheet:GameSheet={date,gameId:id,start,away:teams[0].abbrev,home:teams[1].abbrev,checked:now,
    status:'waiting',active:{},scratches:[]};
  if(!['PRE','FUT'].includes(pbp.gameState)||pbp.gameScheduleState!=='OK'||Date.parse(start)<=now||
     pbp.plays?.length>0) return {...sheet,status:'closed'};
  const spots=pbp.rosterSpots;
  const sides=['awayTeam','homeTeam'];
  const cuts=sides.map(k=>rail?.gameInfo?.[k]?.scratches);
  if(cuts.every(Array.isArray))sheet.scratches=cuts.flat().map(x=>x?.id).filter(id=>Number.isSafeInteger(id)&&id>0);
  if(!Array.isArray(pbp.plays)||pbp.gameState!=='PRE'||!Array.isArray(spots)||spots.length<40||
    spots.some(s=>!Number.isSafeInteger(s?.playerId)||s.playerId<=0||!teams.some(t=>t.id===s.teamId))||
    new Set(spots.map(s=>s.playerId)).size!==spots.length)return sheet;

  // Require the correct day/game and a published starting group on each side.
  // The early page may show 23 per team, zero starters and no scratch section.
  const fullDate=new Date(date+'T12:00Z').toLocaleDateString('en-US',{timeZone:'UTC',month:'long',day:'numeric',year:'numeric'});
  const marker=report.indexOf('id="Scratches"');
  const blocks=report.slice(0,marker).split(/>Name<\/td>/i).slice(1);
  const hasReport=marker>0&&report.includes('Club Playing Roster')&&report.includes(fullDate)&&
    report.includes('>Game '+String(id).slice(-4)+'</td>')&&blocks.length===2&&
    !/Start&nbsp;\d|>Final<|>In Progress</i.test(report);
  const active:Record<string,string>={};
  for(const [i,team] of teams.entries()){
    const members=spots.filter(s=>s.teamId===team.id);
    let dressed=members.filter(s=>!sheet.scratches.includes(s.playerId));
    if(hasReport){
      const names=Array.from(blocks[i].matchAll(/<tr>\s*<td[^>]*>(\d+)<\/td>\s*<td[^>]*>([CDLWRG])<\/td>\s*<td([^>]*)>([^<]+)<\/td>/gi));
      if(names.length!==20 || names.filter(m=>m[3].includes('bold')).length!==6)return sheet;
      const selected=names.map(m=>members.find(s=>s.sweaterNumber===Number(m[1])&&
        (m[2]==='G')===(s.positionCode==='G')&&
        cleanSheetName(m[4])===cleanSheetName([s.firstName?.default,s.lastName?.default].join(' '))));
      if(selected.some(s=>!s||sheet.scratches.includes(s.playerId))||new Set(selected).size!==20)return sheet;
      dressed=selected;
    }else{
      // Require an explicit scratch list on both sides and the reduced official roster.
      if(marker>0||!Array.isArray(cuts[i])||!cuts[i].length||cuts[i].some((s:any)=>!Number.isSafeInteger(s?.id)||s.id<=0)||
        members.length!==20)return sheet;
    }
    const skaters=dressed.filter(s=>['C','L','R','D','W'].includes(s.positionCode));
    if(dressed.length!==20||skaters.length!==18||dressed.filter(s=>s.positionCode==='G').length!==2)return sheet;
    for(const s of skaters)active[String(s.playerId)]=team.abbrev;
  }
  return {...sheet,status:'confirmed',active};
}

export function currentSheet(s:GameSheet|undefined,g:NhlGameMatchup,date:string,now=Date.now()){
  if(!s || date!==s.date || g.gameId!==s.gameId || g.startTimeUtc!==s.start ||
    g.awayTeam!==s.away||g.homeTeam!==s.home || !['FUT','PRE'].includes(g.state||'') ||
    !(Date.parse(s.start)>now) || !Number.isFinite(s.checked) || now-s.checked< -15000)return;
  if(s.status==='closed')return s;
  if(now-s.checked>=120000)return s.scratches.length?{...s,active:{},status:'waiting' as const}:undefined;
  return s;
}

export function skaterStatus(p:NhlPlayerSnapshot,s:GameSheet|undefined,manual:boolean):AvailabilityStatus{
  if(s?.status==='closed')return 'NOT_IN_LINEUP';
  if(s?.scratches.includes(p.playerId))return 'SCRATCHED';
  if(p.availability && p.availability!=='UNKNOWN'&&p.availability!=='ACTIVE')return p.availability;
  if(s?.status==='confirmed')return s.active[String(p.playerId)]===p.team?'ACTIVE':'NOT_IN_LINEUP';
  return manual?'ACTIVE':'UNKNOWN';
}
